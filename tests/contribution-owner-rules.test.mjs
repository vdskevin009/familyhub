import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { financeFeedQueries, prepareFinanceFeed } from '../apps/worker/src/finances-full-feed.ts';
import { pluginTransactionKey } from '../apps/worker/src/finances-plugin-import.ts';
import { prepareOwnerGoalFixture } from './owner-goal-fixture.mjs';

async function setup(t, scenario) {
    const directory = await mkdtemp(join(tmpdir(), 'familyhub-synthetic-owner-goals-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return prepareOwnerGoalFixture(directory, scenario);
}
const byKind = view => Object.fromEntries(view.plans.map(plan => [plan.kind, plan.sourcePersonalGoal]));

test('owner labels identify only posted outgoing RRSP and RESP debits after statement/native reconciliation and replay', async t => {
    const f = await setup(t, 'mixed');
    const before = await f.ledger.read();
    const originalRules = await readFile(f.policyFile);
    async function verify() {
        const view = await f.read();
        assert.equal(view.goalProjection, 'owner-classified-outgoing-v1');
        const goals = byKind(view);
        assert.deepEqual(Object.keys(goals).sort(), ['resp', 'rrsp']);
        assert.equal(goals.rrsp.sentCents, 4375);
        assert.deepEqual(goals.rrsp.payments.map(p => p.id), [f.ids.exact, f.ids['suffix-retirement']]);
        assert.equal(goals.resp.sentCents, 2650);
        assert.deepEqual(goals.resp.payments.map(p => p.id), [f.ids['suffix-education']]);
        for (const goal of Object.values(goals)) {
            assert.equal(goal.status, 'partial');
            assert.equal(goal.remainingCents, null);
        }
        assert.ok(!Object.hasOwn(view, 'inferencePolicySha256'));
        for (const rule of f.policy.rules) {
            assert.ok(!JSON.stringify(view).includes(rule.labelEquals ?? rule.labelSuffix));
        }
    }
    await verify();
    const afterRead = await f.ledger.read();
    assert.deepEqual(afterRead, before);
    const replay = await f.ledger.import({ bundle: f.bundle, expectedRevision: afterRead.revision, apply: true });
    assert.equal(replay.alreadyImported, true);
    await verify();
    assert.deepEqual(await readFile(f.policyFile), originalRules);
});

test('a pending transfer is excluded and its warning belongs only to the matching plan', async t => {
    const f = await setup(t, 'pending');
    const goals = byKind(await f.read());
    assert.equal(goals.rrsp.sentCents, 4375);
    assert.equal(goals.rrsp.status, 'partial');
    assert.ok(goals.rrsp.warnings.includes('pending-excluded'));
    assert.equal(goals.resp.sentCents, 2650);
    assert.ok(!goals.resp.warnings.includes('pending-excluded'));
});

test('one pending debit with two conflicting classifications leaves both personal goals unknown', async t => {
    const f = await setup(t, 'ambiguous-pending-only');
    const goals = byKind(await f.read());
    assert.deepEqual(Object.keys(goals).sort(), ['resp', 'rrsp']);
    for (const goal of Object.values(goals)) {
        assert.deepEqual(goal.warnings, ['pending-excluded']);
        assert.equal(goal.status, 'partial');
        assert.equal(goal.sentCents, null);
        assert.equal(goal.remainingCents, null);
        assert.deepEqual(goal.payments, []);
    }
});

test('matching words on a different institution do not establish these goals or certify zero', async t => {
    const f = await setup(t, 'wrong-bank');
    for (const goal of Object.values(byKind(await f.read()))) {
        assert.equal(goal.sentCents, null);
        assert.equal(goal.remainingCents, null);
        assert.deepEqual(goal.payments, []);
    }
});

test('an ambiguous owner rule cannot override conflicting evidence or credit two plans', async t => {
    const f = await setup(t, 'clean');
    // One original now meets an exact-label RRSP rule and an RESP suffix rule.
    f.policy.rules[0].labelEquals = 'FI123 TFR-TO EXQX02';
    await writeFile(f.policyFile, JSON.stringify(f.policy));
    const goals = byKind(await f.read());
    assert.ok(goals.rrsp.payments.every(p => p.id !== f.ids['suffix-education']));
    assert.ok(goals.resp.payments.every(p => p.id !== f.ids['suffix-education']));
    assert.equal(goals.resp.sentCents, null);
    assert.equal(goals.rrsp.sentCents, 1125);
    assert.ok(goals.resp.warnings.includes('attribution-incomplete'));
});

test('a plan without a verified beneficiary does not acquire outgoing education transfers', async t => {
    const f = await setup(t, 'clean');
    const plan = f.config.plans.find(p => p.kind === 'resp');
    delete plan.beneficiaryName;
    delete plan.beneficiaryId;
    await writeFile(f.configFile, JSON.stringify(f.config));
    const goals = byKind(await f.read());
    assert.equal(goals.resp.sentCents, null);
    assert.deepEqual(goals.resp.payments, []);
    assert.equal(goals.rrsp.sentCents, 4375);
});

test('a verified historical row cannot replace or repair a missing or mismatched sending-account and plan binding', async t => {
    const f = await setup(t, 'clean');
    for (const change of [
        config => { delete config.sourcePersonalGoals; },
        config => { config.sourcePersonalGoals.find(p => p.kind === 'resp').planIdentitySha256 = 'e'.repeat(64); },
        config => { config.sourcePersonalGoals.find(p => p.kind === 'resp').sources[0].identityFingerprint = 'different-fixture-account'; },
    ]) {
        const config = structuredClone(f.config);
        config.plans.find(p => p.kind === 'resp').verifiedTransferTransactionIds = [f.ids['suffix-education']];
        change(config);
        await writeFile(f.configFile, JSON.stringify(config));
        const result = byKind(await f.read()).resp;
        assert.equal(result.sentCents, null);
        assert.equal(result.remainingCents, null);
        assert.deepEqual(result.payments, []);
    }
});

test('unreadable original bindings cannot promote a conflicting retained statement label; a surviving verified debit still counts', async t => {
    const f = await setup(t, 'mixed');
    const state = await f.ledger.read();
    const evidence = structuredClone(f.bundle.pluginFeedEvidence.evidence);
    const original = evidence.transactions.pages[0].result.items.find(row => row.transaction_id === 'suffix-education');
    const mapping = { ...f.bundle.pluginEvidence.plan, expectedRevision: state.revision,
        from: original.date, through: original.date, retrievedAt: '2026-10-31T20:00:00Z',
        resolutions: { [pluginTransactionKey(original)]: { kind: 'existing', ledgerId: f.ids['suffix-education'] } } };
    const queries = financeFeedQueries(mapping);
    Object.assign(evidence.transactions.pages[0].result, { items: [original], result_count: 1 });
    evidence.transactions.query = queries.transactions;
    evidence.holdings.query = queries.investment_holdings;
    evidence.activity.query = queries.investment_transactions;
    const { bundle } = prepareFinanceFeed(evidence, mapping, state);
    await f.ledger.import({ bundle, expectedRevision: state.revision, apply: true });

    // Simulate damage to this test's first private archive, retaining its reference in the synthetic ledger.
    const hash = createHash('sha256').update(JSON.stringify(f.bundle)).digest('hex');
    assert.ok(state.imports.some(item => item.hash === hash));
    const unavailable = join(f.directory, 'finances', 'sources', hash + '.json');
    await writeFile(unavailable, '{}');
    const goals = byKind(await f.read());
    assert.ok(!goals.rrsp.payments.some(p => p.id === f.ids.conflict));
    assert.equal(goals.resp.sentCents, 2650);
    assert.deepEqual(goals.resp.payments.map(p => p.id), [f.ids['suffix-education']]);
    assert.equal(goals.resp.status, 'partial');
});
