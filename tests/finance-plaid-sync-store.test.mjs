import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FinanceLibrary } from "../apps/worker/dist/finance-library.js";
import { parseFinancePreparation } from "../apps/worker/dist/finance-import.js";
import { plaidSyncPreviewToken, readPlaidSyncManifest } from "../apps/worker/dist/finance-plaid-sync-store.js";
import { validateFinanceState } from "../apps/worker/dist/finance-validation.js";
import { categoryFixture } from "./finance-category-fixture.mjs";

// Only the OS-bound key store is simulated. The archive uses the production authenticated
// cipher, content digest, file publication, exact backup and existing library writer queue.
const syntheticKeys = {
    read: async path => JSON.parse(await readFile(path, "utf8")),
    write: async (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600, flag: "wx" }),
};
const cursor = "opaque-synthetic-checkpoint";
async function fixture(t) {
    const dir = await mkdtemp(join(tmpdir(), "familyhub-sync-store-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "ledger.json");
    const initial = { schema: 1, revision: "synthetic-initial", importedAt: "2026-10-01", data: parseFinancePreparation(categoryFixture()),
        decisions: {}, decisionHistory: [], imports: [] };
    const original = Buffer.from(JSON.stringify(initial, null, 2) + "\n");
    await writeFile(path, original, { mode: 0o600 });
    const lib = new FinanceLibrary(dir, syntheticKeys);
    const snapshot = await lib.readPlaidSyncHead();
    assert.equal(snapshot.headHash, null);
    const plan = {
        expectedRevision: snapshot.revision, previousHead: null, transactions: snapshot.state.data.transactions,
        manifest: { schema: "familyhub.plaid-sync-manifest.v1", baseRevision: snapshot.revision, previousHead: null,
            scopeHash: "1".repeat(64), cursor, evidence: { pending: [], retired: [], from: "2026-10-01" }, facts: null },
    };
    return { dir, path, original, lib, plan };
}

test("one ledger switch binds a protected checkpoint to exact transactions; restart recovers the identical head", async t => {
    const { dir, path, original, lib, plan } = await fixture(t);
    const expected = plaidSyncPreviewToken(plan);
    const added = { ...plan.transactions[0], id: "new-test-id", fingerprint: "test-fingerprint" };
    plan.transactions = [...plan.transactions, added];
    assert.notEqual(plaidSyncPreviewToken(plan), expected);
    const first = await lib.commitPlaidSync(plan);
    assert.equal(first.alreadyApplied, false);
    assert.equal(first.headHash, plaidSyncPreviewToken(plan));
    assert.deepEqual(await readFile(join(dir, "before-synthetic-initial.json")), original);
    const saved = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(saved.data.transactions, plan.transactions);
    assert.deepEqual(saved.data.accounts, JSON.parse(original).data.accounts);
    assert.equal(saved.plaidSyncHead, first.headHash);
    assert.ok(!JSON.stringify(await lib.read()).includes(cursor));
    const archive = await readFile(join(dir, "plaid-transaction-sync", first.headHash + ".enc"));
    assert.ok(!archive.includes(Buffer.from(cursor)));
    assert.deepEqual(await readPlaidSyncManifest(dir, first.headHash, syntheticKeys), plan.manifest);
    const restarted = new FinanceLibrary(dir, syntheticKeys);
    assert.deepEqual((await restarted.readPlaidSyncHead()).manifest, plan.manifest);
    await assert.rejects(restarted.import({ plaidCollection: plan, apply: true }), /insertion is unavailable/);
});

test("lost reply and a later decision replay without changing the ledger; stale/inconsistent proposals fail", async t => {
    const { path, lib, plan } = await fixture(t);
    const first = await lib.commitPlaidSync(plan);
    const next = await lib.decide({ expectedRevision: first.revision, id: "a", decision: {
        category: "groceries", nature: "expense", note: "A synthetic note" } });
    assert.equal(next.plaidSyncHead, first.headHash);
    const exact = await readFile(path);
    const replay = await lib.commitPlaidSync(plan);
    assert.deepEqual(replay, { revision: next.revision, headHash: first.headHash, alreadyApplied: true });
    assert.deepEqual(await readFile(path), exact);
    await assert.rejects(lib.commitPlaidSync({ ...plan,
        manifest: { ...plan.manifest, cursor: "other-synthetic-cursor" } }), /changed/i);
    await assert.rejects(lib.commitPlaidSync({ ...plan, expectedRevision: next.revision }));
    assert.deepEqual(await readFile(path), exact);
    const different = JSON.parse(exact);
    different.data.transactions[0].description = "synthetic intervening change";
    await writeFile(path, JSON.stringify(different));
    await assert.rejects(lib.commitPlaidSync(plan), /changed/i);
    assert.deepEqual(await lib.read(), different);
});

test("concurrent divergent commits have only one winner; same cursor with different data has a different token", async t => {
    const { lib, plan } = await fixture(t);
    const other = structuredClone(plan);
    other.transactions[0].description = "Changed synthetic transaction";
    assert.notEqual(plaidSyncPreviewToken(plan), plaidSyncPreviewToken(other));
    const [one, two] = await Promise.allSettled([lib.commitPlaidSync(plan), lib.commitPlaidSync(other)]);
    assert.equal(one.status, "fulfilled");
    assert.equal(two.status, "rejected");
    assert.equal((await lib.read()).plaidSyncHead, plaidSyncPreviewToken(plan));
});

test("previous head, scope, immutable archive and exact backup are required before any write", async t => {
    const { dir, path, lib, plan, original } = await fixture(t);
    const backup = join(dir, "before-synthetic-initial.json");
    await writeFile(backup, "different synthetic backup");
    await assert.rejects(lib.commitPlaidSync(plan), /backup/i);
    assert.deepEqual(await readFile(path), original);
    // Correct only the deliberately damaged synthetic fixture.
    await writeFile(backup, original);
    const first = await lib.commitPlaidSync(plan);
    const exact = await readFile(path);
    const delta = { ...plan, expectedRevision: first.revision, previousHead: first.headHash,
        manifest: { ...plan.manifest, previousHead: first.headHash, baseRevision: first.revision, cursor: "synthetic-next" } };
    await assert.rejects(lib.commitPlaidSync({ ...delta, manifest: { ...delta.manifest, scopeHash: "2".repeat(64) } }), /changed/i);
    const archive = join(dir, "plaid-transaction-sync", first.headHash + ".enc");
    const originalArchive = await readFile(archive);
    const broken = Buffer.from(originalArchive);
    broken[broken.length - 1] ^= 1;
    await writeFile(archive, broken);
    await assert.rejects(lib.readPlaidSyncHead());
    await assert.rejects(lib.commitPlaidSync(plan));
    await assert.rejects(lib.commitPlaidSync(delta));
    assert.deepEqual(await readFile(path), exact);
    await writeFile(archive, originalArchive);
    const second = await lib.commitPlaidSync(delta);
    assert.notEqual(second.headHash, first.headHash);
    assert.deepEqual((await lib.readPlaidSyncHead()).manifest, delta.manifest);
    assert.deepEqual(await readFile(archive), originalArchive);
});

test("unsafe revision, malformed checkpoints and orphaned reviewed rows cannot advance the active ledger", async t => {
    const { lib, dir, path, original, plan } = await fixture(t);
    const state = JSON.parse(original);
    for (const head of ["../ledger", null, {}, "f".repeat(63)]) assert.throws(() => validateFinanceState({ ...state, plaidSyncHead: head }));
    for (const invalid of [{ previousHead: "" }, { baseRevision: "../escape" }, { cursor: "now" }, { unrecognised: true }]) {
        await assert.rejects(lib.commitPlaidSync({ ...plan, manifest: { ...plan.manifest, ...invalid } }));
    }
    await assert.rejects(lib.commitPlaidSync({ ...plan, transactions: [...plan.transactions, plan.transactions[0]] }));
    assert.deepEqual(await readFile(path), original);
    assert.deepEqual(await readdir(dir), ["ledger.json"]);
    state.decisionHistory = [{ id: "a", previous: null, decision: null, at: state.importedAt }];
    await writeFile(path, JSON.stringify(state));
    await assert.rejects(lib.commitPlaidSync({ ...plan, transactions: plan.transactions.filter(row => row.id !== "a") }), /changed/i);
    assert.deepEqual(await lib.read(), state);
});

test("Windows DPAPI protects the actual synthetic archive key across worker instances", { skip: process.platform !== "win32" }, async t => {
    const { dir, plan } = await fixture(t);
    const original = new FinanceLibrary(dir);
    const result = await original.commitPlaidSync(plan);
    const wrapper = JSON.parse(await readFile(join(dir, "plaid-transaction-sync", "key.dpapi"), "utf8"));
    assert.deepEqual(Object.keys(wrapper), ["encrypted"]);
    assert.ok(typeof wrapper.encrypted === "string" && wrapper.encrypted.length > 44);
    assert.equal((await new FinanceLibrary(dir).readPlaidSyncHead()).manifest.cursor, plan.manifest.cursor);
    assert.equal((await new FinanceLibrary(dir).commitPlaidSync(plan)).headHash, result.headHash);
});
