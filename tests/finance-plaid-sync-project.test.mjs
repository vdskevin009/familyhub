import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { financeFixture } from "./finance-fixture.mjs";
import { parseFinancePreparation } from "../apps/worker/src/finance-import.ts";
import { plaidSyncLedgerId, projectPlaidSync } from "../apps/worker/src/finance-plaid-sync-project.ts";

const item = "fiction-item";
const providerRow = (id, extra = {}) => ({
    account_id: "fiction-bank", transaction_id: id, date: "2026-11-30", amount: 12.34,
    iso_currency_code: "CAD", name: "Fiction merchant", original_description: "FICTION BANK DESCRIPTION",
    pending: false, ...extra,
});
function setup() {
    const data = parseFinancePreparation(financeFixture());
    const state = { schema: 1, revision: "test-revision", importedAt: "2026-11-28T12:00:00Z",
        decisions: {}, imports: [], decisionHistory: [], data };
    const aliases = new Map(), evidence = new Map();
    const accounts = ["bank", "card"].map(id => {
        const account = data.accounts.find(row => row.id === id);
        return { sourceAccountId: "fiction-" + id, accountId: id, identityFingerprint: account.identity, currency: account.currency };
    });
    const scope = { itemId: item, accounts, aliases, evidence };
    function project(current, { added = [], modified = [], removed = [] }, options = {}) {
        const rows = [...added, ...modified];
        const sha256 = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
        for (const [index, row] of rows.entries()) evidence.set(row.transaction_id, { sha256, page: 1, record: index + 1 });
        return projectPlaidSync(current, { ...scope, ...options }, { added, modified, removed });
    }
    return { state, scope, project };
}
function rejected(projection, reason) {
    assert.deepEqual(projection.blockers, [reason]);
    assert.equal(projection.candidate, null);
    assert.deepEqual(projection.counts, { added: 0, modified: 0, removed: 0, unchanged: 0, pending: 0 });
}

test("projects distinct case-sensitive Plaid IDs, preserves the register, and skips a replay", () => {
    const { state, project } = setup();
    const original = structuredClone(state);
    const upper = providerRow("Case-A"), lower = providerRow("case-A", { original_description: null });
    const added = project(state, { added: [upper, lower] });
    assert.deepEqual(added.blockers, []);
    assert.equal(added.counts.added, 2);
    assert.equal(added.requiresContributionProof, true);
    const { transactions: before, ...oldData } = state.data;
    const { transactions: after, ...newData } = added.candidate.data;
    assert.deepEqual(newData, oldData);
    assert.deepEqual(after.slice(0, before.length), before);
    assert.deepEqual(state, original);
    const id = "plaid:" + createHash("sha256").update(JSON.stringify(["plaid", "transactions", item, "Case-A"])).digest("hex");
    assert.equal(plaidSyncLedgerId(item, "Case-A"), id);
    assert.equal(after.at(-2).id, id);
    assert.notEqual(after.at(-1).id, id);
    assert.equal(after.at(-2).description, upper.original_description);
    assert.equal(after.at(-1).description, lower.name);
    assert.equal(after.at(-2).outflowCents, 1234);
    assert.equal(after.at(-1).sources[0].record, 2);
    const replay = project(added.candidate, { added: [upper, lower] });
    assert.equal(replay.candidate, added.candidate);
    assert.equal(replay.counts.unchanged, 2);
    assert.equal(replay.requiresContributionProof, false);
});

test("handles a posted replacement and the removal of its pending predecessor across one completed batch", () => {
    const { state, project } = setup();
    const pending = providerRow("Earlier", { pending: true });
    const onlyPending = project(state, { added: [pending] });
    assert.equal(onlyPending.candidate, state);
    assert.equal(onlyPending.counts.pending, 1);
    const posted = providerRow("Posted", { pending_transaction_id: "Earlier" });
    const result = project(state, { added: [posted], removed: [{ transaction_id: "Earlier", account_id: "fiction-bank" }] });
    assert.deepEqual(result.blockers, []);
    assert.equal(result.counts.added, 1);
    assert.equal(result.candidate.data.transactions.some(t => t.id === plaidSyncLedgerId(item, "Earlier")), false);
    const wrong = project(state, { added: [posted], removed: [{ transaction_id: "Earlier", account_id: "fiction-card" }] });
    rejected(wrong, "changed-account");
});

test("same-ID modification preserves decisions and identifiers; removing a reviewed row blocks the whole batch", () => {
    const { state, project } = setup();
    const raw = providerRow("Reviewed");
    const saved = project(state, { added: [raw] }).candidate;
    const id = plaidSyncLedgerId(item, "Reviewed");
    saved.decisions[id] = { nature: "expense", category: "groceries", note: "Fixture choice", updatedAt: "2026-11-30T12:00:00Z" };
    const modified = project(saved, { modified: [providerRow("Reviewed", { amount: 20 })] });
    assert.deepEqual(modified.blockers, []);
    assert.equal(modified.counts.modified, 1);
    assert.equal(modified.candidate.decisions, saved.decisions);
    assert.equal(modified.candidate.data.transactions.find(row => row.id === id).outflowCents, 2000);
    rejected(project(saved, { modified: [providerRow("Reviewed", { amount: -20 })] }), "decision-conflict");
    rejected(project(saved, { added: [providerRow("Unrelated")], removed: ["Reviewed"] }), "decision-history-requires-review");
    assert.equal(saved.data.transactions.some(row => row.id === plaidSyncLedgerId(item, "Unrelated")), false);
    delete saved.decisions[id];
    saved.decisionHistory = [{ id, previous: null, decision: null, at: "2026-11-30T12:00:00Z" }];
    rejected(project(saved, { removed: ["Reviewed"] }), "decision-history-requires-review");
});

