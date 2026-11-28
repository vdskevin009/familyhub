import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { parseFinancePreparation } from "../apps/worker/src/finance-import.ts";
import { FinanceLibrary } from "../apps/worker/src/finance-library.ts";
import { readFinanceRegisterBindings } from "../apps/worker/src/finance-register-bindings.ts";
import { pluginAccountKey, pluginTransactionKey, prepareFinancesPluginImport } from "../apps/worker/src/finances-plugin-import.ts";
import { sourceExpenseKey } from "../apps/worker/src/finance-source-expenses-store.ts";
import { transactionPageCycle } from "../apps/worker/src/finance-transaction-pages.ts";
import { prepareTransactionRefresh } from "../apps/worker/src/finance-transaction-refresh.ts";
import { financeFixture } from "./finance-fixture.mjs";

const item = "synthetic-laboratory";
const accountKey = id => sourceExpenseKey("account", item, id);
const transactionKey = row => sourceExpenseKey("transaction", item, row.transaction_id, row.account_id);
const row = (id, account = "first", overrides = {}) => ({
    item_id: item, account_id: account, transaction_id: id, date: "2026-10-12",
    name: "Synthetic transaction", merchant_name: null, iso_currency_code: "CAD",
    amount: 47.21, normalized_amount: -47.21, pending: false, ...overrides,
});

function sample(rows, retrievedAt = "2026-11-01T01:00:00.000Z") {
    const accounts = ["first", "second", "another-first"];
    const from = "2026-01-01", through = "2026-10-31";
    const linkedAccounts = accounts.map(account_id => ({ item_id: item, account_id }));
    const query = { query_type: "transactions", date: { op: "between", val: [from, through] }, include_transfers: true, limit: 400 };
    const ready = { availability: "ready", state: "complete", is_complete_for_query: true, warning_codes: [] };
    const linked = { collectedAt: retrievedAt, rawLinkedAccounts: { isError: false, structuredContent: {
        institutions: [{ status: "linked", account_coverage: { dataset: "accounts", ...ready }, accounts: linkedAccounts }],
        coverage: [{ dataset: "transactions", ...ready }],
    } } };
    const cycleId = transactionPageCycle(linked);
    return {
        from, through, retrievedAt, cycleId, query, linkedAccounts,
        linked: { ...linked, cycleId },
        pages: [{ cycleId, collectedAt: retrievedAt, requestCursor: null, query, result: {
            result_count: rows.length, items: rows, has_more: false, next_cursor: null,
            coverage: { dataset: "transactions", availability: "ready", state: "full_history",
                is_complete_for_query: true, warning_codes: [], freshness: "unknown" },
        } }],
    };
}

function fixture() {
    const data = parseFinancePreparation(financeFixture());
    const state = { schema: 1, data, decisions: {}, revision: "original", importedAt: null, decisionHistory: [], imports: [] };
    const bindings = { accounts: {
        [accountKey("first")]: "bank", [accountKey("second")]: "card", [accountKey("another-first")]: "bank",
    }, transactions: {} };
    return { state, bindings };
}

test("native transactions across accounts preserve signed cents and become already recorded on re-read", () => {
    const { state, bindings } = fixture();
    const original = structuredClone(state);
    const debit = row("debit"), credit = row("credit", "second", { amount: -47.21, normalized_amount: 47.21 });
    const collection = sample([debit, credit, row("pending", "second", { pending: true })]);
    const first = prepareTransactionRefresh(collection, state, bindings);
    assert.deepEqual(state, original);
    assert.deepEqual(first.run.reasons, []);
    assert.deepEqual([first.run.added, first.run.alreadyRecorded, first.run.pending, first.run.excluded], [2, 0, 1, 0]);
    const parsed = parseFinancePreparation(first.bundle);
    assert.deepEqual(parsed.transactions.map(t => [t.id, t.accountId, t.outflowCents]), [
        ["finances:" + pluginTransactionKey(debit), "bank", 4721],
        ["finances:" + pluginTransactionKey(credit), "card", -4721],
    ]);
    assert.equal(first.bundle.pluginEvidence.plan.resolutions[pluginTransactionKey(debit)].kind, "new");
    assert.deepEqual(parsed.activities, []);
    assert.deepEqual(parsed.holdings, []);
    const saved = { ...state, revision: "later", data: { ...state.data, transactions: [...state.data.transactions, ...parsed.transactions] } };
    const reordered = Object.fromEntries(Object.entries(collection).reverse());
    const again = prepareTransactionRefresh(reordered, saved, bindings);
    assert.equal(again.sourceKey, first.sourceKey);
    assert.equal(again.bundle, null);
    assert.deepEqual([again.run.added, again.run.alreadyRecorded, again.run.pending], [0, 2, 1]);
});

