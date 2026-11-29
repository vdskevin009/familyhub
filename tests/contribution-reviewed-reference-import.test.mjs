import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FinanceLibrary } from '../apps/worker/src/finance-library.ts';
import { prepareFinancesPluginImport, pluginAccountKey, pluginTransactionKey } from '../apps/worker/src/finances-plugin-import.ts';
import { FinanceSourceExpensesStore, sourceExpenseKey } from '../apps/worker/src/finance-source-expenses-store.ts';
import { prepareSourceExpenses } from '../apps/worker/src/finance-source-expenses-prepare.ts';
import { readContributionsView } from '../apps/worker/src/contributions-view.ts';
import { financeFixture } from './finance-fixture.mjs';

const item = 'synthetic-item', source = 'synthetic-checking', other = 'synthetic-other';
const retirement = 'fixture-retirement-destination', education = 'fixture-education-destination';
const accountMap = { [source]:'bank', [other]:'card', [retirement]:'rrsp', [education]:'fixture-education' };
const from = '2030-03-05', through = '2030-03-15', retrievedAt = through+'T18:00:00.000Z', clock = new Date(retrievedAt);
const reference = token => 'FX123 TFR-TO '+token;
const native = (transaction_id, date, amount, merchant_name, extra={}) => ({
    item_id:item, account_id:source, transaction_id, date, amount, normalized_amount:-amount, iso_currency_code:'CAD', pending:false,
    name:'Bank Transfer', merchant_name, transfer_to_account_id:'', transfer_transaction_id:'', ...extra,
});
const canonicalId = row => 'finances:'+pluginTransactionKey(row);
const coverage = { dataset:'transactions', availability:'ready', state:'full_history', is_complete_for_query:true, warning_codes:[] };
const pages = rows => [{ requestCursor:null, result:{ items:rows, has_more:false, next_cursor:null, coverage } }];

async function importPosted(library, rows, windowFrom, collectedAt, existing=new Map()) {
    const state = await library.read();
    const plan = { expectedRevision:state.revision, from:windowFrom, through, retrievedAt:collectedAt,
        accounts:Object.fromEntries([...new Set(rows.map(row=>row.account_id))].map(id=>[pluginAccountKey(item,id),accountMap[id]])),
        resolutions:Object.fromEntries(rows.filter(r=>!r.pending).map(r=>[pluginTransactionKey(r),existing.has(r.transaction_id)
            ?{kind:'existing',ledgerId:existing.get(r.transaction_id)}:{kind:'new'}])) };
    const {bundle} = prepareFinancesPluginImport(pages(rows),plan,state);
    const preview = await library.import({bundle,apply:false});
    assert.equal((await library.read()).revision,state.revision);
    const saved = await library.import({bundle,apply:true,expectedRevision:state.revision});
    assert.equal(saved.added,preview.added);
    return saved.added;
}

