import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewedGoalDebits } from '../apps/worker/src/contribution-inference.ts';
import { respSentFixture } from './resp-sent-goal-fixture.mjs';

const accountKey = 'fsi_'+ 'c'.repeat(64);
function fixture() {
    const { config, state, today }=respSentFixture('empty');
    delete config.sourcePersonalGoals;
    const plan=config.plans[1];
    plan.verifiedTransferTransactionIds=['anchor-a','anchor-b'];
    const rule={ planId:plan.id, sourceAccountKey:accountKey, canonicalAccountId:'bank',
        targetAccountId:'old-plan-binding', reference:'FICTRET', from:plan.from, through:plan.through,
        evidenceTransactionIds:[...plan.verifiedTransferTransactionIds] };
    const tx=(id,date,description='FX123 TFR-TO FICTRET')=>({id,date,description,accountId:'bank',currency:'CAD',
        status:'posted',outflowCents:1234,occurrence:1,fingerprint:id,sources:[{name:'synthetic'}],hints:[]});
    state.data.transactions=[tx('anchor-a','2026-03-04'),tx('anchor-b','2026-03-14'),
        tx('native','2026-04-03'),tx('not-bound','2026-04-04'),tx('too-early','2026-03-30'),
        tx('other-ref','2026-04-05','FX123 TFR-TO FICTRETX'),tx('generic','2026-04-06','Bank Transfer')];
    const bindings={accounts:{[accountKey]:'bank'},transactions:{a:'native',b:'too-early',c:'other-ref',d:'generic'}};
    const proof=reference=>({sourceAccountKey:accountKey,reference});
    const originals={native:proof('FICTRET'),'not-bound':proof('FICTRET'),'too-early':proof('FICTRET'),
        'other-ref':proof('FICTRETX'),generic:proof(null)};
    const policy={schema:1,rules:[rule]};
    return { config,state,plan,rule,bindings,policy,originals, run:()=>reviewedGoalDebits(state,config,policy,today,bindings,originals).get(plan.id)?.ids };
}
test('a reviewed reference follows only bound rows in its source account and effective period',()=>{
    const f=fixture();
    assert.deepEqual([...f.run()].sort(),['anchor-a','anchor-b','native']);
    f.bindings.accounts[accountKey]='other-account';
    assert.equal(f.run(),undefined);
});
test('one defective rule is isolated; competing claims on the same reference both abstain',()=>{
    const f=fixture();
    f.policy.rules.push({...f.rule, planId:f.config.plans[0].id, reference:'OTHERREF', evidenceTransactionIds:[]});
    assert.ok(f.run().has('native'));
    f.policy.rules[1].reference=f.rule.reference;
    assert.equal(f.run(),undefined);
});
test('a retained ledger label cannot override a missing, generic, conflicting or wrong-account original',()=>{
    for(const proof of [undefined,{sourceAccountKey:accountKey,reference:null},{sourceAccountKey:accountKey,reference:'OTHERREF'},
        {sourceAccountKey:'fsi_'+'d'.repeat(64),reference:'FICTRET'}]){
        const f=fixture();
        f.originals.native=proof;
        assert.ok(!f.run().has('native'));
    }
    const f=fixture(), row=f.state.data.transactions.find(t=>t.id==='native');
    row.description='Bank Transfer';
    assert.ok(f.run().has(row.id));
    row.description='FX123 TFR-TO OTHERREF';
    assert.ok(!f.run().has(row.id));
});
test('the two reviewed examples must be distinct and belong to this exact originating account',()=>{
    for(const change of [{fingerprint:'anchor-a'}, {accountId:'second-account'}]){
        const f=fixture();
        f.plan.debitAccounts.push('second-account');
        Object.assign(f.state.data.transactions[1],change);
        assert.equal(f.run(),undefined);
    }
});
test('additional verified examples from another permitted issuer do not extend this rule to that account',()=>{
    const f=fixture();
    f.plan.debitAccounts.push('another-account');
    const other={...f.state.data.transactions[0],id:'other-anchor',accountId:'another-account',fingerprint:'other-anchor'};
    f.state.data.transactions.push(other,{...other,id:'other-new',fingerprint:'other-new',date:'2026-04-03'});
    f.plan.verifiedTransferTransactionIds.push(other.id);
    f.rule.evidenceTransactionIds.push(other.id);
    f.bindings.transactions.other='other-new';
    assert.deepEqual([...f.run()].sort(),['anchor-a','anchor-b','native']);
    other.description='Bank Transfer';
    assert.equal(f.run(),undefined);
});
