import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { FinanceLibrary } from "../apps/worker/src/finance-library.ts";
import { handoffFinanceTransactions, runFinanceTransactionOwner } from "../apps/worker/src/finance-transaction-owner.ts";
import { transactionPageCycle } from "../apps/worker/src/finance-transaction-pages.ts";
import { pluginAccountKey, pluginTransactionKey, prepareFinancesPluginImport } from "../apps/worker/src/finances-plugin-import.ts";
import { financeFixture } from "./finance-fixture.mjs";

const from = "2026-01-01", through = "2026-10-31";
const query = { query_type: "transactions", date: { op: "between", val: [from, through] }, include_transfers: true, limit: 400 };
const scope = [
    { item_id: "fictional-provider", account_id: "test-first" },
    { item_id: "fictional-provider", account_id: "test-second" },
];
const privateLabel = "SANDBOX-PRIVATE-DESCRIPTION";
const key = "fictional-pairing-key-only-for-test";
const ready = { availability: "ready", state: "full_history", is_complete_for_query: true, warning_codes: [] };
const coverage = { dataset: "transactions", ...ready };
const rows = Array.from({ length: 1609 }, (_, index) => {
    const amount = (index + 1000) * (index % 2 ? -1 : 1) / 100;
    return { ...scope[index % scope.length], transaction_id: "fiction-" + index, date: through, iso_currency_code: "CAD",
        amount, normalized_amount: -amount, name: privateLabel, pending: index === 1598 || index === 1599 };
});
const linked = stamp => ({ collectedAt: stamp, rawLinkedAccounts: { isError: false, structuredContent: {
    institutions: [{ status: "linked", account_coverage: { ...ready, dataset: "accounts" }, accounts: scope }],
    coverage: [coverage],
} } });
const nativePage = items => ({ items, result_count: items.length, has_more: false, next_cursor: null, coverage });
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function seed(library, known) {
    const first = await library.import({ bundle: financeFixture(), apply: true, expectedRevision: "empty" });
    const stamp = "2026-11-01T01:00:00.000Z";
    const { bundle } = prepareFinancesPluginImport([{ requestCursor: null, result: nativePage(known) }], {
        expectedRevision: first.state.revision, from, through, retrievedAt: stamp,
        accounts: { [pluginAccountKey(scope[0].item_id, scope[0].account_id)]: "bank",
            [pluginAccountKey(scope[1].item_id, scope[1].account_id)]: "card" },
        resolutions: Object.fromEntries(known.map(r => [pluginTransactionKey(r), { kind: "new" }])),
    }, first.state);
    const seeded = await library.import({ bundle, apply: true, expectedRevision: first.state.revision });
    await library.change({ kind: "decision", expectedRevision: seeded.state.revision,
        requestId: "40000000-0000-4000-8000-000000000001", id: "groceries",
        decision: { nature: "expense", category: "groceries", note: "Synthetic decision to preserve" } });
    return library.read();
}

function csvBytes(pageRows) {
    const columns = Object.keys(pageRows[0]);
    const records = pageRows.map(row => columns.map(k => row[k]).join(","));
    return Buffer.from([columns.join(","), ...records].join("\r\n") + "\r\n");
}

function injectedCapture(stamp, complete, cycleDir) {
    const retained = [], exports = [], traces = [], materialized = [];
    let outstanding = 0;
    const oneAtATime = async fn => {
        assert.equal(outstanding++, 0);
        try { await new Promise(resolve => setImmediate(resolve)); return await fn(); }
        finally { outstanding--; }
    };
    const deps = {
        now: () => Date.parse(stamp), trace: event => traces.push(event),
        query: request => oneAtATime(() => {
            const page = request.page, file = page < 5 && !complete;
            assert.equal(request.attempt, 1);
            assert.equal(request.cursor, page === 1 ? null : "next-" + page);
            const items = rows.slice((page - 1) * 400, page * 400);
            const result = { coverage, result_count: items.length, has_more: page < 5, next_cursor: page < 5 ? "next-" + (page + 1) : null };
            if (file) return { ...result, file_id: "file-test-" + page, file_name: "page-" + page + ".csv",
                items: [{ ...rows[0], transaction_id: "preview-item-must-never-be-posted" }] };
            return complete ? { ...result, items } : result;
        }),
        retain: page => oneAtATime(async () => {
            await writeFile(join(cycleDir, "reply-" + page.request.page + ".json"), JSON.stringify(page), { flag: "wx" });
            retained.push(page);
        }),
        materialize: (reference, request) => oneAtATime(() => {
            assert.equal(reference.fileId, "file-test-" + request.page);
            materialized.push(request.page);
            return { ...reference, bytes: csvBytes(rows.slice((request.page - 1) * 400, request.page * 400)) };
        }),
        retainVerifiedExport: (receipt, request) => oneAtATime(async () => {
            await writeFile(join(cycleDir, "source-" + request.page + ".csv"), receipt.bytes, { flag: "wx" });
            exports.push(receipt);
        }),
    };
    return { deps, retained, exports, traces, materialized, outstanding: () => outstanding, cycleDir };
}

