import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readPlaidBoundedWindow, readPlaidSyncPages } from "../apps/worker/dist/finance-plaid-sync-pages.js";

const account = "FixtureAcct";
const item = "FixtureItem";
const accounts = [{account_id: account}];
const day = "2030-01-09";
let observations = 0;
const clock = () => new Date(day + "T12:00:00Z");
function row(id, changes = {}) {
    return { transaction_id: id, account_id: account, date: day, amount: 12.25, iso_currency_code: "CAD",
        pending: false, name: "Synthetic purchase", original_description: "Fixture original",
        payment_meta: { reference_number: "FixtureReference" }, ...changes };
}
function page(next_cursor, changes = {}) {
    return { request_id: "fixture-sync-" + ++observations, accounts, added: [], modified: [], removed: [], next_cursor, has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE", ...changes };
}
function windowPage(transactions, changes = {}) {
    return { request_id: "fixture-get-" + ++observations, item: {item_id: item}, accounts, transactions, total_transactions: transactions.length, ...changes };
}
function windowInput(changes = {}) {
    return { from: "2030-01-04", through: day, coveredThrough: "2030-01-05",
        itemId: item, accountIds: [account], previousGetVerified: true, clock,
        sync: async req => page(req.cursor === "now" ? "anchor" : "done"),
        get: async () => windowPage([row("Aa"), row("aa")]), ...changes };
}
function read(sync, extra = {}) {
    return readPlaidSyncPages({cursor: "durable", accountIds: [account], sync, ...extra});
}

test("ordinary entry never starts unbounded history or fast-forwards a missing checkpoint", async () => {
    let calls = 0;
    for (const cursor of [undefined, null, "", "now", " cursor ", "a".repeat(257)]) {
        await assert.rejects(read(async () => { calls++; }, {cursor}), /PLAID_/);
    }
    assert.equal(calls, 0);
});

test("page two mutation restarts at original cursor; only completed attempt is returned", async () => {
    const requests = [];
    const result = await read(async req => {
        requests.push(req);
        if (requests.length === 1) return page("discard", {has_more:true, added:[row("discarded")]});
        if (requests.length === 2) throw Object.assign(Error("private provider message"), {code:"TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"});
        if (requests.length === 3) return page("next", {has_more:true, removed:[{transaction_id:"Pending1",account_id:account}]});
        return page("terminal", { added:[row("Posted1",{pending_transaction_id:"Pending1"}), row("posted1",{pending:true})],
            modified:[row("Changed",{amount:-7.25})] });
    });
    assert.deepEqual(requests.map(r => r.cursor), ["durable","discard","durable","next"]);
    assert.ok(requests.every(r => r.options.include_original_description === true));
    assert.deepEqual(result.added.map(r => r.transaction_id), ["Posted1","posted1"]);
    assert.equal(result.added[0].pending_transaction_id, result.removed[0].transaction_id);
    assert.equal(result.added[1].pending, true);
    assert.equal(result.modified[0].amount, -7.25);
    assert.equal(result.modified[0].payment_meta.reference_number, "FixtureReference");
    assert.equal(result.nextCursor, "terminal");
    assert.equal(result.pages, 2);
    const origin = result.evidence.get("Changed");
    assert.deepEqual(origin, {sha256:result.archives[1].sha256, page:2, record:3});
    assert.equal(createHash("sha256").update(result.archives[1].content).digest("hex"), origin.sha256);
    assert.equal(JSON.parse(result.archives[1].content).modified[0].transaction_id, "Changed");
    assert.equal(result.evidence.has("discarded"), false);
    assert.ok(!result.archives.some(x => x.content.includes('"durable"')));
});

test("empty update can keep its checkpoint; cycles, ambiguous and unready batches return no checkpoint", async () => {
    assert.equal((await read(async () => page("durable"))).nextCursor, "durable");
    const bad = [
        page("durable", {has_more:true}), page("durable", {added:[row("x")]}), page(""),
        page("x", {has_more:"false"}), page("ok",{transactions_update_status:"NOT_READY"}),
        page("ok",{transactions_update_status:"TRANSACTIONS_UPDATE_STATUS_UNKNOWN"}),
        page("ok",{transactions_update_status:"INITIAL_UPDATE_COMPLETE"}),
        page("ok",{added:[row("same")],removed:[{transaction_id:"same",account_id:account}]}),
        page("ok",{removed:[{transaction_id:"x",account_id:"other"}]}),
        page("ok",{added:[row("a", {amount:1.123})]}), page("ok",{added:[row("a", {date:"2030-02-30"})]}),
    ];
    for (const response of bad) await assert.rejects(read(async () => response), /PLAID_/);
});

test("restarts and pages have fixed upper bounds and transport details stay private", async () => {
    let calls = 0;
    await assert.rejects(read(async () => { calls++; return {error_code:"TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"}; }), /MUTATION/);
    assert.equal(calls, 2);
    calls = 0;
    await assert.rejects(read(async () => page("next" + ++calls, {has_more:true})), /PAGE_LIMIT/);
    assert.equal(calls, 24);
    await assert.rejects(read(async () => { throw Error("SENSITIVE_FIXTURE"); }), e => e.message === "PLAID_SOURCE_UNAVAILABLE");
});

test("bootstrap uses the same bounded scope twice inside a quiet fence and keeps exact ID spelling", async () => {
    const requests = [];
    const txs = [row("X"), row("x")];
    const result = await readPlaidBoundedWindow(windowInput({
        get: async req => { requests.push(req); return windowPage([txs[req.options.offset]], {total_transactions:2}); },
        sync: async req => { requests.push(req); return page(req.cursor === "now" ? "anchor" : "terminal"); },
    }));
    assert.deepEqual(requests.map(r => r.cursor ?? r.options.offset), ["now",0,1,0,1,"anchor"]);
    assert.ok(requests.filter(r => !r.cursor).every(r => r.start_date === "2030-01-04" && r.end_date === day &&
        r.options.account_ids.length === 1 && r.options.account_ids[0] === account && r.options.include_original_description));
    assert.deepEqual(result.transactions.map(r => r.transaction_id), ["X","x"]);
    assert.equal(result.nextCursor, "terminal");
    assert.equal(result.evidence.get("x").page, 2);
    assert.equal(result.evidence.get("x").record, 1);
    assert.equal(JSON.parse(result.archives.find(a => a.sha256 === result.evidence.get("x").sha256).content).transactions[0].transaction_id, "x");
    const empty = await readPlaidBoundedWindow(windowInput({get:async () => windowPage([])}));
    assert.deepEqual(empty.transactions, []);
});

test("bootstrap rejects an unproven watermark, unsupported scope or overlong window before any provider call", async () => {
    let calls = 0;
    for (const changes of [{previousGetVerified:false},{accountIds:[]},{accountIds:[account,account]},
        {coveredThrough:"2029-01-01"},{from:"2029-12-01"},{through:"2030-01-08"},{itemId:""}]) {
        await assert.rejects(readPlaidBoundedWindow(windowInput({...changes,sync:async () => {calls++;}})), /PLAID_/);
    }
    assert.equal(calls, 0);
});

test("a stable total can hide a missed surviving ID on offset pages; refuse that checkpoint", async () => {
    let calls = 0;
    const passes = [["d","c"],["x","a"],["c","b"],["x","a"]];
    await assert.rejects(readPlaidBoundedWindow(windowInput({get:async () =>
        windowPage(passes[calls++].map(id => row(id)), {total_transactions:4})})), /WINDOW_CHANGED/);
    assert.equal(calls, 4);
});

test("identical window reads are insufficient when there was a provider correction during their interval", async () => {
    await assert.rejects(readPlaidBoundedWindow(windowInput({sync:async req => req.cursor === "now" ?
        page("anchor") : page("done",{modified:[row("Changed",{date:"2029-12-01"})]})})), /WINDOW_CHANGED/);
    let pass = 0;
    await assert.rejects(readPlaidBoundedWindow(windowInput({get:async () => windowPage([row("A",{amount:++pass})])})), /WINDOW_CHANGED/);
});

test("missing pages, identity collisions, wrong Item/account, changed totals and missing scope block bootstrap", async () => {
    const bad = [
        windowPage([], {total_transactions:1}), windowPage([row("x"),row("x")]),
        windowPage([row("x",{account_id:"other"})]), windowPage([row("x",{date:"2029-12-01"})]),
        windowPage([], {item:{item_id:"another"}}), windowPage([], {accounts:[]}),
    ];
    for (const response of bad) {
        await assert.rejects(readPlaidBoundedWindow(windowInput({get:async () => response})), /PLAID_/);
    }
    let calls = 0;
    await assert.rejects(readPlaidBoundedWindow(windowInput({get:async () => windowPage([row(String(++calls))], {
        total_transactions: calls === 1 ? 3 : 2,
    })})), /WINDOW_TOTAL_UNSTABLE/);
});

test("changing UTC day during recovery returns no successful handoff", async () => {
    let calls = 0;
    await assert.rejects(readPlaidBoundedWindow(windowInput({clock:() => ++calls === 1 ? clock() :
        new Date("2030-01-10T00:00:00Z")})), /WINDOW_CHANGED/);
});

test("a cached success page carrying a bank Item error never publishes its anchor", async () => {
    let calls = 0;
    await assert.rejects(readPlaidBoundedWindow(windowInput({
        get:async () => {calls++;return windowPage([row("stable")], {item:{item_id:item,error:{error_code:"ITEM_LOGIN_REQUIRED"}}});},
    })), e => e.message === "PLAID_SOURCE_UNAVAILABLE");
    assert.equal(calls,1);
});
