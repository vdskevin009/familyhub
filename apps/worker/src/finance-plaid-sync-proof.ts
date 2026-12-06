import { createHash } from "node:crypto";
import type { FinanceTransaction } from "./finance-model.js";

export type PlaidSyncContributionProof = {
    schema: "familyhub.plaid-sync-contributions.v1";
    baselineSha256: string;
    rowsSha256: string;
    rowCount: number;
};

export type AuthenticatedPlaidChanges = {
    itemId: string;
    accountIds: ReadonlyMap<string, string>;
    upserts: ReadonlyArray<{
        transactionId: string;
        sourceAccountId: string;
        date: string;
        currency: string;
        outflowCents: number;
        description: string;
        sha256: string;
        page: number;
        record: number;
    }>;
    removedIds: readonly string[];
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digestPattern = /^[a-f0-9]{64}$/;
const invalid = () => new Error("Plaid transaction changes could not be reconciled with the private contribution evidence.");

function canonicalId(itemId: string, transactionId: string) {
    if (typeof itemId !== "string" || !itemId.trim() || typeof transactionId !== "string" || !transactionId.trim()) {
        throw invalid();
    }
    return "plaid:" + hash(JSON.stringify(["plaid", "transactions", itemId, transactionId]));
}

type BankFields = { accountId: string; date: string; currency: string; outflowCents: number; description: string };
function bankFields(row: BankFields) {
    if (typeof row.description !== "string" || !row.description.trim() || !Number.isSafeInteger(row.outflowCents) ||
        !/^[A-Z]{3}$/.test(row.currency) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
        !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0, 10) !== row.date) throw invalid();
    return JSON.stringify([row.accountId, row.date, row.currency, row.outflowCents, hash(row.description)]);
}

function rowDigest(row: FinanceTransaction) {
    const source = row.sources[0];
    if (!/^plaid:[a-f0-9]{64}$/.test(row.id) || row.fingerprint !== row.id.slice(6) || row.status !== "posted" ||
        row.occurrence !== 1 || row.sources.length !== 1 || source.name !== "Plaid Transactions" ||
        typeof source.sha256 !== "string" || !digestPattern.test(source.sha256) || !Number.isSafeInteger(source.page) ||
        !Number.isSafeInteger(source.record) || source.page! < 1 || source.record! < 1) throw invalid();
    return hash(JSON.stringify([row.id, bankFields(row), source.sha256, source.page, source.record]));
}

function indexRows(rows: readonly FinanceTransaction[]) {
    const index = new Map(rows.map(row => [row.id, row] as const));
    if (index.size !== rows.length) throw invalid();
    return index;
}

function commitment(baselineSha256: string, rows: readonly FinanceTransaction[]): PlaidSyncContributionProof {
    if (!digestPattern.test(baselineSha256)) throw invalid();
    indexRows(rows);
    const facts = rows.map(rowDigest).sort();
    return { schema: "familyhub.plaid-sync-contributions.v1", baselineSha256, rowCount: facts.length,
        rowsSha256: hash(JSON.stringify(facts)) };
}

/** The manifest authenticates this commitment. A matching ledger hash alone is never sufficient. */
export function verifySyncContributionProof(proof: PlaidSyncContributionProof | null, baseline: string,
    rows: readonly FinanceTransaction[]): void {
    const expected = commitment(baseline, rows);
    if (!proof || proof.schema !== expected.schema || proof.baselineSha256 !== baseline ||
        proof.rowCount !== expected.rowCount || proof.rowsSha256 !== expected.rowsSha256) throw invalid();
}

/** Called inside the native writer with a verified prior capture and authenticated provider results.
 * A removed or changed canonical row must have a corresponding provider operation. An unchanged
 * re-fetch may preserve the original source coordinate. No deposit or balance establishes a debit. */
export function reconcileSyncContributionRows(baseline: string, before: readonly FinanceTransaction[],
    after: readonly FinanceTransaction[], changes: AuthenticatedPlaidChanges): PlaidSyncContributionProof {
    const previous = indexRows(before), next = indexRows(after), touched = new Set<string>();
    for (const transactionId of changes.removedIds) {
        const id = canonicalId(changes.itemId, transactionId);
        if (touched.has(id) || next.has(id)) throw invalid();
        touched.add(id);
    }
    for (const update of changes.upserts) {
        const id = canonicalId(changes.itemId, update.transactionId), row = next.get(id);
        const accountId = changes.accountIds.get(update.sourceAccountId);
        if (touched.has(id) || !row || !accountId || bankFields(row) !== bankFields({ ...update, accountId }) ||
            !digestPattern.test(update.sha256) || !Number.isSafeInteger(update.page) || update.page < 1 ||
            !Number.isSafeInteger(update.record) || update.record < 1) throw invalid();
        touched.add(id);
        rowDigest(row);
        const old = previous.get(id);
        if (old && rowDigest(old) === rowDigest(row)) continue;
        const source = row.sources[0];
        if (source.sha256 !== update.sha256 || source.page !== update.page || source.record !== update.record) throw invalid();
    }
    for (const [id, row] of previous) {
        if (!touched.has(id) && (!next.has(id) || rowDigest(row) !== rowDigest(next.get(id)!))) throw invalid();
    }
    for (const id of next.keys()) if (!previous.has(id) && !touched.has(id)) throw invalid();
    return commitment(baseline, after);
}
