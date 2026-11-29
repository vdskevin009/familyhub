import { createHash } from "node:crypto";
import { parseFinancePreparation } from "./finance-import.js";
import type { FinanceAccount, FinanceImportGap, FinanceState } from "./finance-model.js";
import type { FinanceRegisterBindings } from "./finance-register-bindings.js";
import { sourceExpenseKey } from "./finance-source-expenses-store.js";
import { normalizeTransactionPages, type TransactionCollection } from "./finance-transaction-pages.js";
import { pluginAccountKey, pluginTransactionKey } from "./finances-plugin-import.js";

type SourceRow = Record<string, any>;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const facts = (account: string, date: string, currency: string, amount: number) =>
    JSON.stringify([account, date, currency, amount]);

// A response retry can deserialize objects with a different property order.
// Keep page/row order and contents, but exclude any state of the destination.
export function transactionSourceKey(collection: TransactionCollection): string {
    return hash(JSON.stringify(collection, (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
            : value));
}

function archivedAccount(account: FinanceAccount) {
    const evidence = account.source;
    return {
        accountId: account.id, identityFingerprint: account.identity, alias: account.name,
        type: account.type, currency: account.currency, observedBalanceCents: account.balanceCents,
        observedOn: account.asOf, identityEvidence: evidence.detail ?? {
            file: evidence.name, sha256: evidence.sha256, record: evidence.record, page: evidence.page,
        },
    };
}

type Candidate = {
    row: SourceRow; key: string; account: FinanceAccount; sourceAccount: string; amount: number;
    description: string; factsKey: string; ledgerId: string; bound: boolean; record: number;
};

function addToIndex<T>(map: Map<string, T[]>, key: string, value: T) {
    const group = map.get(key);
    if (group) group.push(value);
    else map.set(key, [value]);
}

/** Prepare an append-only register import from the proved native observations, without I/O. */
export function prepareTransactionRefresh(
    collection: TransactionCollection, state: FinanceState, bindings: FinanceRegisterBindings,
    plaidAliases: ReadonlyMap<string,string> = new Map(),
) {
    const normalized = normalizeTransactionPages(collection);
    const { from, through, retrievedAt } = collection;
    const accounts = new Map(state.data?.accounts.map(account => [account.id, account]));
    const saved = state.data?.transactions ?? [];
    const byId = new Map(saved.map(row => [row.id, row]));
    const byFacts = new Map<string, number>();
    for (const row of saved) {
        const key = facts(row.accountId, row.date, row.currency, row.outflowCents);
        byFacts.set(key, (byFacts.get(key) ?? 0) + 1);
    }

    const reasons = new Set<FinanceImportGap["reasons"][number]>(normalized.reasons);
    const run: FinanceImportGap = {
        from, through, expected: normalized.expected, received: normalized.received,
        alreadyRecorded: 0, added: 0, pending: 0, excluded: normalized.invalid, reasons: [],
    };
    function exclude(reason: "invalid-rows" | "ambiguous-identity") {
        run.excluded++;
        reasons.add(reason);
    }

    const candidates: Candidate[] = [];
    const byTarget = new Map<string, Candidate[]>();
    const incomingAccounts = new Map<string, Set<string>>();
    for (const [index, row] of normalized.rows.entries()) {
        const sourceAccount = pluginAccountKey(row.item_id, row.account_id);
        const accountKey = sourceExpenseKey("account", row.item_id, row.account_id);
        const account = accounts.get(bindings.accounts[accountKey]);
        if (!account) { exclude("ambiguous-identity"); continue; }
        const amount = Math.round(row.amount * 100);
        const description = row.merchant_name || row.name;
        if (account.currency !== row.iso_currency_code || !Number.isSafeInteger(amount)
            || Math.abs(amount) > 1e13 || Math.abs(row.amount * 100 - amount) > 0.000001
            || (row.normalized_amount != null && Math.abs(row.normalized_amount * 100 + amount) > 0.000001)) {
            exclude("invalid-rows"); continue;
        }
        if (row.pending === true) { run.pending++; continue; }
        if (row.pending !== false || typeof description !== "string" || !description.trim() || description.length > 2000) {
            exclude("invalid-rows"); continue;
        }
        const key = pluginTransactionKey(row);
        const native = bindings.transactions[sourceExpenseKey("transaction", row.item_id, row.transaction_id, row.account_id)];
        const alias = plaidAliases.get(row.transaction_id);
        if (native !== undefined && alias !== undefined && native !== alias) { exclude("ambiguous-identity"); continue; }
        const binding = native ?? alias;
        const ledgerId = binding ?? "finances:" + key;
        const factsKey = facts(account.id, row.date, account.currency, amount);
        const candidate = { row, key, account, sourceAccount, amount, description, factsKey, ledgerId,
            bound: binding !== undefined, record: index + 1 };
        candidates.push(candidate);
        addToIndex(byTarget, ledgerId, candidate);
        const sourceAccounts = incomingAccounts.get(factsKey) ?? new Set<string>();
        sourceAccounts.add(sourceAccount);
        incomingAccounts.set(factsKey, sourceAccounts);
    }

    const unseen: Candidate[] = [];
    const attested = new Map<string, number>();
    for (const candidate of candidates) {
        const { row, key, account, ledgerId, factsKey } = candidate;
        const existing = byId.get(ledgerId);
        if (byTarget.get(ledgerId)!.length !== 1 || (candidate.bound && byId.has("finances:" + key) && ledgerId !== "finances:" + key)) {
            exclude("ambiguous-identity"); continue;
        }
        if (existing) {
            if (existing.accountId !== account.id || existing.date !== row.date || existing.currency !== account.currency
                || existing.outflowCents !== candidate.amount || existing.status !== "posted") {
                exclude("ambiguous-identity"); continue;
            }
            run.alreadyRecorded++;
            const observed = JSON.stringify([factsKey, candidate.sourceAccount]);
            attested.set(observed, (attested.get(observed) ?? 0) + 1);
            continue;
        }
        unseen.push(candidate);
    }

    const additions: Candidate[] = [];
    for (const candidate of unseen) {
        const { factsKey, sourceAccount } = candidate;
        // Same facts from another source can describe the same event. If every matching
        // register row is separately identified in this same provider account and capture,
        // the remaining distinct posted provider IDs are independently evidenced.
        const matching = byFacts.get(factsKey) ?? 0;
        const identified = attested.get(JSON.stringify([factsKey, sourceAccount])) ?? 0;
        if (candidate.bound || matching !== identified || incomingAccounts.get(factsKey)!.size > 1) {
            exclude("ambiguous-identity"); continue;
        }
        additions.push(candidate);
    }
    run.reasons = [...reasons].sort();
    run.added = additions.length;
    const result = { run, scopeKeys: normalized.scopeKeys, sourceKey: transactionSourceKey(collection) };
    if (!additions.length) return { ...result, bundle: null };

    const rawSha256 = hash(JSON.stringify(normalized.pages));
    const used = new Map(additions.map(c => [c.account.id, c.account]));
    const bundle = {
        schema: "familyhub.td.preparation.v1", collectedOn: retrievedAt.slice(0, 10), scope: { from, to: through },
        accounts: [...used.values()].map(archivedAccount),
        bankActivities: additions.map(({ row, account, key, description, amount, record }) => ({
            id: "finances:" + key, accountId: account.id, transactionDate: row.date,
            descriptionOriginal: description, currency: account.currency, status: "posted", signedOutflowCents: amount,
            debitCents: Math.max(0, amount), creditCents: Math.max(0, -amount), occurrence: 1, matchingFingerprint: key,
            reviewHints: [], source: { file: "finances-plugin-evidence.json", sha256: rawSha256, record },
        })),
        brokerageActivities: [], holdingsSnapshots: [], coverage: [], pendingActivities: [], limits: [],
        pluginEvidence: {
            schema: "familyhub.finances-plugin-evidence.v1", retrievedAt, sourceAsOf: null, sourceFreshness: "unknown",
            rawSha256, pages: normalized.pages, collectionSha256: result.sourceKey,
            plan: {
                from, through, retrievedAt,
                accounts: Object.fromEntries(additions.map(c => [c.sourceAccount, c.account.id])),
                resolutions: Object.fromEntries(additions.map(c => [c.key, { kind: "new" }])),
            },
        },
    };
    parseFinancePreparation(bundle);
    return { ...result, bundle };
}