for (const withDestinationAccounts of [true,false]) {
    test('reviewed references count the canonical sending debit once with '+(withDestinationAccounts?'registered':'absent')+' destination accounts',async () => {
        const root = await realpath(tmpdir());
        const directory = await mkdtemp(join(root,'familyhub-reference-synthetic-'));
        try {
            const ledger = new FinanceLibrary(join(directory,'finances'));
            const fixture = financeFixture();
            if (withDestinationAccounts) fixture.accounts.push({
                ...fixture.accounts.find(a=>a.accountId==='rrsp'), accountId:accountMap[education],
                alias:'Fixture education plan', identityEvidence:'Separate synthetic account selector',
            });
            const examples = [
                native('seed-r1','2030-03-01',11,reference('FIXRET')), native('seed-r2','2030-03-02',12,reference('FIXRET')),
                native('seed-e1','2030-03-01',13,reference('FIXEDU')), native('seed-e2','2030-03-02',14,reference('FIXEDU')),
            ];
            const reused=[
                {label:reference('FIXRET'),row:native('stale-other','2030-03-14',26.14,reference('FIXEDU'))},
                {label:reference('FIXRET'),row:native('stale-generic','2030-03-14',29.16,null)},
                {label:'Bank Transfer',row:native('verified-original','2030-03-14',31.25,reference('FIXRET'))},
            ];
            const existing=new Map(reused.map(({row})=>[row.transaction_id,'legacy-'+row.transaction_id]));
            const template=fixture.bankActivities.find(row=>row.accountId==='bank');
            reused.forEach(({label,row},i)=>{
                const id=existing.get(row.transaction_id),cents=Math.round(row.amount*100);
                fixture.bankActivities.push({...template,id,sourceRowId:id,matchingFingerprint:id,transactionDate:row.date,
                    descriptionOriginal:label,debitCents:cents,creditCents:null,signedOutflowCents:cents,source:{...template.source,record:50+i}});
            });
            fixture.collectedOn=through;
            fixture.scope.to=through;
            const exampleIds=examples.map(row=>withDestinationAccounts?canonicalId(row):'previous-statement-'+row.transaction_id);
            if (!withDestinationAccounts) {
                // Existing reviewed statement identities have no Finances-generated ID or transaction binding.
                examples.forEach((row,index)=>fixture.bankActivities.push({
                    ...template, id:exampleIds[index], sourceRowId:exampleIds[index], matchingFingerprint:exampleIds[index],
                    transactionDate:row.date, descriptionOriginal:row.merchant_name, debitCents:row.amount*100,
                    creditCents:null, signedOutflowCents:row.amount*100, source:{...template.source,record:20+index},
                }));
            }
            await ledger.import({bundle:fixture,apply:true,expectedRevision:'empty'});
            if(withDestinationAccounts) assert.equal(await importPosted(ledger,examples,'2030-03-01',retrievedAt),4);
            const names=['rrsp','resp'],tokens=['FIXRET','FIXEDU'];
            const plans=names.map((kind,i)=>({
                id:'fixture-'+kind, kind, title:'Fixture '+kind, ...(kind==='resp'?{beneficiaryName:'Example learner'}:{}),
                from,through,currency:'CAD',attribution:'unconfirmed', retrievedAt, personalGoalCents:100000,
                targetAccountId:withDestinationAccounts?[accountMap[retirement],accountMap[education]][i]:'unlinked-'+kind, debitAccounts:['bank'],exactTransferDescriptions:[],
                verifiedTransferTransactionIds:exampleIds.slice(i*2,i*2+2),
            }));
            const config={schema:1,timezone:'UTC',daysPerMonth:30,plans};
            const policy={schema:1,rules:plans.map((plan,i)=>({
                planId:plan.id,sourceAccountKey:sourceExpenseKey('account',item,source),canonicalAccountId:'bank',
                targetAccountId:plan.targetAccountId,reference:tokens[i],from,through,evidenceTransactionIds:plan.verifiedTransferTransactionIds,
            }))};
            await mkdir(join(directory,'contributions'));
            await writeFile(join(directory,'contributions','config.json'),JSON.stringify(config));
            await writeFile(join(directory,'contributions','inference-policy.json'),JSON.stringify(policy));

            const rrsp=native('retirement-sent','2030-03-08',71.33,reference('FIXRET'));
            const resp=native('education-sent','2030-03-09',42.35,reference('FIXEDU'));
            const mirrors=withDestinationAccounts ? [
                native('retirement-mirror',rrsp.date,-rrsp.amount,rrsp.merchant_name,{account_id:retirement,transfer_transaction_id:rrsp.transaction_id}),
                native('education-mirror',resp.date,-resp.amount,resp.merchant_name,{account_id:education,transfer_transaction_id:resp.transaction_id}),
            ] : [];
            const rows=[rrsp,resp,...mirrors,...reused.map(c=>c.row),
                native('generic','2030-03-10',51,null), native('lookalike','2030-03-11',51,reference('FIXRETX')),
                native('other-source','2030-03-12',51,rrsp.merchant_name,{account_id:other}), native('pending','2030-03-13',51,resp.merchant_name,{pending:true}),
            ];
            const nativeAccounts=[...new Set(rows.map(r=>r.account_id))];
            const accounts=nativeAccounts.map(id=>({item_id:item,account_id:id,name:'Fixture '+id}));
            const query={query_type:'transactions',include_transfers:true,date:{op:'between',val:[from,through]},account_id:{op:'in',val:nativeAccounts}};
            const expenses=new FinanceSourceExpensesStore(directory);
            const snapshot=prepareSourceExpenses({collectedAt:retrievedAt,accounts,transactions:{query,pages:pages(rows)}},clock);
            await expenses.save(snapshot,'empty',clock);
            const view=async goals=>readContributionsView(directory,await ledger.read(),clock,goals);
            if (withDestinationAccounts) {
                const before=await view(false);
                assert.deepEqual(before.plans.map(p=>p.inferredCents),[7133,4235]);
                assert(before.plans.every(p=>p.inferredPayments[0].bankReceiptConfirmed===false));
            }
            assert.equal(await importPosted(ledger,rows,from,retrievedAt,existing),5+mirrors.length);
            const verify=async()=>{
                const state=await ledger.read();
                for(const row of [rrsp,resp]) {
                    const stored=state.data.transactions.filter(r=>r.id===canonicalId(row));
                    assert.equal(stored.length,1);
                    assert.equal(stored[0].description,row.merchant_name);
                }
                for(const {label,row} of reused) {
                    assert.equal(state.data.transactions.find(t=>t.id===existing.get(row.transaction_id)).description,label);
                }
                const legacy=await view(false), requested=await view(true);
                assert(requested.plans.every(plan=>plan.from===from));
                assert(legacy.plans.every(plan=>!Object.hasOwn(plan,'from')));
                assert.ok(!Object.hasOwn(requested,'inferencePolicySha256'));
                for(const plan of requested.plans) {
                    for(const key of ['inferredCents','inferredPayments','inferenceStatus']) {
                        assert.ok(!Object.hasOwn(plan,key), 'The sent goal must omit '+key);
                    }
                    assert.ok(!plan.warnings.includes('destination-unverified'));
                    assert.equal(plan.identifiedCents,plan.sourcePersonalGoal.sentCents);
                    assert.deepEqual(plan.payments.map(t=>t.id),plan.sourcePersonalGoal.payments.map(t=>t.id));
                }
                assert.deepEqual(requested.plans.map(p=>p.sourcePersonalGoal.sentCents),[7133+3125,4235]);
                assert.deepEqual(requested.plans.map(p=>p.sourcePersonalGoal.payments.map(t=>t.id)),
                    [[canonicalId(rrsp),existing.get('verified-original')],[canonicalId(resp)]]);
                assert(requested.plans.every(p=>p.sourcePersonalGoal.basis==='verified-outgoing-transfers'));
                assert(legacy.plans.every(p=>p.inferredPayments.length===0 && p.identifiedCents===0));
                if(withDestinationAccounts) assert(legacy.plans.every(p=>p.inferenceStatus==='partial-canonical-overlap'));
            };
            await verify();
            assert.equal(await importPosted(ledger,rows,from,'2030-03-15T18:01:00.000Z',existing),0);
            await verify();
        } finally {
            const actual=await realpath(directory);
            assert.equal(dirname(actual),root);
            await rm(actual,{recursive:true,force:true});
        }
    });
}