function checkedTransport(library, capture, { loseReply = false } = {}) {
    const calls = [];
    let inFlight = 0;
    return { calls, transport: {
        health: async () => ({ capabilities: ["finance-transaction-refresh-v1"] }),
        read: () => library.read(),
        post: async body => {
            assert.equal(capture.outstanding(), 0, "the capture transport was still running");
            assert.equal(inFlight++, 0, "two register requests overlapped");
            calls.push(body.apply);
            try {
                assert.deepEqual(JSON.parse(await readFile(join(capture.cycleDir, "transaction-collection.json"), "utf8")), body.collection);
                const result = await library.import(body);
                if (body.apply && loseReply) throw Error("Synthetic connection ended after commit");
                return result;
            } finally { inFlight--; }
        },
    } };
}

test("one owner hands off four native CSVs, records the terminal gap, then recovers through the normal next cycle", async () => {
    const root = await mkdtemp(join(tmpdir(), "familyhub-owner-"));
    try {
        const directory = join(root, "finances"), library = new FinanceLibrary(directory);
        const before = await seed(library, rows.slice(0, 1586));
        const backup = join(root, "fixture-backup");
        await cp(directory, backup, { recursive: true, errorOnExist: true, force: false });
        async function fileDigests(dir) {
            const entries = await readdir(dir, { recursive: true, withFileTypes: true });
            const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
            return Promise.all(files.sort().map(async file => [file.slice(dir.length), sha256(await readFile(file))]));
        }
        const originalDigests = await fileDigests(directory);
        assert.deepEqual(await fileDigests(backup), originalDigests);
        for (const [attempt, stamp] of ["2026-11-02T01:00:00.000Z", "2026-11-02T02:00:00.000Z", "2026-11-02T02:00:00.000Z"].entries()) {
            const cycleDir = join(root, "test-cycle-" + attempt);
            await mkdir(cycleDir);
            const capture = injectedCapture(stamp, attempt > 0, cycleDir);
            const { transport, calls } = checkedTransport(new FinanceLibrary(directory), capture, { loseReply: attempt === 1 });
            const result = await runFinanceTransactionOwner({ query, linked: linked(stamp), capture: capture.deps, transport,
                retainHandoff: collection => writeFile(join(cycleDir, "transaction-collection.json"), JSON.stringify(collection), { flag: "wx" }),
                options: { maxPages: 5, maxRows: 2000, timeoutMs: 30000 } });
            assert.equal(capture.retained.length, 5);
            assert.equal(capture.outstanding(), 0);
            assert.deepEqual(capture.materialized, attempt ? [] : [1, 2, 3, 4]);
            assert.equal(capture.exports.length, attempt ? 0 : 4);
            assert.equal(result.stage, "verified");
            assert.equal(result.status, attempt ? "complete" : "partial");
            assert.equal(result.expected, 1609);
            assert.equal(result.received, attempt ? 1609 : 1600);
            assert.equal(result.pending, 2);
            assert.equal(result.excluded, 0);
            assert.equal(result.alreadyRecorded, [1586, 1598, 1607][attempt]);
            assert.equal(result.added, [12, 9, 0][attempt]);
            assert.equal(calls.filter(apply => apply).length, attempt === 2 ? 0 : 1);
            assert.ok(!calls.includes(true) || calls.indexOf(false) < calls.indexOf(true));
            assert.equal(result.recoveredUncertainApply, attempt === 1);
            for (const marker of [privateLabel, "fictional-provider", "file-test-"]) {
                assert.ok(!JSON.stringify(capture.traces).includes(marker));
                assert.ok(!JSON.stringify(result).includes(marker));
            }
            const saved = await library.read();
            assert.equal(saved.transactionGaps.length, attempt ? 0 : 1);
            if (!attempt) assert.ok(saved.transactionGaps[0].reasons.includes("missing-rows"));
        }
        const saved = await library.read(), byId = new Map(saved.data.transactions.map(t => [t.id, t]));
        assert.equal(byId.size, before.data.transactions.length + 21);
        assert.equal(saved.data.transactions.length, byId.size);
        for (const [i, source] of rows.entries()) {
            const transaction = byId.get("finances:" + pluginTransactionKey(source));
            if (source.pending) { assert.equal(transaction, undefined); continue; }
            assert.deepEqual([transaction.accountId, transaction.outflowCents, transaction.currency], [
                i % 2 ? "card" : "bank", Math.round(source.amount * 100), "CAD",
            ]);
        }
        const decoy = { ...rows[0], transaction_id: "preview-item-must-never-be-posted" };
        assert.ok(!byId.has("finances:" + pluginTransactionKey(decoy)));
        assert.deepEqual(saved.decisions, before.decisions);
        assert.deepEqual(saved.decisionHistory, before.decisionHistory);
        const { transactions: previous, ...protectedBefore } = before.data;
        const { transactions: current, ...protectedAfter } = saved.data;
        assert.deepEqual(protectedAfter, protectedBefore);
        assert.deepEqual(current.slice(0, previous.length), previous);
        assert.equal(saved.imports.length, before.imports.length + 2);
        // Rehearse rollback into a fresh fixture directory, with no other writer.
        const restored = join(root, "fixture-restored");
        await cp(backup, restored, { recursive: true, errorOnExist: true, force: false });
        assert.deepEqual(await fileDigests(restored), originalDigests);
        assert.deepEqual(await new FinanceLibrary(restored).read(), before);
    } finally { await rm(root, { recursive: true, force: true }); }
});

