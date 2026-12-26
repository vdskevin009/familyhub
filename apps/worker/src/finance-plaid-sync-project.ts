import { createHash } from "node:crypto";
import type { FinanceState, FinanceTransaction } from "./finance-model.js";
import { validateFinanceState } from "./finance-validation.js";

type Mapping = { sourceAccountId: string; accountId: string; identityFingerprint: string; currency: string };
type Coordinate = { sha256: string; page: number; record: number };
export type PlaidSyncProjectionScope = {
    itemId: string;
    accounts: readonly Mapping[];
    /** Authenticated, revision-bound aliases. Never supplied by a browser request. */
    aliases: ReadonlyMap<string, string>;
    /** Digest and coordinates of the immutable authenticated page serialization. */
    evidence?: ReadonlyMap<string, Coordinate>;
    /** Prior verified lifecycle evidence, keyed by exact source ID; values are canonical account IDs. */
    pendingIds?: ReadonlyMap<string, string>;
    retiredIds?: ReadonlyMap<string, string>;
};
export type PlaidSyncProjectionDelta = { added: readonly unknown[]; modified: readonly unknown[]; removed: readonly unknown[] };
type ProjectionCounts = { added: number; modified: number; removed: number; unchanged: number; pending: number };
type Projection = {
    /** Internal proposal only. The shared writer must bind it to revision, source, proof and checkpoint. */
    candidate: FinanceState | null;
    counts: ProjectionCounts;
    blockers: string[];
    requiresContributionProof: boolean;
};
class ProjectionConflict extends Error {}
function reject(reason: string): never { throw new ProjectionConflict(reason); }
function opaque(value: unknown): string {
    if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value))
        reject("invalid-provider-id");
    return value;
}
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) reject("invalid-provider-row");
    return value as Record<string, unknown>;
}
export function plaidSyncLedgerId(itemId: string, transactionId: string): string {
    return "plaid:" + createHash("sha256").update(JSON.stringify(["plaid", "transactions", opaque(itemId), opaque(transactionId)])).digest("hex");
}
function providerFacts(row: Record<string, unknown>, binding: Mapping) {
    const day = row.date;
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))
        || new Date(day).toISOString().slice(0, 10) !== day) reject("invalid-posted-date");
    if (typeof row.amount !== "number" || !Number.isFinite(row.amount)) reject("invalid-signed-cents");
    const cents = Math.round(row.amount * 100);
    if (!Number.isSafeInteger(cents) || Math.abs(cents) > 1e13 || Math.abs(cents - row.amount * 100) > 0.000001)
        reject("invalid-signed-cents");
    if (row.iso_currency_code !== binding.currency) reject("currency-mismatch");
    const original = row.original_description;
    if (original != null && typeof original !== "string") reject("invalid-provider-description");
    const label = typeof original === "string" && original.trim() ? original : row.name;
    if (typeof label !== "string" || !label.trim() || label.length > 2000 || /[\u0000-\u001f\u007f]/u.test(label))
        reject("invalid-provider-description");
    return { accountId: binding.accountId, date: day, description: label, currency: binding.currency, outflowCents: cents };
}
function approvedAccounts(state: FinanceState, scope: PlaidSyncProjectionScope) {
    if (!state.data || !Array.isArray(scope.accounts) || !scope.accounts.length || scope.accounts.length > 100)
        reject("account-scope-unverified");
    opaque(scope.itemId);
    const registered = new Map(state.data.accounts.map(row => [row.id, row]));
    const source = new Map<string, Mapping>(), used = new Set<string>();
    for (const binding of scope.accounts) {
        const saved = registered.get(binding.accountId);
        if (!saved || !saved.identity || saved.identity !== binding.identityFingerprint || saved.currency !== binding.currency
            || !/^[A-Z]{3}$/.test(binding.currency) || source.has(opaque(binding.sourceAccountId)) || used.has(binding.accountId))
            reject("account-scope-unverified");
        source.set(binding.sourceAccountId, binding);
        used.add(binding.accountId);
    }
    return source;
}
function sourceCoordinate(scope: PlaidSyncProjectionScope, id: string, positions: Set<string>) {
    const fact = scope.evidence?.get(id);
    if (!fact || !/^[a-f0-9]{64}$/.test(fact.sha256) || !Number.isSafeInteger(fact.page) || fact.page < 1
        || !Number.isSafeInteger(fact.record) || fact.record < 1 || fact.record > 500) reject("missing-source-coordinate");
    const position = JSON.stringify([fact.sha256, fact.page, fact.record]);
    if (positions.has(position)) reject("duplicate-source-coordinate");
    positions.add(position);
    return { name: "Plaid Transactions", sha256: fact.sha256, page: fact.page, record: fact.record };
}
function canonicalRow(row: FinanceTransaction) {
    return row.status === "posted" && row.fingerprint === row.id.slice(6) && row.occurrence === 1 &&
        row.sources.length === 1 && row.sources[0].name === "Plaid Transactions" &&
        /^[a-f0-9]{64}$/.test(row.sources[0].sha256 ?? "");
}
const emptyCounts = (): ProjectionCounts => ({ added: 0, modified: 0, removed: 0, unchanged: 0, pending: 0 });

