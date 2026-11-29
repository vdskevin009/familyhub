import type { FinanceImportGap, FinanceRefreshReceipt } from "./finance-model.js";

const reasons = new Set(["missing-rows", "pagination", "coverage", "invalid-rows", "ambiguous-identity"]);
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
function day(value: unknown): value is string {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function isFinanceImportGap(value: unknown): value is FinanceImportGap {
    if (!value || typeof value !== "object") return false;
    const r = value as FinanceImportGap;
    return day(r.from) && day(r.through) && r.from <= r.through
        && (r.expected === null || isCount(r.expected))
        && [r.received, r.added, r.alreadyRecorded, r.pending, r.excluded].every(isCount)
        && r.received === r.added + r.alreadyRecorded + r.pending + r.excluded
        && Array.isArray(r.reasons) && r.reasons.length === new Set(r.reasons).size
        && r.reasons.every(reason => reasons.has(reason))
        && (r.reasons.length > 0 || (r.expected === r.received && r.excluded === 0));
}

/** A later all-account read can certify an older gap only if it covers its entire scope. */
function covers(later: FinanceRefreshReceipt, earlier: FinanceRefreshReceipt) {
    return (later.sourceKey === earlier.sourceKey || Date.parse(later.retrievedAt) > Date.parse(earlier.retrievedAt))
        && later.run.from <= earlier.run.from && later.run.through >= earlier.run.through
        && earlier.accountKeys.every(k => later.accountKeys.includes(k))
        && (earlier.accountKeys.length > 0 || later.sourceKey === earlier.sourceKey);
}
export function updateTransactionReceipts(history: FinanceRefreshReceipt[], candidate: FinanceRefreshReceipt) {
    if (!isFinanceImportGap(candidate.run)) throw new Error("Invalid transaction refresh counts.");
    // An older capture cannot replace a newer proof. A partial run never removes a complete proof.
    const previous = history.find(r => r.sourceKey === candidate.sourceKey);
    if (previous && !candidate.run.added && previous.run.excluded === candidate.run.excluded &&
        JSON.stringify(previous.run.reasons) === JSON.stringify(candidate.run.reasons)) return history;
    const supersedes = (a: FinanceRefreshReceipt, b: FinanceRefreshReceipt) => covers(a, b) && (
        !a.run.reasons.length || (
            b.run.reasons.length > 0 && b.run.reasons.every(reason => a.run.reasons.includes(reason))
        )
    );
    if (history.some(r => r.sourceKey !== candidate.sourceKey && supersedes(r, candidate))) return history;
    const remaining = history.filter(r => r.sourceKey !== candidate.sourceKey && !supersedes(candidate, r));
    return [...remaining, candidate];
}
