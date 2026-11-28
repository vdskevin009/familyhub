import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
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
            plan.targetAccountId = 'another-account';
            plan.exactTransferDescriptions = ['SYNTHETIC LEGACY TRANSFER'];
        }
        const configFile = join(data, 'contributions', 'config.json');
        const { sourcePersonalGoals, ...legacyConfig } = config;
        const key = 'synthetic-source-goals-http-key';
        await mkdir(join(data, 'finances'));
        await mkdir(join(data, 'contributions'));
        await writeFile(join(data, 'pairing-key.txt'), key);
        await writeFile(join(data, 'finances', 'ledger.json'), JSON.stringify(state));
        await writeFile(configFile, JSON.stringify(legacyConfig));

        const reservation = createServer();
        reservation.listen(0, '127.0.0.1');
        await once(reservation, 'listening');
        const port = reservation.address().port;
        await new Promise(resolve => reservation.close(resolve));
        const workerPath = fileURLToPath(new URL('../apps/worker/dist/index.js', import.meta.url));
        worker = spawn(process.execPath, [workerPath], {
            windowsHide: true, stdio: 'ignore',
            env: { ...process.env, FAMILYHUB_WORKER_HOST: '127.0.0.1', FAMILYHUB_WORKER_PORT: String(port), FAMILYHUB_WORKER_DATA: data },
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
        const original = await read();
        assert.deepEqual(original.plans.map(plan => plan.kind).sort(), ['resp','rrsp']);
        assert(original.plans.every(plan => !Object.hasOwn(plan, 'sourcePersonalGoal')));
        const unavailable = await read('?sourceGoals=1');
        assert.equal(unavailable.plans.length, 2);
        for (const plan of unavailable.plans) {
            assert.deepEqual(plan.sourcePersonalGoal, {
                basis:'verified-outgoing-transfers', status:'unavailable', sentCents:null, remainingCents:null,
                payments:[], warnings:['source-account-unverified','beneficiary-unverified'],
            });
        }
        await writeFile(configFile, JSON.stringify({ ...legacyConfig, sourcePersonalGoals }));
        assert.deepEqual(await read(), original, 'the whole legacy response is independent of the sent-goal policy');
        const enriched = await read('?sourceGoals=1');
        const goals = Object.fromEntries(enriched.plans.map(plan => [plan.kind,plan.sourcePersonalGoal]));
        for (const [kind, sentCents, id] of [['rrsp',4500,'retirement-one'], ['resp',9000,'sent-one']]) {
            assert.equal(goals[kind].basis, 'verified-outgoing-transfers');
            assert.equal(goals[kind].status, 'partial');
            assert.ok(goals[kind].warnings.includes('coverage-incomplete'));
            assert.equal(goals[kind].sentCents, sentCents);
            assert.deepEqual(goals[kind].payments.map(payment => payment.id), [id]);
        }
    } finally {
        if (worker?.exitCode === null && worker.signalCode === null) { worker.kill(); await stopped; }
        const actual = await realpath(data);
        assert.equal(dirname(actual), tempRoot);
        await rm(actual, { recursive:true, force:true });
    }
});
