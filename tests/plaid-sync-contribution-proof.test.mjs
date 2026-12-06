import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { preparePlaidOwnerGoalsFixture, sha } from "./plaid-owner-goals-fixture.mjs";
import { readOwnerTransferRules } from "../apps/worker/src/contribution-owner-rules.ts";
import { plaidContributionGoals } from "../apps/worker/src/contribution-plaid-goals.ts";
import { preparePlaidSyncContributionProof, readPlaidContributionRows, readPlaidSyncBaseline, readWeeklyPlaidWindows } from "../apps/worker/src/contribution-plaid-proof.ts";

const now = new Date("2026-11-29T18:00:00Z");
const item = "fiction-item", source = "fiction-source";
const idFor = original => "plaid:" + sha(JSON.stringify(["plaid", "transactions", item, original]));
const emptyDelta = () => ({ itemId: item, accountIds: new Map([[source, "bank"]]), upserts: [], removedIds: [] });

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "familyhub-fiction-proof-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const f = await preparePlaidOwnerGoalsFixture(directory);
    assert.equal(await readPlaidSyncBaseline(directory, f.state, now), null);
    let total = 0;
    const pages = f.proof.pages.map((_, index) => {
        const returned = f.proof.rows.filter(row => row.page === index + 1).length;
        const page = { offset: total, returned, pending: 0 };
        total += returned;
        return page;
    });
    f.proof.pagination = { total, pages };
    await f.seal();
    return { ...f, rules: await readOwnerTransferRules(directory) };
}

function post(state) {
    const update = { transactionId: "SYNTHETIC-New", sourceAccountId: source, date: "2026-11-27",
        currency: "CAD", description: "FIXTURE SAVINGS", outflowCents: 1245, page: 1, record: 1,
        sha256: sha("synthetic retrieved page") };
    const id = idFor(update.transactionId);
    const row = { id, fingerprint: id.slice(6), occurrence: 1, status: "posted", hints: [], accountId: "bank",
        date: update.date, currency: update.currency, outflowCents: update.outflowCents, description: update.description,
        sources: [{ name: "Plaid Transactions", sha256: update.sha256, page: update.page, record: update.record }] };
    state.data.transactions.push(row);
    return update;
}

test("a verified source update preserves historical contributions, counts a new debit, and leaves date coverage at the baseline", async t => {
    const f = await fixture(t), candidate = structuredClone(f.state);
    const baseline = await readPlaidSyncBaseline(f.directory, f.state, now);
    assert.deepEqual([...baseline.accountIds], ["bank"]);
    assert.deepEqual(baseline.pageHashes, f.proof.pages);
    const update = post(candidate), delta = emptyDelta();
    delta.upserts.push(update);
    const facts = await preparePlaidSyncContributionProof(f.directory, f.state, candidate, delta, now);
    candidate.plaidSyncHead = sha("private fixture manifest reference");
    // The test substitutes only the private encrypted-store boundary.
    const read = async (directory, head) => {
        assert.equal(directory, join(f.directory, "finances"));
        assert.equal(head, candidate.plaidSyncHead);
        return { facts };
    };
    const capture = await readPlaidContributionRows(f.directory, candidate, f.rules, now, read);
    assert.equal(capture.coverage.through, f.proof.through);
    assert.equal(capture.facts.length, f.canonical.length + 1);
    const goals = plaidContributionGoals(candidate, f.config, "2026-11-29", f.rules, capture);
    assert.equal(goals.tfsaTransfers.sourcePersonalGoal.sentCents, 7080 + 1245);
    assert.equal(goals.tfsaTransfers.sourcePersonalGoal.status, "partial");
    assert.deepEqual(await preparePlaidSyncContributionProof(f.directory, candidate, candidate, delta, now, read), facts);
    assert.equal(await readPlaidSyncBaseline(f.directory, candidate, now), null);
    await assert.rejects(readPlaidContributionRows(f.directory, candidate, f.rules, now, async () => ({ facts: null })));
    candidate.data.transactions.at(-1).outflowCents++;
    await assert.rejects(readPlaidContributionRows(f.directory, candidate, f.rules, now, read));
});

