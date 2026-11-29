import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preparePlaidOwnerGoalsFixture, sha} from './plaid-owner-goals-fixture.mjs';
import {sentGoalPlanIdentity} from '../apps/worker/src/contribution-sent-goal.ts';
import {contributionTransferReference} from '../apps/worker/src/contribution-inference.ts';

async function fixture(t) {
    const dir = await mkdtemp(join(tmpdir(),'fh-independent-goal-fixture-'));
    t.after(() => rm(dir,{recursive:true,force:true}));
    return preparePlaidOwnerGoalsFixture(dir);
}
function addBeneficiaryPolicy(f) {
    const plan = f.config.plans.find(p => p.kind === 'resp');
    const debit = f.canonical[3];
    Object.assign(plan,{attribution:'confirmed',sourceOwnerId:'test-sender',beneficiaryId:'test-student'});
    f.proof.accounts[0].ownerId = plan.sourceOwnerId;
    const account = f.state.data.accounts.find(a => a.id === debit.accountId);
    const reference = contributionTransferReference(debit.description);
    assert.ok(reference,'The fictional transfer must have a real parsed destination token.');
    const policy = {planId:plan.id, kind:plan.kind, ownerId:plan.sourceOwnerId, beneficiaryId:plan.beneficiaryId,
        planIdentitySha256:sentGoalPlanIdentity(plan), beneficiaryEvidenceSha256:sha('evidence for this test student'),
        sources:[{accountId:account.id, identityFingerprint:account.identity, itemId:'fixture-item',
            providerAccountId:'fixture-sending-account',ownershipEvidenceSha256:sha('test account ownership')}],
        transfers:[],references:[{accountId:account.id,reference,evidenceSha256:sha('test destination designation')}]};
    f.config.sourcePersonalGoals = [policy];
    return {policy,plan,debit};
}
function locations(result,id) {
    const groups = result.plans.map(p => [p.id,p.sourcePersonalGoal])
        .concat(result.unallocatedTransfers.map(p => ['unallocated-'+p.kind,p.sourcePersonalGoal]),
            [['tfsa',result.tfsaTransfers.sourcePersonalGoal]]);
    return groups.flatMap(([name,section]) => section.payments.filter(p => p.id === id).map(() => name));
}

test('a proven RESP beneficiary receives a posted debit once; competing valid plans keep it solely in the general group',async t => {
    const f = await fixture(t);
    const {policy,plan,debit} = addBeneficiaryPolicy(f);
    await f.seal(); await f.save();
    const accepted = await f.read();
    assert.deepEqual(locations(accepted,debit.id),[plan.id]);
    const reported = accepted.plans.find(p => p.id === plan.id);
    assert.equal(reported.personalGoalCents,plan.personalGoalCents);
    assert.equal(reported.sourcePersonalGoal.remainingCents,null);
    assert.equal(reported.sourcePersonalGoal.sentCents,debit.outflowCents);
    assert.equal(reported.sourcePersonalGoal.status,'partial');
    assert.equal(accepted.tfsaTransfers.personalGoalCents,undefined);
    assert.equal(accepted.tfsaTransfers.sourcePersonalGoal.remainingCents,null);
    const other = {...plan,id:'other-synthetic-education-plan',beneficiaryId:'another-test-student',beneficiaryName:'Fictional second student'};
    f.config.plans.push(other);
    f.config.sourcePersonalGoals.push({...policy,planId:other.id,beneficiaryId:other.beneficiaryId,
        planIdentitySha256:sentGoalPlanIdentity(other),beneficiaryEvidenceSha256:sha('second fictional designation')});
    await f.save();
    assert.deepEqual(locations(await f.read(),debit.id),['unallocated-resp']);
});

test('an ordinary later destination credit cannot increase either goal after two distinct equal outgoing debits',async t => {
    const f = await fixture(t);
    const plan = f.config.plans.find(p => p.kind === 'rrsp');
    Object.assign(plan,{sourceOwnerId:'test-sender',beneficiaryId:'test-sender'});
    f.proof.accounts[0].ownerId = plan.sourceOwnerId;
    const credit = f.canonical.find(r => r.outflowCents === -4040);
    const oldProof = f.proof.rows.find(p => p.id === credit.id);
    f.state.data.transactions = f.canonical.filter(r => r.id !== credit.id);
    f.proof.rows = f.proof.rows.filter(p => p.id !== credit.id);
    await f.seal(); await f.save();
    const before = await f.read();
    const paid = before.plans.find(p => p.id === plan.id).sourcePersonalGoal;
    assert.deepEqual(paid.payments.map(p => [p.date,p.amountCents]),[['2026-05-16',4040],['2026-05-20',4040]]);
    assert.equal(new Set(paid.payments.map(p => p.id)).size,2);
    const destination = f.state.data.accounts.find(a => a.id === 'rrsp');
    f.proof.accounts.push({accountId:destination.id,identitySha256:sha(destination.identity),currency:destination.currency,ownerId:plan.sourceOwnerId});
    f.state.data.transactions.push({...credit,accountId:destination.id});
    f.proof.rows.push({...oldProof,accountId:destination.id});
    await f.seal(); await f.save();
    const after = await f.read();
    assert.deepEqual(after,before);
    assert.deepEqual(locations(after,credit.id),[]);
    assert.deepEqual(await f.read(),after);
});

test('a missing beneficiary attestation cannot allocate a verified education debit to a named person',async t => {
    const f = await fixture(t);
    const {policy,debit} = addBeneficiaryPolicy(f);
    policy.beneficiaryEvidenceSha256 = '';
    await f.seal(); await f.save();
    const result = await f.read();
    assert.deepEqual(locations(result,debit.id),['unallocated-resp']);
    const education = result.plans.find(p => p.kind === 'resp');
    assert.equal(education.sourcePersonalGoal.remainingCents,null);
    assert.equal(education.sourcePersonalGoal.sentCents,null);
});

test('an explicit unassigned transfer cannot be credited to the personal RESP through its general reference',async t => {
    const f = await fixture(t);
    const {policy,debit} = addBeneficiaryPolicy(f);
    policy.transfers.push({id:debit.id,outcome:'unassigned',evidenceSha256:sha('fictional transfer marked unassigned')});
    await f.seal(); await f.save();
    const result = await f.read();
    const education = result.plans.find(p => p.kind === 'resp');
    assert.equal(education.sourcePersonalGoal.sentCents,null);
    assert.ok(!locations(result,debit.id).includes(education.id));
});

test('an RESP plan source scope that contradicts the verified sending identity cannot allocate its debit',async t => {
    const f = await fixture(t);
    const {policy,debit} = addBeneficiaryPolicy(f);
    policy.sources[0].identityFingerprint = 'different-synthetic-identity';
    await f.seal(); await f.save();
    const result = await f.read();
    assert.deepEqual(locations(result,debit.id),['unallocated-resp']);
    const education = result.plans.find(p => p.kind === 'resp').sourcePersonalGoal;
    assert.equal(education.sentCents,null);
    assert.equal(education.remainingCents,null);
});
