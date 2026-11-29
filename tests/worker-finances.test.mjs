import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { financeFixture } from "./finance-fixture.mjs";

test("private finance HTTP authorization, preview/apply, conflict and restart preserve source and unrelated state", async () => {
    const dir = await mkdtemp(join(tmpdir(), "familyhub-finance-api-"));
    const reservation = createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
    const key = "synthetic-finance-key",
        protectedBytes = '{"manual":"synthetic retained authority"}';
    await writeFile(join(dir, "pairing-key.txt"), key);
    await writeFile(join(dir, "protected-manual.json"), protectedBytes);
    let child,
        logs = "";
    const headers = {
        "x-familyhub-key": key,
        Origin: "https://vdskevin009.github.io",
        "Content-Type": "application/json",
    };
    const call = (path, init = {}) =>
        fetch(`http://127.0.0.1:${port}${path}`, init);
    const post = (path, body, extra = {}) =>
        call(path, {
            method: "POST",
            headers: { ...headers, ...extra },
            body: JSON.stringify(body),
        });
    const start = async () => {
        child = spawn(process.execPath, ["apps/worker/dist/index.js"], {
            env: {
                ...process.env,
                FAMILYHUB_WORKER_PORT: String(port),
                FAMILYHUB_WORKER_DATA: dir,
                FAMILYHUB_WORKER_HOST: "127.0.0.1",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        child.stdout.on("data", (x) => (logs += x));
        child.stderr.on("data", (x) => (logs += x));
        for (let i = 0; i < 100; i++) {
            try {
                if ((await call("/health", { headers })).ok) return;
            } catch {}
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw Error("Synthetic worker failed to start: " + logs);
    };
    const stop = async () => {
        if (child) {
            const done = once(child, "exit");
            child.kill();
            await done;
            child = null;
        }
    };
    try {
        await start();
        for (const path of [
            "/finances",
            "/finances/import",
            "/finances/decision",
            "/finances/changes",
        ]) {
            assert.equal(
                (
                    await call(path, {
                        method: path === "/finances" ? "GET" : "POST",
                        body: path === "/finances" ? undefined : "{}",
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await call(path, {
                        headers: {
                            ...headers,
                            Origin: "https://untrusted.invalid",
                        },
                    })
                ).status,
                403,
            );
        }
        let response = await call("/finances", { headers });
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal((await response.json()).data, null);
        assert.ok(
            !(await readdir(dir)).includes("finances"),
            "Read must not initialize finance storage",
        );
        const bundle = financeFixture();
        assert.equal((await post("/finances/import", { bundle })).status, 200);
        assert.ok(
            !(await readdir(dir)).includes("finances"),
            "Preview must not write",
        );
        assert.equal(
            (
                await post("/finances/import", {
                    bundle,
                    apply: true,
                    expectedRevision: "stale",
                })
            ).status,
            409,
        );
        const first = await (
            await post("/finances/import", {
                bundle,
                apply: true,
                expectedRevision: "empty",
            })
        ).json();
        assert.equal(first.state.data.transactions.length, 13);
        let changed = await (
            await post("/finances/decision", {
                id: "childcare",
                expectedRevision: first.state.revision,
                decision: {
                    nature: "expense",
                    category: "childcare",
                    note: "Confirmed from a synthetic receipt",
                },
            })
        ).json();
        assert.equal(changed.decisions.childcare.category, "childcare");
        assert.equal((await post("/finances/decision", { id: "transfer", expectedRevision: changed.revision, decision: { nature: "expense", category: "savings-investments", note: "Invalid consumption" } })).status, 400);
        changed = await (await post("/finances/decision", { id: "transfer", expectedRevision: changed.revision, decision: { nature: "investment", category: "savings-investments", note: "Synthetic savings" } })).json();
        assert.equal(changed.decisions.transfer.category, "savings-investments");
        assert.equal(changed.decisions.childcare.category, "childcare");
        assert.equal(
            (
                await post("/finances/decision", {
                    id: "childcare",
                    expectedRevision: first.state.revision,
                    decision: {
                        nature: "expense",
                        category: "other",
                        note: "stale",
                    },
                })
            ).status,
            409,
        );
        const sourceFacts = JSON.stringify(changed.data);
        const requestId = crypto.randomUUID();
        const fastInput = { requestId, expectedRevision: changed.revision, kind: "decision", id: "restaurant", decision: { nature: "expense", category: "restaurants", note: "Synthetic delta" } };
        const fast = await (await post("/finances/changes", fastInput)).json();
        assert.equal(fast.operation.id, requestId); assert.equal(fast.operation.count, 1); assert.equal(fast.data, undefined);
        assert.equal((await (await post("/finances/changes", fastInput)).json()).replayed, true);
        assert.equal((await post("/finances/changes", { ...fastInput, requestId: crypto.randomUUID() })).status, 409);
        changed = await (await call("/finances", { headers })).json();
        changed = await (await post("/finances/decision", { id: "restaurant", expectedRevision: changed.revision, decision: { nature: "expense", category: "pets", note: "Explicit synthetic receipt review" } })).json();
        assert.equal(changed.decisions.restaurant.category, "pets");
        assert.equal(changed.decisions.childcare.category, "childcare");
        assert.equal(changed.decisions.transfer.category, "savings-investments");
        assert.equal(JSON.stringify(changed.data), sourceFacts);
        await stop();
        await start();
        const saved = await (await call("/finances", { headers })).json();
        assert.deepEqual(saved, changed);
        assert.equal(
            (
                await (
                    await post("/finances/import", {
                        bundle,
                        apply: true,
                        expectedRevision: saved.revision,
                    })
                ).json()
            ).alreadyImported,
            true,
        );
        assert.equal(
            await readFile(join(dir, "protected-manual.json"), "utf8"),
            protectedBytes,
        );
        assert.equal(await readFile(join(dir, "pairing-key.txt"), "utf8"), key);
        // The same paired import route records a source gap even when there are no usable rows.
        const from = "2026-01-01", through = "2026-10-31";
        const query = {query_type:"transactions", date:{op:"between",val:[from, through]}, include_transfers:true};
        const accounts = [{item_id:"fiction-institution", account_id:"fiction-account"}];
        const coverage = {dataset:"transactions",availability:"ready",state:"full_history",is_complete_for_query:true,warning_codes:[]};
        const collection = (at, body) => {
            const rawLinkedAccounts = {isError:false,structuredContent:{
                coverage:[coverage],
                institutions:[{accounts,status:"linked",account_coverage:{...coverage,dataset:"accounts"}}],
            }};
            const cycleId = createHash("sha256").update(JSON.stringify([at,rawLinkedAccounts])).digest("hex");
            return {
                from, through, query, retrievedAt:at, cycleId, linkedAccounts:accounts,
                linked:{cycleId, collectedAt:at,rawLinkedAccounts},
                pages:[{cycleId, collectedAt:at, query, requestCursor:null, result:{coverage, has_more:false, ...body}}],
            };
        };
        const incomplete = collection("2026-11-01T09:00:00Z",{result_count:2});
        const preview = await (await post("/finances/import",{collection:incomplete,apply:false})).json();
        assert.equal(preview.transactionRun.status,"partial");
        assert.equal(preview.transactionRun.expected,2);
        assert.equal(preview.transactionRun.received,0);
        assert.deepEqual((await (await call("/finances",{headers})).json()), saved);
        const requests = await Promise.all([1,2].map(() => post("/finances/import",{
            collection:incomplete, apply:true, expectedRevision:saved.revision,
        })));
        assert.deepEqual(requests.map(r => r.status).sort(),[200,409]);
        const partial = await (await call("/finances",{headers})).json();
        assert.deepEqual(partial.data,saved.data);
        assert.equal(partial.importedAt,saved.importedAt);
        assert.equal(partial.transactionGaps.length,1);
        await stop();
        await start();
        const replay = await (await post("/finances/import",{
            collection:incomplete,apply:true,expectedRevision:partial.revision,
        })).json();
        assert.equal(replay.alreadyImported,true);
        assert.equal(replay.state.revision,partial.revision);
        // A fully evidenced empty native selection may complete a later run. It never erases history.
        const complete = collection("2026-11-01T10:00:00Z",{result_count:0,items:[]});
        const recovered = await (await post("/finances/import",{
            collection:complete,apply:true,expectedRevision:partial.revision,
        })).json();
        assert.equal(recovered.transactionRun.status,"complete");
        assert.deepEqual(recovered.state.transactionGaps,[]);
        assert.deepEqual(recovered.state.data,saved.data);
        assert.deepEqual(recovered.state.decisions,saved.decisions);
        assert.deepEqual(recovered.state.imports,saved.imports);
        const evidence = recovered.state.transactionRefreshes.at(-1).evidenceHash;
        const bytes = await readFile(join(dir,"finances","transaction-evidence",evidence + ".json"));
        assert.equal(createHash("sha256").update(bytes).digest("hex"),evidence);
        assert.deepEqual(JSON.parse(bytes),complete);
        const outdated = await (await post("/finances/import",{
            collection:incomplete,apply:true,expectedRevision:recovered.state.revision,
        })).json();
        assert.deepEqual(outdated.state.transactionGaps,[]);
        assert.equal(outdated.state.revision,recovered.state.revision);
        assert.ok(!logs.includes("fiction-account"));
        assert.ok(!logs.includes(key));
        assert.ok(!logs.includes("TWIG + OWL"));
    } finally {
        await stop();
        await rm(dir, { recursive: true, force: true });
    }
});