test("colliding historical facts cannot create a new identity; a genuine archive binding survives new wording", () => {
    const { state, bindings } = fixture();
    const historical = state.data.transactions.find(t => t.id === "transfer");
    const debit = row("history", "first", { date: historical.date, amount: 500, normalized_amount: -500 });
    const newRow = row("safe");
    const collection = sample([debit, newRow]);
    const unresolved = prepareTransactionRefresh(collection, state, bindings);
    assert.deepEqual([unresolved.run.added, unresolved.run.alreadyRecorded, unresolved.run.excluded], [1, 0, 1]);
    assert.ok(unresolved.run.reasons.includes("ambiguous-identity"));
    bindings.transactions[transactionKey(debit)] = historical.id;
    const resolved = prepareTransactionRefresh(collection, state, bindings);
    assert.deepEqual([resolved.run.added, resolved.run.alreadyRecorded, resolved.run.excluded], [1, 1, 0]);
    assert.deepEqual(Object.keys(resolved.bundle.pluginEvidence.plan.resolutions), [pluginTransactionKey(newRow)]);
    debit.amount = 499; debit.normalized_amount = -499;
    assert.equal(prepareTransactionRefresh(collection, state, bindings).run.excluded, 1);
});

test("two source claims to the same historical register identity are both withheld", () => {
    const { state, bindings } = fixture();
    const old = state.data.transactions.find(t => t.id === "transfer");
    const a = row("one", "first", { date: old.date, amount: 500, normalized_amount: -500 });
    const b = { ...a, transaction_id: "two" };
    bindings.transactions[transactionKey(a)] = old.id;
    bindings.transactions[transactionKey(b)] = old.id;
    const { run, bundle } = prepareTransactionRefresh(sample([a, b, row("safe")]), state, bindings);
    assert.equal(run.alreadyRecorded, 0);
    assert.equal(run.excluded, 2);
    assert.equal(bundle.bankActivities.length, 1);
});

test("a second stable identity from the same account and capture is distinct after the first is directly proved", () => {
    const { state, bindings } = fixture();
    const old = state.data.transactions.find(t => t.id === "transfer");
    const witnessed = row("older", "first", { date: old.date, amount: 500, normalized_amount: -500 });
    const separate = { ...witnessed, transaction_id: "another" };
    bindings.transactions[transactionKey(witnessed)] = old.id;
    for (const items of [[witnessed, separate], [separate, witnessed]]) {
        const result = prepareTransactionRefresh(sample(items), state, bindings);
        assert.deepEqual([result.run.alreadyRecorded, result.run.added, result.run.excluded], [1, 1, 0]);
        assert.equal(result.bundle.bankActivities[0].id, "finances:" + pluginTransactionKey(separate));
    }
    assert.equal(prepareTransactionRefresh(sample([separate]), state, bindings).run.excluded, 1);
});

test("distinct provider accounts aliased to one canonical account cannot double count identical facts", () => {
    const { state, bindings } = fixture();
    const a = row("one"), b = row("two", "another-first");
    const first = prepareTransactionRefresh(sample([a, b]), state, bindings);
    assert.equal(first.run.excluded, 2);
    assert.equal(first.bundle, null);
    const second = prepareTransactionRefresh(sample([a, { ...b, account_id: "first" }]), state, bindings);
    assert.equal(second.run.added, 2);
    assert.equal(second.run.excluded, 0);
});