test("provider correction and removal need positive proof and cannot change an unrelated historical row", async t => {
    const f = await fixture(t), candidate = structuredClone(f.state);
    const retirement = candidate.data.transactions.find(row => row.id === idFor("retirement-1"));
    candidate.data.transactions = candidate.data.transactions.filter(row => row.id !== idFor("education"));
    retirement.outflowCents += 3;
    retirement.sources = [{ name: "Plaid Transactions", sha256: sha("fictional corrected row"), page: 2, record: 3 }];
    const delta = emptyDelta();
    const prepare = () => preparePlaidSyncContributionProof(f.directory, f.state, candidate, delta, now);
    await assert.rejects(prepare);
    delta.removedIds.push("education");
    await assert.rejects(prepare);
    const update = { transactionId: "retirement-1", sourceAccountId: source, date: retirement.date, currency: "CAD",
        outflowCents: retirement.outflowCents, description: retirement.description,
        sha256: retirement.sources[0].sha256, page: 2, record: 3 };
    delta.upserts.push(update);
    assert.equal((await prepare()).rowCount, f.canonical.length - 1);
    update.transactionId = "Retirement-1";
    await assert.rejects(prepare);
    update.transactionId = "retirement-1";
    update.sourceAccountId = "another-invented-account";
    await assert.rejects(prepare);
    update.sourceAccountId = source;
    update.record = 4;
    await assert.rejects(prepare);
    update.record = 3;
    candidate.data.transactions.find(row => row.id === idFor("savings")).description = "UNATTESTED";
    await assert.rejects(prepare);
});

test("a missing page, changed account identity or unrelated checkpoint cannot bootstrap contribution trust", async t => {
    const f = await fixture(t), candidate = structuredClone(f.state);
    const initial = await preparePlaidSyncContributionProof(f.directory, f.state, candidate, emptyDelta(), now);
    candidate.plaidSyncHead = sha("a different private checkpoint");
    await assert.rejects(readPlaidContributionRows(f.directory, candidate, f.rules, now,
        async () => ({ facts: { ...initial, baselineSha256: "0".repeat(64) } })));
    f.proof.pagination.pages[0].offset = 4;
    await f.seal();
    assert.equal(await readPlaidSyncBaseline(f.directory, f.state, now), null);
    await assert.rejects(preparePlaidSyncContributionProof(f.directory, f.state, candidate, emptyDelta(), now));
    f.proof.pagination.pages[0].offset = 0;
    await f.seal();
    candidate.data.accounts.find(a => a.id === "bank").identity = "fictional other identity";
    await assert.rejects(preparePlaidSyncContributionProof(f.directory, f.state, candidate, emptyDelta(), now));
});

test("weekly readback returns only bounded dates, currency and canonical account from the sealed transaction stream",async t=>{
    const f=await fixture(t);
    const baseline={accountId:"bank",currency:"CAD",from:f.proof.from,through:f.proof.through};
    assert.deepEqual(await readWeeklyPlaidWindows(f.directory,f.state,now),[baseline]);
    const candidate=structuredClone(f.state), delta=emptyDelta();
    delta.upserts.push(post(candidate));
    const facts=await preparePlaidSyncContributionProof(f.directory,f.state,candidate,delta,now);
    const first=sha("bounded"),last=sha("incremental");
    candidate.plaidSyncHead=last;
    const catchup={scopeHash:sha("scope"),facts,previousHead:null,
        evidence:{version:1,mode:"catch-up",from:f.proof.through,through:"2026-11-27"}};
    const incremental={scopeHash:catchup.scopeHash,facts,previousHead:first,evidence:{version:1,mode:"incremental",from:null,through:null}};
    const read=async (_dir,id)=>id===first?catchup:incremental;
    assert.deepEqual(await readWeeklyPlaidWindows(f.directory,candidate,now,read),[{...baseline,through:"2026-11-27"}]);
    // A chain longer than one request's IO budget resumes without trusting an
    // incremental timestamp. Even after resolution the root must remain readable.
    const chain=Array.from({length:9},(_,i)=>sha("delta-"+i));
    candidate.plaidSyncHead=chain.at(-1);
    let calls=0;
    const readChain=async (_dir,id)=>{
        calls++;
        if(id===first) return catchup;
        const i=chain.indexOf(id);
        assert.ok(i>=0);
        return {...incremental,previousHead:i===0?first:chain[i-1]};
    };
    for(let attempt=0;attempt<5;attempt++) {
        calls=0;
        const [window]=await readWeeklyPlaidWindows(f.directory,candidate,now,readChain);
        assert.ok(calls<=4);
        if(window.through==="2026-11-27") break;
        assert.equal(window.through,baseline.through);
        assert.ok(attempt<4,"ordinary reads reach the bounded receipt");
    }
    calls=0;
    assert.deepEqual(await readWeeklyPlaidWindows(f.directory,candidate,now,readChain),[{...baseline,through:"2026-11-27"}]);
    assert.equal(calls,2);
    candidate.plaidSyncHead=last;
    catchup.scopeHash=sha("unrelated");
    assert.deepEqual(await readWeeklyPlaidWindows(f.directory,candidate,now,read),[baseline]);
    assert.deepEqual(await readWeeklyPlaidWindows(f.directory,candidate,now,async (dir,id)=>{
        if(id===first) throw Error("archive unavailable"); return read(dir,id);
    }),[baseline]);
    candidate.data.transactions.at(-1).outflowCents++;
    await assert.rejects(readWeeklyPlaidWindows(f.directory,candidate,now,read));
});