/** Project one complete, trusted batch. Do not accept an HTTP caller's mappings, coordinates or cursor. */
export function projectPlaidSync(state: FinanceState, scope: PlaidSyncProjectionScope, delta: PlaidSyncProjectionDelta): Projection {
    try {
        const bindings = approvedAccounts(state, scope);
        const data = state.data!;
        const rows = new Map(data.transactions.map(row => [row.id, row]));
        if (rows.size !== data.transactions.length || !scope.aliases) reject("register-identity-conflict");
        const canonicalAccounts = new Set([...bindings.values()].map(binding => binding.accountId));
        const aliasOwners = new Map<string, string>();
        for (const [sourceId, ledgerId] of scope.aliases) {
            const saved = rows.get(ledgerId), canonicalId = plaidSyncLedgerId(scope.itemId, sourceId);
            if (!saved || aliasOwners.has(ledgerId) || (ledgerId.startsWith("plaid:") && ledgerId !== canonicalId)
                || (rows.has(canonicalId) && canonicalId !== ledgerId)) reject("alias-conflict");
            aliasOwners.set(ledgerId, sourceId);
        }
        if (!Array.isArray(delta.added) || !Array.isArray(delta.modified) || !Array.isArray(delta.removed)
            || delta.added.length + delta.modified.length + delta.removed.length > 50000) reject("invalid-batch");
        const counts = emptyCounts(), seen = new Set<string>(), positions = new Set<string>();
        const postedLinks = new Map<string, string>(), observedPending = new Map<string, string>();
        const history = new Set(state.decisionHistory.map(event => event.id));
        function visit(id: string) {
            if (seen.has(id)) reject("conflicting-provider-events");
            seen.add(id);
        }
        for (const kind of ["added", "modified"] as const) {
            for (const raw of delta[kind]) {
                const row = record(raw), id = opaque(row.transaction_id), binding = bindings.get(opaque(row.account_id));
                if (!binding) reject("account-scope-unverified");
                visit(id);
                const canonicalId = plaidSyncLedgerId(scope.itemId, id), alias = scope.aliases.get(id);
                const saved = rows.get(alias ?? canonicalId);
                if (saved && saved.accountId !== binding.accountId) reject("changed-account");
                if (saved?.id === canonicalId && !canonicalRow(saved)) reject("canonical-identity-unverified");
                if (scope.retiredIds?.has(id)) reject("retired-identity-conflict");
                if (scope.pendingIds?.has(id) && scope.pendingIds.get(id) !== binding.accountId) reject("changed-account");
                if (typeof row.pending !== "boolean") reject("unknown-transaction-status");
                if (row.pending) {
                    if (saved || row.pending_transaction_id != null) reject("pending-identity-conflict");
                    observedPending.set(id, binding.accountId);
                    counts.pending++;
                    continue;
                }
                if (row.pending_transaction_id != null) {
                    const prior = opaque(row.pending_transaction_id);
                    if (prior === id || postedLinks.has(prior) || scope.aliases.has(prior)
                        || rows.has(plaidSyncLedgerId(scope.itemId, prior)) || (scope.pendingIds?.has(prior)
                        && scope.pendingIds.get(prior) !== binding.accountId)
                        || (scope.retiredIds?.has(prior) && scope.retiredIds.get(prior) !== binding.accountId))
                        reject("pending-identity-conflict");
                    postedLinks.set(prior, binding.accountId);
                }
                const facts = providerFacts(row, binding);
                const isAlias = saved && saved.id !== canonicalId;
                if (saved && saved.date === facts.date && saved.currency === facts.currency && saved.outflowCents === facts.outflowCents
                    && (saved.description === facts.description || (isAlias && saved.displayDescription === facts.description))) {
                    counts.unchanged++;
                    continue;
                }
                // After migration with a "now" anchor, Plaid can report a change
                // to a pre-migration transaction as added. Its verified canonical
                // identity is authoritative for both event types.
                if (isAlias) reject("existing-facts-conflict");
                if (!saved && kind === "modified") reject("unknown-modified-transaction");
                const decision = saved && state.decisions[saved.id];
                if (decision && ((decision.nature === "refund" && facts.outflowCents >= 0)
                    || (decision.nature === "expense" && facts.outflowCents < 0))) reject("decision-conflict");
                const coordinate = sourceCoordinate(scope, id, positions);
                if (saved) {
                    if (saved.displayDescription !== undefined && saved.description !== facts.description)
                        reject("display-label-review-required");
                    rows.set(saved.id, { ...saved, ...facts, sources: [coordinate] });
                    counts.modified++;
                } else {
                    rows.set(canonicalId, { id: canonicalId, ...facts, status: "posted", occurrence: 1,
                        fingerprint: canonicalId.slice(6), hints: [], sources: [coordinate] });
                    counts.added++;
                }
            }
        }
        for (const raw of delta.removed) {
            const row: Record<string, unknown> = typeof raw === "string" ? { transaction_id: raw } : record(raw);
            const id = opaque(row.transaction_id);
            visit(id);
            const canonicalId = plaidSyncLedgerId(scope.itemId, id), alias = scope.aliases.get(id);
            const saved = rows.get(alias ?? canonicalId);
            const knownAccount = saved?.accountId ?? postedLinks.get(id) ?? scope.pendingIds?.get(id) ?? scope.retiredIds?.get(id);
            if (!knownAccount || !canonicalAccounts.has(knownAccount)) reject("unverified-removal");
            if (row.account_id != null && bindings.get(opaque(row.account_id))?.accountId !== knownAccount) reject("changed-account");
            if (!saved) { counts.unchanged++; continue; }
            if (alias || !canonicalRow(saved)) reject("linked-removal-requires-review");
            if (Object.hasOwn(state.decisions, saved.id) || history.has(saved.id)) reject("decision-history-requires-review");
            rows.delete(saved.id);
            counts.removed++;
        }
        // A pending predecessor can be removed later, or on another page; it cannot be another active event in this batch.
        for (const id of postedLinks.keys()) {
            if (observedPending.has(id) || rows.has(plaidSyncLedgerId(scope.itemId, id))) reject("pending-identity-conflict");
        }
        const changed = counts.added + counts.modified + counts.removed > 0;
        const candidate = changed ? { ...state, data: { ...data, transactions: [...rows.values()] } } : state;
        validateFinanceState(candidate);
        return { candidate, counts, blockers: [], requiresContributionProof: changed };
    } catch (error) {
        return { candidate: null, counts: emptyCounts(), blockers: [error instanceof ProjectionConflict ? error.message : "invalid-register-or-scope"],
            requiresContributionProof: false };
    }
}