test("handles known posted removal, replay tombstones and unresolved removals explicitly", () => {
    const { state, project } = setup();
    const raw = providerRow("Gone");
    const saved = project(state, { added: [raw] }).candidate;
    const result = project(saved, { removed: ["Gone"] });
    assert.deepEqual(result.blockers, []);
    assert.equal(result.counts.removed, 1);
    assert.equal(result.requiresContributionProof, true);
    assert.deepEqual(result.candidate.data.transactions, state.data.transactions);
    rejected(project(result.candidate, { removed: ["Gone"] }), "unverified-removal");
    const replay = project(result.candidate, { removed: ["Gone"] }, { retiredIds: new Map([["Gone", "bank"]]) });
    assert.equal(replay.candidate, result.candidate);
    assert.equal(replay.counts.unchanged, 1);
    rejected(project(result.candidate, { added: [raw] }, { retiredIds: new Map([["Gone", "bank"]]) }), "retired-identity-conflict");
});

test("a known alias never produces an additional transaction or removes its original source row", () => {
    const { state, scope, project } = setup();
    const old = state.data.transactions.find(row => row.id === "groceries");
    scope.aliases.set("Alias", old.id);
    const same = providerRow("Alias", { account_id: "fiction-card", date: old.date,
        amount: old.outflowCents / 100, original_description: old.description });
    const replay = project(state, { added: [same] });
    assert.equal(replay.candidate, state);
    assert.equal(replay.counts.unchanged, 1);
    rejected(project(state, { modified: [{ ...same, amount: 0.01 }] }), "existing-facts-conflict");
    rejected(project(state, { removed: ["Alias"] }), "linked-removal-requires-review");
    scope.aliases.set("Second", old.id);
    rejected(project(state, { added: [same] }), "alias-conflict");
});

test("scope, source coordinate and lifecycle conflicts cannot advance the register", () => {
    const { state, scope, project } = setup();
    const r = providerRow("A");
    rejected(project(state, { added: [r, r] }), "conflicting-provider-events");
    rejected(project(state, { added: [r], modified: [r] }), "conflicting-provider-events");
    rejected(project(state, { added: [r] }, { evidence: new Map() }), "missing-source-coordinate");
    rejected(project(state, { added: [r, providerRow("B")] }, { evidence: new Map(["A", "B"].map(
        key => [key, { sha256: "a".repeat(64), page: 1, record: 1 }])) }), "duplicate-source-coordinate");
    rejected(project(state, { modified: [r] }), "unknown-modified-transaction");
    rejected(project(state, { added: [providerRow("A", { amount: 0.012 })] }), "invalid-signed-cents");
    rejected(project(state, { added: [providerRow("A", { date: "2026-02-30" })] }), "invalid-posted-date");
    rejected(project(state, { added: [providerRow("A", { account_id: "outside" })] }), "account-scope-unverified");
    rejected(project(state, { added: [providerRow("A", { iso_currency_code: "USD" })] }), "currency-mismatch");
    rejected(project(state, { added: [r] }, { accounts: [{ ...scope.accounts[0], identityFingerprint: "changed" }] }), "account-scope-unverified");
    const added = project(state, { added: [r] }).candidate;
    rejected(project(added, { modified: [providerRow("A", { account_id: "fiction-card" })] }), "changed-account");
    const migrated = project(added, { added: [providerRow("A", { amount: 4 })] });
    assert.deepEqual(migrated.blockers, []);
    assert.equal(migrated.counts.added, 0);
    assert.equal(migrated.counts.modified, 1);
    assert.equal(migrated.candidate.data.transactions.length, added.data.transactions.length);
    assert.equal(migrated.candidate.data.transactions.find(row => row.id === plaidSyncLedgerId(item,"A")).outflowCents, 400);
});

test("a pending predecessor cannot change accounts or remain active alongside its posted replacement", () => {
    const {state,project}=setup();
    const posted=providerRow("PostedLater",{pending_transaction_id:"Earlier"});
    const pending=providerRow("Earlier",{pending:true});
    rejected(project(state,{added:[posted]},{retiredIds:new Map([["Earlier","card"]])}),"pending-identity-conflict");
    for (const rows of [[pending,posted],[posted,pending]]) {
        rejected(project(state,{added:rows}),"pending-identity-conflict");
    }
    const valid=project(state,{added:[posted]},{retiredIds:new Map([["Earlier","bank"]])});
    assert.equal(valid.counts.added,1);
    assert.deepEqual(valid.blockers,[]);
});