function childEnvironment(directory, port) {
    // Pass only operating-system essentials and the synthetic worker configuration.
    const allowed = ["SystemRoot", "windir", "PATH", "TEMP", "TMP", "ComSpec", "SystemDrive"];
    return {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => allowed.some(v => v.toUpperCase() === k.toUpperCase()))),
        FAMILYHUB_WORKER_DATA: directory, FAMILYHUB_WORKER_HOST: "127.0.0.1", FAMILYHUB_WORKER_PORT: String(port),
    };
}

function startNode(args, env) {
    const child = spawn(process.execPath, args, { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const done = once(child, "close").then(([code]) => ({ code, stdout, stderr }));
    return { child, done, started: () => stdout.includes("Listening:") };
}

test("an original query missing from the handoff stops the owner before preview or apply", async () => {
    const root = await mkdtemp(join(tmpdir(), "familyhub-owner-original-query-"));
    try {
        const library = new FinanceLibrary(join(root, "finances"));
        const before = await seed(library, rows.slice(0, 2));
        const retrievedAt = "2026-11-03T01:00:00.000Z", source = linked(retrievedAt);
        const cycleId = transactionPageCycle(source);
        const collection = { from, through, retrievedAt, cycleId, linkedAccounts: scope,
            linked: { ...source, cycleId }, pages: [{ query, cycleId, collectedAt: retrievedAt,
                requestCursor: null, result: nativePage([rows[2]]) }] };
        const posts = [];
        const transport = { health: async () => ({ capabilities: ["finance-transaction-refresh-v1"] }),
            read: () => library.read(), post: async body => { posts.push(body.apply); return library.import(body); } };
        await assert.rejects(handoffFinanceTransactions(collection, transport, before.revision), /evidence is invalid/);
        assert.deepEqual(posts, []);
        assert.deepEqual(await library.read(), before);
    } finally { await rm(root, { recursive: true, force: true }); }
});

test("the owner rejects a preview falsely upgrading a native partial result to complete before applying", async () => {
    const root = await mkdtemp(join(tmpdir(), "familyhub-owner-preview-"));
    try {
        const library = new FinanceLibrary(join(root, "finances"));
        const before = await seed(library, rows.slice(0, 2));
        const retrievedAt = "2026-11-03T01:00:00.000Z", source = linked(retrievedAt);
        const cycleId = transactionPageCycle(source);
        const collection = { from, through, retrievedAt, query, cycleId, linkedAccounts: scope,
            linked: { ...source, cycleId }, pages: [
                { query, cycleId, collectedAt: retrievedAt, requestCursor: null,
                    result: { ...nativePage([rows[2]]), has_more: true, next_cursor: "last" } },
                { query: { ...query, cursor: "last" }, cycleId, collectedAt: retrievedAt, requestCursor: "last",
                    result: { coverage, result_count: 1, has_more: false } },
            ],
        };
        const calls = [];
        const transport = { health: async () => ({ capabilities: ["finance-transaction-refresh-v1"] }),
            read: () => library.read(),
            post: async body => {
                calls.push(body.apply);
                if (body.apply) throw Error("Unexpected mutation attempt");
                const preview = await library.import(body);
                const run = preview.transactionRun;
                assert.deepEqual([run.expected, run.received, run.status, run.reasons], [2, 1, "partial", ["missing-rows"]]);
                return { ...preview, transactionRun: { ...run, expected: run.received, status: "complete", reasons: [] } };
            },
        };
        await assert.rejects(handoffFinanceTransactions(collection, transport, before.revision), /preview/i);
        assert.deepEqual(calls, [false]);
        assert.deepEqual(await library.read(), before);
    } finally { await rm(root, { recursive: true, force: true }); }
});

test("process CLI previews, commits and replays over the paired local worker route without emitting source or credentials", async () => {
    const root = await mkdtemp(join(tmpdir(), "familyhub-owner-cli-"));
    let worker;
    try {
        const data = join(root, "worker-data"), cycle = join(root, "synthetic-cycle");
        await mkdir(data);
        await mkdir(cycle);
        await writeFile(join(data, "pairing-key.txt"), key);
        const library = new FinanceLibrary(join(data, "finances"));
        const before = await seed(library, rows.slice(0, 2));
        const retrievedAt = "2026-11-03T01:00:00.000Z", nativeLinked = linked(retrievedAt);
        const cycleId = transactionPageCycle(nativeLinked);
        const collection = { from, through, retrievedAt, query, cycleId, linkedAccounts: scope,
            linked: { ...nativeLinked, cycleId },
            pages: [{ query, cycleId, collectedAt: retrievedAt, requestCursor: null, result: nativePage(rows.slice(0, 3)) }],
        };
        const sourceFile = join(cycle, "transaction-collection.json"), manifestFile = join(cycle, "selected-attempt.json");
        const original = JSON.stringify(collection), selection = bytes => JSON.stringify({ attempt: 1, pages: 1, sha256: sha256(bytes) });
        await writeFile(sourceFile, original);

        const reservation = createServer();
        reservation.listen(0, "127.0.0.1");
        await once(reservation, "listening");
        const port = reservation.address().port;
        await new Promise(resolve => reservation.close(resolve));
        const endpoint = "http://127.0.0.1:" + port, env = childEnvironment(data, port);
        const runtime = join(root, "runtime.json");
        await writeFile(runtime, JSON.stringify({ DataDirectory: data, Port: port,
            WorkerEntry: resolve("apps/worker/dist/index.js"), NodePath: process.execPath }));
        const headers = { "x-familyhub-key": key };
        const requests = join(root, "request-count.txt");
        await writeFile(requests, "");
        // Count POSTs in the synthetic worker, including previews, without retaining their bodies or headers.
        const probe = 'import {Server} from "node:http";import {appendFileSync} from "node:fs";' +
            'const emit=Server.prototype.emit;Server.prototype.emit=function(event,...args){' +
            'if(event==="request"&&args[0].method==="POST"&&args[0].url==="/finances/import")' +
            'appendFileSync(' + JSON.stringify(requests) + ',"1");return emit.call(this,event,...args);};';
        worker = startNode(["--import", "data:text/javascript," + encodeURIComponent(probe), "apps/worker/dist/index.js"], env);
        let lastStatus;
        const expectSeeded = async () => {
            const response = await fetch(endpoint + "/finances", { headers });
            lastStatus = response.status;
            return response.ok && (await response.json()).revision === before.revision;
        };
        let ready = false;
        for (let attempt = 0; attempt < 100 && !ready; attempt++) {
            if (worker.child.exitCode !== null) break;
            ready = await expectSeeded().catch(e => { lastStatus = e.cause?.code ?? e.name; return false; });
            if (lastStatus === "EACCES") break;
            if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.ok(ready, "Synthetic worker readiness: listening=" + worker.started() + ", response=" + lastStatus);
        const cliArgs = ["scripts/Complete-FinanceTransactionRefresh.mjs", "--cycle", cycle, "--runtime", runtime];
        const reviewFlags = preview => ["--expected-revision", preview.revision, "--review", preview.review];
        const cli = async preview => {
            const { code, stdout, stderr } = await startNode([...cliArgs, ...(preview ? reviewFlags(preview) : [])], env).done;
            for (const marker of [key, privateLabel, scope[0].item_id, scope[0].account_id, rows[2].transaction_id, root]) {
                assert.ok(!stdout.includes(marker) && !stderr.includes(marker), "CLI emitted private input");
            }
            assert.equal(code, 0, "isolated CLI failed: " + stderr);
            const report = JSON.parse(stdout);
            assert.deepEqual(Object.keys(report).sort(), [
                "status", "expected", "received", "added", "alreadyRecorded", "pending", "excluded",
                "reasons", "revision", "recoveredUncertainApply", "stage",
                ...(report.stage === "preview" ? ["review"] : []),
            ].sort());
            if (report.stage === "preview") assert.match(report.review, /^[a-f0-9]{64}$/);
            return report;
        };
        const rejectedBeforePost = async extra => {
            const previousRequests = await readFile(requests, "utf8");
            const result = await startNode([...cliArgs, ...extra], env).done;
            assert.notEqual(result.code, 0);
            assert.ok(!result.stderr.includes(key) && !result.stdout.includes(key));
            assert.equal(await readFile(requests, "utf8"), previousRequests);
            assert.equal((await library.read()).revision, before.revision);
        };

        await rejectedBeforePost(["--endpoint", endpoint]);
        await rejectedBeforePost([]); // No attempt has been selected.
        // A complete-only owner can end this cycle after preview despite a verified new row.
        const shortAt = "2026-11-02T01:00:00.000Z", shortSource = linked(shortAt);
        const shortCycle = transactionPageCycle(shortSource);
        const short = JSON.stringify({...collection, retrievedAt:shortAt, cycleId:shortCycle,
            linked:{...shortSource,cycleId:shortCycle}, pages:[{query,cycleId:shortCycle,collectedAt:shortAt,
                requestCursor:null,result:{...nativePage(rows.slice(0,3)),result_count:4}}]});
        await writeFile(sourceFile,short);
        await writeFile(manifestFile,selection(short));
        const held = await cli();
        assert.deepEqual([held.stage,held.status,held.added,held.expected,held.received],
            ["preview","partial",1,4,3]);
        assert.deepEqual(await library.read(),before);
        assert.equal(await readFile(requests,"utf8"),"1","A held partial made just its preview POST");
        await writeFile(sourceFile,original);
        await writeFile(manifestFile, selection(original));
        const preview = await cli();
        assert.equal(preview.stage, "preview");
        assert.equal(preview.status, "complete");
        assert.equal(preview.added, 1);
        assert.equal(preview.alreadyRecorded, 2);
        assert.equal(preview.revision, before.revision);
        assert.deepEqual(await library.read(), before);
        assert.ok((await readFile(requests, "utf8")).length > 0, "the probe must see the real preview");
        const altered = original.replace(privateLabel, "altered-" + privateLabel);
        await writeFile(sourceFile, altered);
        await rejectedBeforePost(reviewFlags(preview)); // File changed, original selection retained.
        await writeFile(manifestFile, selection(altered));
        await rejectedBeforePost(reviewFlags(preview)); // File and matching selection changed after review.
        await writeFile(sourceFile, original);
        await writeFile(manifestFile, selection(original));
        const applied = await cli(preview);
        assert.equal(applied.stage, "verified");
        assert.equal(applied.added, 1);
        const stored = await library.read();
        assert.equal(applied.revision, stored.revision);
        assert.equal(stored.data.transactions.length, before.data.transactions.length + 1);
        const api = await (await fetch(endpoint + "/finances", { headers })).json();
        assert.deepEqual(api, stored);
        assert.deepEqual(stored.data.accounts, before.data.accounts);
        assert.deepEqual(stored.data.holdings, before.data.holdings);
        assert.deepEqual(stored.decisions, before.decisions);
        const oncePosted = stored.data.transactions.filter(t => t.id === "finances:" + pluginTransactionKey(rows[2]));
        assert.deepEqual(oncePosted.map(t => [t.accountId, t.outflowCents, t.currency]), [["bank", 1002, "CAD"]]);
        const repeated = await cli(await cli());
        assert.equal(repeated.stage, "verified");
        assert.equal(repeated.added, 0);
        assert.equal(repeated.alreadyRecorded, 3);
        assert.equal(repeated.revision, stored.revision);
        assert.deepEqual(await library.read(), stored);
        assert.deepEqual(await readFile(join(data, "pairing-key.txt"), "utf8"), key);
    } finally {
        if (worker) {
            worker.child.kill();
            const output = await worker.done;
            assert.ok(!output.stdout.includes(key) && !output.stderr.includes(key));
        }
        await rm(root, { recursive: true, force: true });
    }
});