test("unmapped accounts, denomination changes and unrepresentable amounts leave valid siblings importable", () => {
    const { state, bindings } = fixture();
    delete bindings.accounts[accountKey("second")];
    const result = prepareTransactionRefresh(sample([
        row("valid"),
        row("unknown", "second"),
        row("denomination", "first", { iso_currency_code: "USD" }),
        row("amount", "first", { amount: 110000000000, normalized_amount: -110000000000 }),
    ]), state, bindings);
    assert.equal(result.run.excluded, 3);
    assert.equal(result.run.added, 1);
    assert.equal(result.bundle.bankActivities[0].id, "finances:" + pluginTransactionKey(row("valid")));
    assert.deepEqual(result.run.received, result.run.added + result.run.excluded);
});

async function seedRegister(library) {
    const initial = await library.import({ bundle: financeFixture(), apply: true, expectedRevision: "empty" });
    const saved = initial.state.data.transactions;
    const seeds = [["first", "transfer"], ["second", "groceries"]].map(([provider, identity]) => {
        const existing = saved.find(t => t.id === identity);
        const source = row("seed-" + provider, provider, {
            date: existing.date, amount: existing.outflowCents / 100, normalized_amount: -existing.outflowCents / 100,
        });
        return { existing, source };
    });
    const evidence = sample(seeds.map(s => s.source));
    const { bundle } = prepareFinancesPluginImport(evidence.pages, {
        expectedRevision: initial.state.revision, from: evidence.from, through: evidence.through, retrievedAt: evidence.retrievedAt,
        accounts: Object.fromEntries(seeds.map(({ existing, source }) => [pluginAccountKey(item, source.account_id), existing.accountId])),
        resolutions: Object.fromEntries(seeds.map(({ existing, source }) => [pluginTransactionKey(source), { kind: "existing", ledgerId: existing.id }])),
    }, initial.state);
    const registered = await library.import({ bundle, apply: true, expectedRevision: initial.state.revision });
    await library.change({ kind: "decision", expectedRevision: registered.state.revision,
        requestId: "50000000-0000-4000-8000-000000000001", id: "groceries",
        decision: { nature: "expense", category: "groceries", note: "Synthetic classification" } });
    return library.read();
}

