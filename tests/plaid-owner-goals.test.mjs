import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preparePlaidOwnerGoalsFixture,sha} from './plaid-owner-goals-fixture.mjs';
import {FinanceLibrary} from '../apps/worker/src/finance-library.ts';
import {readContributionsView} from '../apps/worker/src/contributions-view.ts';
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'fh-plaid-goals-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  return preparePlaidOwnerGoalsFixture(dir);
}
const group=(v,kind)=>v.unallocatedTransfers.find(s=>s.kind===kind)?.sourcePersonalGoal;
test('actual Goals reader counts exact outgoing originals once by kind without assigning them to an unproved beneficiary',async t=>{
  const f=await fixture(t), result=await f.read();
  assert.equal(group(result,'rrsp').sentCents,9341);assert.equal(group(result,'rrsp').payments.length,3);
  assert.equal(group(result,'resp').sentCents,6190);assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,7080);
  assert.equal(result.tfsaTransfers.from,'2026-01-01');assert.equal(result.tfsaTransfers.through,'2026-11-29');
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.status,'partial');assert.equal(result.tfsaTransfers.sourcePersonalGoal.remainingCents,null);
  assert.equal(result.tfsaTransfers.personalGoalCents,undefined);
  assert.ok(result.plans.every(p=>p.sourcePersonalGoal.sentCents===null));
  const json=JSON.stringify(result);for(const token of ['FIXTURE RETIREMENT','YX42','Fiction Trust',f.proof.pages[0]])assert.ok(!json.includes(token));
});
test('owner-attested personal RRSP scope preserves both separate debits and removes them from the generic group',async t=>{
  const f=await fixture(t);
  Object.assign(f.config.plans.find(p=>p.kind==='rrsp'),{sourceOwnerId:'fiction-owner',beneficiaryId:'fiction-owner'});
  f.proof.accounts[0].ownerId='fiction-owner';await f.seal();await f.save();
  const result=await f.read(), personal=result.plans.find(p=>p.kind==='rrsp').sourcePersonalGoal;
  assert.equal(personal.sentCents,8080);assert.equal(personal.payments.length,2);
  assert.equal(group(result,'rrsp').sentCents,1261);assert.equal(personal.remainingCents,null);
  assert.deepEqual(await f.read(),result);
});
test('duplicate evidence, modified active rows, missing seal and issuer mismatch each yield unknown',async t=>{
  const f=await fixture(t);
  const fails=async()=>{const v=await f.read();assert.equal(v.tfsaTransfers.sourcePersonalGoal.status,'unavailable');
    assert.equal(v.tfsaTransfers.sourcePersonalGoal.sentCents,null);assert.equal(v.unallocatedTransfers.length,0);};
  f.proof.rows.push(f.proof.rows[0]);await f.seal();await fails();f.proof.rows.pop();
  f.proof.institution='Other Bank';await f.seal();await fails();f.proof.institution='Fiction Trust';await f.seal();
  const label=f.canonical[0].description;f.canonical[0].description='FIXTURE SAVINGS';await fails();f.canonical[0].description=label;
  await writeFile(join(f.directory,'contributions','plaid-owner-proof.sha256'),'f'.repeat(64));await fails();
});
test('unmatched account identity, partial source, duplicate flag and conflicting household decisions remain conservative',async t=>{
  const f=await fixture(t);
  f.canonical[4].duplicateCandidate=true; f.state.decisions[f.canonical[3].id]={nature:'expense',category:'travel',note:'',updatedAt:'2026-11-29'};
  const result=await f.read();assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,null);
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.status,'partial');assert.equal(group(result,'resp'),undefined);
  f.proof.accounts[0].identitySha256='f'.repeat(64);await f.seal();
  assert.equal((await f.read()).tfsaTransfers.sourcePersonalGoal.status,'unavailable');
});
test('product-level tracking survives missing personal plans without creating a target',async t=>{
  const f=await fixture(t);
  await rm(join(f.directory,'contributions','config.json'));
  const result=await f.read();assert.deepEqual(result.plans,[]);
  assert.equal(group(result,'rrsp').sentCents,9341);
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,7080);
  assert.equal(result.tfsaTransfers.personalGoalCents,undefined);
});

