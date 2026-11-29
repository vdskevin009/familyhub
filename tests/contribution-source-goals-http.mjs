import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { respSentFixture } from './resp-sent-goal-fixture.mjs';

test('paired Contributions GET preserves the legacy envelope and opts both plans into sent-transfer evidence', async () => {
    const tempRoot = await realpath(tmpdir());
    const data = await mkdtemp(join(tempRoot, 'familyhub-synthetic-sent-http-'));
    let worker, stopped;
    try {
        const { state, config, today } = respSentFixture('complete');
        for (const account of state.data.accounts) Object.assign(account, { asOf: today, balanceCents: null });
        for (const plan of config.plans) {
            plan.through = today;
            plan.targetAccountId = 'absent-synthetic-destination';
            plan.exactTransferDescriptions = ['SYNTHETIC LEGACY TRANSFER'];
        }
        const configFile = join(data, 'contributions', 'config.json');
        const { sourcePersonalGoals, ...legacyConfig } = config;
        const key = 'synthetic-source-goals-http-key';
        await mkdir(join(data, 'finances'));
        await mkdir(join(data, 'contributions'));
        await writeFile(join(data, 'pairing-key.txt'), key);
        const ledgerFile = join(data, 'finances', 'ledger.json');
        await writeFile(ledgerFile, JSON.stringify(state));
        await writeFile(configFile, JSON.stringify(legacyConfig));
        const originalLedger = await readFile(ledgerFile);
        const originalConfig = await readFile(configFile);

        const reservation = createServer();
        reservation.listen(0, '127.0.0.1');
        await once(reservation, 'listening');
        const port = reservation.address().port;
        await new Promise(resolve => reservation.close(resolve));
        const workerPath = fileURLToPath(new URL('../apps/worker/dist/index.js', import.meta.url));
        worker = spawn(process.execPath, [workerPath], {
            windowsHide: true, stdio: 'ignore',
            env: { ...process.env, FAMILYHUB_WORKER_HOST: '127.0.0.1', FAMILYHUB_WORKER_PORT: String(port), FAMILYHUB_WORKER_DATA: data,
                FAMILYHUB_ALLOWED_ORIGINS: 'https://dashboard-fixture.invalid' },
        });
        stopped = once(worker, 'exit');
        const endpoint = 'http://127.0.0.1:' + port;
        const headers = { 'x-familyhub-key': key };
        for (let attempt = 0; attempt < 100; attempt++) {
            assert.equal(worker.exitCode, null, 'the isolated worker must start');
            try { if ((await fetch(endpoint + '/health', { headers })).ok) break; } catch {}
            await delay(100);
        }
        async function read(suffix = '') {
            const response = await fetch(endpoint + '/contributions/progress' + suffix, { headers });
            assert.equal(response.status, 200);
            return response.json();
        }
        const optedIn = endpoint + '/contributions/progress?sourceGoals=1';
        assert.equal((await fetch(optedIn)).status, 401);
        assert.equal((await fetch(optedIn, {headers: {...headers, origin:'https://other-fixture.invalid'}})).status, 403);
        const paired = await fetch(optedIn, {headers: {...headers, origin:'https://dashboard-fixture.invalid'}});
        assert.equal(paired.status, 200);
        assert.equal(paired.headers.get('cache-control'), 'no-store');
        assert.equal(paired.headers.get('access-control-allow-origin'), 'https://dashboard-fixture.invalid');
        const original = await read();
        assert.deepEqual(original.plans.map(plan => plan.kind).sort(), ['resp','rrsp']);
        assert(original.plans.every(plan => !Object.hasOwn(plan, 'sourcePersonalGoal') && !Object.hasOwn(plan, 'from')));
        assert(original.plans.every(plan => plan.warnings.includes('destination-unverified')));
        const unavailable = await read('?sourceGoals=1');
        assert.equal(unavailable.plans.length, 2);
        for (const plan of unavailable.plans) {
            const { warnings, ...amounts } = plan.sourcePersonalGoal;
            assert.deepEqual(amounts, {
                basis:'verified-outgoing-transfers', status:'unavailable', sentCents:null, remainingCents:null,
                payments:[],
            });
            assert.deepEqual([...warnings].sort(), ['beneficiary-unverified','source-account-unverified']);
            assert.equal(plan.identifiedCents, 0, 'an older client expects a numeric sum of the identified rows');
            assert.equal(plan.remainingCents, null);
            assert.deepEqual(plan.payments, []);
        }
        await writeFile(configFile, JSON.stringify({ ...legacyConfig, sourcePersonalGoals }));
        assert.deepEqual(await read(), original, 'the whole legacy response is independent of the sent-goal policy');
        const enriched = await read('?sourceGoals=1');
        assert(enriched.plans.every(plan => plan.from === config.plans.find(item => item.id === plan.id).from));
        const byKind = Object.fromEntries(enriched.plans.map(plan => [plan.kind, plan]));
        for (const [kind, sentCents, id] of [['rrsp',4500,'retirement-one'], ['resp',9000,'sent-one']]) {
            const plan = byKind[kind];
            const goal = plan.sourcePersonalGoal;
            assert.equal(goal.basis, 'verified-outgoing-transfers');
            assert.equal(goal.status, 'partial');
            assert.ok(goal.warnings.includes('coverage-incomplete'));
            assert.equal(goal.sentCents, sentCents);
            assert.deepEqual(goal.payments.map(payment => payment.id), [id]);
            assert.deepEqual(plan.payments.map(payment => payment.id), [id]);
            assert.equal(plan.identifiedCents, sentCents);
            assert.equal(plan.remainingCents, null);
            assert.ok(!plan.warnings.includes('destination-unverified'));
        }
        const ownerOnly = await read('?sourceGoals=1&ownerRules=1');
        assert.equal(ownerOnly.goalProjection, 'owner-classified-outgoing-v1');
        assert.deepEqual(ownerOnly.plans.map(p => [p.id, p.title, p.personalGoalCents, p.deadline]),
            config.plans.map(p => [p.id, p.title, p.personalGoalCents, p.through]));
        for (const plan of ownerOnly.plans) {
            assert.equal(plan.sourcePersonalGoal.status, 'unavailable');
            assert.deepEqual(plan.sourcePersonalGoal.warnings, ['owner-rules-unavailable']);
            assert.equal(plan.sourcePersonalGoal.sentCents, null);
            assert.equal(plan.identifiedCents, null, 'absent owner rules cannot establish a zero or reuse a legacy total');
            assert.equal(plan.remainingCents, null);
            assert.deepEqual(plan.payments, []);
            assert.ok(!plan.warnings.includes('destination-unverified'));
        }
        assert.deepEqual(await read('?sourceGoals=1'), enriched);
        assert.deepEqual(await readFile(ledgerFile), originalLedger);
        assert.deepEqual(await readFile(configFile), Buffer.from(JSON.stringify({ ...legacyConfig, sourcePersonalGoals })));

        const rulesDirectory = join(data, 'finance');
        await mkdir(rulesDirectory, { recursive: true });
        const rulesFile = join(rulesDirectory, 'plaid-td-transfer-rules.json');
        await writeFile(rulesFile, JSON.stringify({ version: 1, institution: 'Fiction institution', rules: [] }));
        assert.deepEqual(await read('?sourceGoals=1&ownerRules=1'), ownerOnly,
            'a malformed policy keeps plan details available and all strict totals unknown');
        assert.deepEqual(await read('?sourceGoals=1'), enriched,
            'the older client is independent of the owner-only rules file');
        assert.deepEqual(await read(), original);
        await rm(rulesFile);

        await writeFile(configFile, JSON.stringify({ ...legacyConfig, sourcePersonalGoals: [null] }));
        assert.deepEqual(await read(), original, 'an invalid opt-in policy must leave the legacy reader usable');
        assert.equal((await fetch(optedIn, { headers })).status, 400);

        // Restoring the synthetic policy fixture must restore the earlier view without a ledger write.
        await writeFile(configFile, originalConfig);
        assert.deepEqual(await read(), original);
        assert.deepEqual(await read('?sourceGoals=1'), unavailable);
        assert.deepEqual(await readFile(ledgerFile), originalLedger);
    } finally {
        if (worker?.exitCode === null && worker.signalCode === null) { worker.kill(); await stopped; }
        const actual = await realpath(data);
        assert.equal(dirname(actual), tempRoot);
        await rm(actual, { recursive:true, force:true });
    }
});