test("normal refresh commits a partial multi-account run, fills the missing page once and clears its warning", async () => {
    const root = await mkdtemp(join(tmpdir(), "familyhub-refresh-test-"));
    try {
        const directory = join(root, "finances");
        const firstLibrary = new FinanceLibrary(directory);
        const base = await seedRegister(firstLibrary);
        const protectedPaths = [
            "contributions/config.json", "contributions/inference-policy.json", "finance/source-inventory.json",
            "finance/source-expenses.json", "finance-feed/daily-gate/state.json",
        ];
        const protectedBefore = [];
        for (const name of protectedPaths) {
            const path = join(root, name);
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, JSON.stringify({ synthetic: true, file: name }));
            protectedBefore.push(await readFile(path));
        }
        const bindings = await readFinanceRegisterBindings(directory, base);
        assert.equal(bindings.unavailableArchiveCount, 0);
        assert.deepEqual([bindings.bindings.accounts[accountKey("first")], bindings.bindings.accounts[accountKey("second")]], ["bank", "card"]);

        const debit = row("new-bank", "first");
        const credit = row("new-card", "second", { amount: -17.60, normalized_amount: 17.60 });
        const gapRow = row("delayed-native", "first", { amount: 13.52, normalized_amount: -13.52 });
        const partial = sample([debit, credit], "2026-11-01T02:00:00.000Z");
        const firstPage = partial.pages[0];
        firstPage.result = { ...firstPage.result, has_more: true, next_cursor: "later" };
        partial.pages.push({ cycleId: partial.cycleId, collectedAt: partial.retrievedAt,
            query: { ...partial.query, cursor: "later" }, requestCursor: "later",
            result: { result_count: 1, has_more: false, coverage: firstPage.result.coverage },
        });
        const preview = await firstLibrary.import({ collection: partial, apply: false });
        assert.deepEqual(await firstLibrary.read(), base);
        assert.equal(preview.transactionRun.status, "partial");
        assert.deepEqual([preview.transactionRun.expected, preview.transactionRun.received, preview.added], [3, 2, 2]);
        assert.deepEqual(preview.transactionRun.reasons, ["missing-rows"]);
        await firstLibrary.import({ collection: partial, apply: true, expectedRevision: preview.revision });

        const restarted = new FinanceLibrary(directory);
        const partialState = await restarted.read();
        assert.equal(partialState.transactionGaps.length, 1);
        assert.equal(partialState.transactionGaps[0].expected - partialState.transactionGaps[0].received, 1);
        assert.equal(partialState.data.transactions.length, base.data.transactions.length + 2);
        assert.ok(!partialState.data.transactions.some(t => t.id === "finances:" + pluginTransactionKey(gapRow)));
        const samePartial = await restarted.import({ collection: partial, apply: true, expectedRevision: partialState.revision });
        assert.equal(samePartial.added, 0);
        assert.equal(samePartial.revision, partialState.revision);
        assert.equal(samePartial.state.transactionGaps.length, 1);

        const complete = sample([debit, credit, gapRow], "2026-11-01T03:00:00.000Z");
        const fill = await restarted.import({ collection: complete, apply: false });
        assert.equal(fill.transactionRun.status, "complete");
        assert.deepEqual([fill.transactionRun.expected, fill.transactionRun.received, fill.added, fill.transactionRun.alreadyRecorded], [3, 3, 1, 2]);
        assert.equal((await restarted.read()).transactionGaps.length, 1);
        const committed = await restarted.import({ collection: complete, apply: true, expectedRevision: fill.revision });
        assert.equal(committed.added, 1);
        const nextLibrary = new FinanceLibrary(directory);
        const verified = await nextLibrary.read();
        assert.deepEqual(verified.transactionGaps, []);
        const repeated = await nextLibrary.import({ collection: complete, apply: true, expectedRevision: verified.revision });
        assert.equal(repeated.added, 0);
        assert.equal(repeated.transactionRun.alreadyRecorded, 3);
        assert.equal(repeated.revision, verified.revision);
        assert.deepEqual(await nextLibrary.read(), verified);

        const { transactions: previous, ...previousSections } = base.data;
        const { transactions, ...sections } = verified.data;
        assert.deepEqual(sections, previousSections);
        assert.deepEqual(transactions.slice(0, previous.length), previous);
        assert.equal(transactions.length, previous.length + 3);
        for (const [entry, acct, signed] of [[debit, "bank", 4721], [credit, "card", -1760], [gapRow, "bank", 1352]]) {
            const matched = transactions.filter(t => t.id === "finances:" + pluginTransactionKey(entry));
            assert.deepEqual(matched.map(t => [t.accountId, t.outflowCents, t.currency, t.status]), [[acct, signed, "CAD", "posted"]]);
        }
        assert.deepEqual(verified.decisions, base.decisions);
        assert.deepEqual(verified.decisionHistory, base.decisionHistory);
        assert.deepEqual(verified.operations, base.operations);
        assert.deepEqual(verified.imports.slice(0, base.imports.length), base.imports);
        assert.equal(verified.imports.length, base.imports.length + 2);
        for (const receipt of verified.imports) {
            const raw = await readFile(join(directory, "sources", receipt.hash + ".json"));
            assert.equal(createHash("sha256").update(raw).digest("hex"), receipt.hash);
        }
        const finalBindings = await readFinanceRegisterBindings(directory, verified);
        assert.equal(finalBindings.unavailableArchiveCount, 0);
        for (const entry of [debit, credit, gapRow]) {
            assert.equal(finalBindings.bindings.transactions[transactionKey(entry)], "finances:" + pluginTransactionKey(entry));
        }
        assert.deepEqual(await Promise.all(protectedPaths.map(name => readFile(join(root, name)))), protectedBefore);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