test('a newly committed posted debit invalidates the prior seal until its original row is attested',async t=>{
  const f=await fixture(t), library=new FinanceLibrary(join(f.directory,'finances'));
  const read=async()=>readContributionsView(f.directory,await library.read(),new Date('2026-11-29T17:00:00Z'),true,true);
  assert.equal((await read()).tfsaTransfers.sourcePersonalGoal.payments.length,1);
  const earlier=structuredClone(f.proof);
  const original={transaction_id:'fiction-later-debit',account_id:'fiction-source',date:'2026-11-27',
    pending:false,amount:17.23,iso_currency_code:'CAD',original_description:'FIXTURE SAVINGS'};
  const page=Buffer.from(JSON.stringify({transactions:[original]})), fingerprint=sha(JSON.stringify(['plaid','transactions','fiction-item',original.transaction_id]));
  const row={...f.canonical[4],id:'plaid:'+fingerprint,fingerprint,date:original.date,outflowCents:1723,
    description:original.original_description,sources:[{name:'Plaid Transactions',sha256:sha(page),page:3,record:1}]};
  f.state.data.transactions.push(row);f.state.revision='fixture-revision-after-normal-import';await f.save();
  const ledger=join(f.directory,'finances','ledger.json'), committed=await readFile(ledger);
  const stale=await read();assert.equal(stale.tfsaTransfers.sourcePersonalGoal.status,'unavailable');
  assert.equal(stale.tfsaTransfers.sourcePersonalGoal.sentCents,null);assert.deepEqual(stale.unallocatedTransfers,[]);
  // Only the synthetic operator fixture supplies a new attestation. The worker
  // cannot mint one from the changed ledger or from the previous seal.
  f.proof.pages.push(sha(page));f.proof.through='2026-11-27';f.proof.capturedAt='2026-11-28T10:00:00Z';
  f.proof.rows.push({id:row.id,accountId:row.accountId,date:row.date,currency:row.currency,
    outflowCents:row.outflowCents,labelSha256:sha(row.description),page:3,record:1});await f.seal();
  const fresh=await read();assert.equal(fresh.tfsaTransfers.sourcePersonalGoal.payments.length,2);
  assert.equal(fresh.tfsaTransfers.sourcePersonalGoal.sentCents,8803);assert.equal(fresh.tfsaTransfers.sourcePersonalGoal.status,'partial');
  assert.deepEqual(await read(),fresh);
  Object.assign(f.proof,earlier);await f.seal();assert.equal((await read()).tfsaTransfers.sourcePersonalGoal.sentCents,null);
  assert.deepEqual(await readFile(ledger),committed);
});

test("owner-approved Plaid goal selection allocates the exact recognized transfers without destination credit",async t=>{
  const f=await fixture(t);
  const expected={rrsp:8080,resp:6190};
  f.config.ownerConfirmedPlaidGoals=Object.fromEntries(f.config.plans.map(p=>[p.kind,p.id]));
  await f.save();
  const result=await f.read();
  for(const plan of result.plans) {
    assert.equal(plan.sourcePersonalGoal.sentCents,expected[plan.kind]);
    assert.equal(plan.sourcePersonalGoal.remainingCents,null);
    assert.equal(group(result,plan.kind)?.sentCents,plan.kind==="rrsp" ? 1261 : undefined);
  }
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,7080);
  const payments=result.plans.flatMap(p=>p.sourcePersonalGoal.payments);
  assert.equal(new Set(payments.map(p=>p.id)).size,payments.length);
  f.config.ownerConfirmedPlaidGoals.resp="not-the-resp-goal";
  await f.save();
  const mismatched=await f.read();
  assert.equal(mismatched.plans.find(p=>p.kind==="resp").sourcePersonalGoal.sentCents,null);
  assert.equal(group(mismatched,"resp").sentCents,6190);
});

test("Plaid coverage requires all sealed pages and covers the elapsed goal period, not future dates",async t=>{
  const f=await fixture(t);
  f.config.ownerConfirmedPlaidGoals=Object.fromEntries(f.config.plans.map(p=>[p.kind,p.id]));
  for(const plan of f.config.plans) plan.debitAccounts=["bank"];
  const reversed=new Set(f.canonical.filter(row=>Math.abs(row.outflowCents)===813).map(row=>row.id));
  f.state.data.transactions=f.state.data.transactions.filter(row=>!reversed.has(row.id));
  f.proof.rows=f.proof.rows.filter(row=>!reversed.has(row.id));
  f.proof.through="2026-11-29";
  f.proof.capturedAt="2026-11-29T16:00:00.000Z";
  let offset=0;
  const pages=f.proof.pages.map((_,i)=>{
    const pending=1,returned=f.proof.rows.filter(row=>row.page===i+1).length+pending;
    const result={offset,returned,pending};offset+=returned;return result;
  });
  f.proof.pagination={total:offset,pages};
  await f.save();await f.seal();
  const complete=await f.read();
  assert.ok(complete.plans.every(p=>p.sourcePersonalGoal.status==="complete"));
  for(const p of complete.plans){
    const target=f.config.plans.find(goal=>goal.id===p.id).personalGoalCents;
    assert.equal(p.sourcePersonalGoal.remainingCents,Math.max(0,target-p.sourcePersonalGoal.sentCents));
  }
  f.proof.pagination.pages[0].offset=1;
  await f.seal();
  const gap=await f.read();
  assert.ok(gap.plans.every(p=>p.sourcePersonalGoal.status==="partial"));
  assert.deepEqual(gap.plans.map(p=>p.sourcePersonalGoal.sentCents),complete.plans.map(p=>p.sourcePersonalGoal.sentCents));
});
