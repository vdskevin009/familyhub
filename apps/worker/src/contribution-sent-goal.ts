import { createHash } from "node:crypto";
import { sourceExpenseKey } from "./finance-source-expenses-store.js";
import type { ContributionDisplayPlan } from "./contributions-view.js";
import { contributionTransferReference, type ReviewedGoalDebits } from "./contribution-inference.js";
import type { FinanceState, FinanceTransaction } from "./finance-model.js";
import { sourceGoalCoverage, sourceReversals, describesReversal, contradictedSourceTransactions, type ContributionSourceEvidence } from "./contribution-source-coverage.js";


export type SentGoalPolicy = {
    planId: string; kind: "resp" | "rrsp"; ownerId: string; beneficiaryId: string; planIdentitySha256: string; beneficiaryEvidenceSha256: string;
    sources: { accountId: string; identityFingerprint: string; itemId: string; providerAccountId: string; ownershipEvidenceSha256: string }[];
    transfers: { id: string; outcome: "sent" | "reversed" | "cancelled" | "unassigned"; evidenceSha256: string }[];
    references: { accountId: string; reference: string; evidenceSha256: string }[];
};
type Warning = "source-unavailable" | "beneficiary-unverified" | "source-account-unverified" |
    "coverage-incomplete" | "attribution-incomplete" | "transfer-status-unverified" | "duplicate-ambiguous";
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const id = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v.length <= 512;
const unique = (ids:string[]) => ids.length === new Set(ids).size;
const accountScope = (source: SentGoalPolicy["sources"][number]) =>
    sourceExpenseKey("account", source.itemId, source.providerAccountId);
const occurrenceKey = (t: FinanceTransaction) => JSON.stringify([t.accountId, t.fingerprint, t.occurrence]);
const reversalGroup = (t: FinanceTransaction) => JSON.stringify([t.accountId,t.currency,Math.abs(t.outflowCents)]);
export const sentGoalPlanIdentity = (plan: ContributionDisplayPlan) => createHash("sha256").update(JSON.stringify([
    plan.id, plan.kind, plan.sourceOwnerId, plan.beneficiaryId, plan.beneficiaryName ?? null,
])).digest("hex");

function validPolicy(p: SentGoalPolicy): boolean {
    return id(p.ownerId) && id(p.beneficiaryId) && sha(p.beneficiaryEvidenceSha256) && sha(p.planIdentitySha256)
        && Array.isArray(p.sources) && p.sources.length > 0 && p.sources.length <= 100
        && p.sources.every(s => s && id(s.accountId) && id(s.identityFingerprint) && id(s.itemId) &&
            id(s.providerAccountId) && sha(s.ownershipEvidenceSha256))
        && unique(p.sources.map(s => s.accountId)) && unique(p.sources.map(accountScope))
        && Array.isArray(p.transfers) && p.transfers.length <= 30000
        && p.transfers.every(t => t && id(t.id) && ["sent","reversed","cancelled","unassigned"].includes(t.outcome) && sha(t.evidenceSha256))
        && unique(p.transfers.map(t => t.id))
        && Array.isArray(p.references) && p.references.length <= 100
        && p.references.every(r => r && p.sources.some(s => s.accountId === r.accountId) &&
            typeof r.reference === "string" && /^[A-Z0-9]{4,32}$/.test(r.reference) && sha(r.evidenceSha256));
}

function belongsToPlan(p: SentGoalPolicy, plan: ContributionDisplayPlan) {
    return p.kind === plan.kind && p.planIdentitySha256 === sentGoalPlanIdentity(plan)
        && p.ownerId === plan.sourceOwnerId && p.beneficiaryId === plan.beneficiaryId
        && (plan.kind !== "rrsp" || p.ownerId === p.beneficiaryId);
}

/** Only the originating debit can enter this personal goal. Its private source policy is independent
 * of the bank destination account, legacy inference, tax eligibility and receipt of the funds. */
export function sourcePersonalGoal(state: FinanceState, plan: ContributionDisplayPlan, p: SentGoalPolicy | undefined,
    policies: SentGoalPolicy[], plans: ContributionDisplayPlan[], today: string, reviewedGoals: ReviewedGoalDebits, evidence?: ContributionSourceEvidence) {
    const payments: {id:string;date:string;amountCents:number}[] = [];
    const warnings = new Set<Warning>();
    const end = today < plan.through ? today : plan.through;
    const result = (status: "complete" | "partial" | "unavailable") => {
        const total = payments.reduce((sum, r) => sum + r.amountCents, 0);
        if (!Number.isSafeInteger(total)) throw Error("Unsafe source goal total.");
        return { basis: "verified-outgoing-transfers" as const, status,
            sentCents: payments.length || status === "complete" ? total : null,
            remainingCents: status === "complete" ? Math.max(0, plan.personalGoalCents - total) : null,
            payments, warnings: [...warnings].sort() };
    };
    const reviewed = reviewedGoals.get(plan.id);
    if (!p && !reviewed) {
        warnings.add("source-account-unverified"); warnings.add("beneficiary-unverified");
        return result("unavailable");
    }
    if (p && (!validPolicy(p) || policies.filter(other => other.planId === plan.id).length !== 1 || !belongsToPlan(p,plan))) {
        warnings.add("beneficiary-unverified"); return result("unavailable");
    }
    const data = state.data;
    if (!data) { warnings.add("source-unavailable"); return result("unavailable"); }
    const accounts = new Set(reviewed?.sources.keys());
    const otherPolicies = policies.filter(other => other !== p && validPolicy(other));
    for (const source of p?.sources ?? []) {
        const saved = data.accounts.find(a => a.id === source.accountId);
        const ownerConflict = otherPolicies.some(other => other.ownerId !== p!.ownerId &&
            other.sources.some(s => s.accountId === source.accountId && s.identityFingerprint === source.identityFingerprint));
        if (!ownerConflict && plan.debitAccounts.includes(source.accountId) && saved?.identity === source.identityFingerprint &&
            saved.currency === plan.currency) accounts.add(source.accountId);
        else { accounts.delete(source.accountId); warnings.add("source-account-unverified"); }
    }
    if (!accounts.size) return result("unavailable");
    if (accounts.size !== plan.debitAccounts.length) warnings.add("source-account-unverified");
    const sources = new Map(reviewed?.sources);
    for (const source of p?.sources ?? []) {
        const key = accountScope(source);
        if (sources.has(source.accountId) && sources.get(source.accountId) !== key) {
            accounts.delete(source.accountId);
            warnings.add("source-account-unverified");
        } else sources.set(source.accountId, key);
    }
    const scopedSources = Array.from(sources, ([accountId, sourceKey]) => ({ accountId, sourceKey }))
        .filter(s => accounts.has(s.accountId));
    if (!sourceGoalCoverage(state, scopedSources, plan.from, end, evidence)) warnings.add("coverage-incomplete");
    if ((plan.unassignedSourceObservations ?? []).some(r => r.date >= plan.from && r.date <= end)) warnings.add("attribution-incomplete");
    const attestations = new Map((p?.transfers ?? []).map(t => [t.id, t]));
    // Pre-index reviewed identities. Scanning every plan's full list for every bank row is quadratic.
    const otherAllocations = otherPolicies.flatMap(other => {
        const target = plans.find(candidate=>candidate.id===other.planId);
        if(!target || !belongsToPlan(other,target))return [];
        return [{target, policy:other, ids:new Map(other.transfers.map(t=>[t.id,t.outcome])),
            accounts:new Set(other.sources.filter(s=>target.debitAccounts.includes(s.accountId) &&
                data.accounts.some(a=>a.id===s.accountId && a.identity===s.identityFingerprint && a.currency===target.currency)).map(s=>s.accountId))}];
    });
    const occurrences = new Map<string, number>(), byId = new Map<string, FinanceTransaction>();
    const possibleReversals = sourceReversals(scopedSources, today, evidence);
    const contradicted = contradictedSourceTransactions(state, scopedSources, today, evidence);
    for (const t of data.transactions) {
        const key = occurrenceKey(t);
        occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
        byId.set(t.id,t);
        // A return explicitly described on the source account can make an earlier like-valued
        // debit uncertain. Similar amounts alone never establish a reversal or an allocation.
        if (accounts.has(t.accountId) && t.outflowCents<0 && t.date<=today && ["posted","pending"].includes(t.status)
            && [t.description,...t.hints].some(describesReversal)) {
            const group=reversalGroup(t), previous=possibleReversals.get(group);
            if(!previous || t.date>previous)possibleReversals.set(group,t.date);
        }
    }
    const legacy = new Set(p && plan.attribution === "confirmed" ? plan.verifiedTransferTransactionIds ?? [] : []);
    const expected = new Set([...legacy,...(p?.transfers ?? []).filter(t=>t.outcome==="sent").map(t=>t.id)]);
    for (const key of expected) {
        const t=byId.get(key);
        if (!t) { warnings.add("coverage-incomplete"); continue; }
        if(t.date<plan.from || t.date>end || ["reversed","cancelled"].includes(attestations.get(key)?.outcome ?? ""))continue;
        if(!accounts.has(t.accountId) || t.status!=="posted" || t.outflowCents<=0 || t.currency!==plan.currency) warnings.add("transfer-status-unverified");
    }
    if (!p?.references.length && !p?.transfers.length && !legacy.size && !reviewed) warnings.add("attribution-incomplete");
    const linkedIds = new Set(Object.values(evidence?.bindings.transactions ?? {}));
    function references(policy: SentGoalPolicy, row: FinanceTransaction, canonicalRef: string | null) {
        if (!linkedIds.has(row.id)) {
            return canonicalRef !== null && policy.references.some(r => r.accountId === row.accountId && r.reference === canonicalRef);
        }
        const original = evidence?.canonicalReviewedReferences?.[row.id];
        if (!original?.reference || (canonicalRef !== null && canonicalRef !== original.reference)) return false;
        return policy.sources.some(s => s.accountId === row.accountId && accountScope(s) === original.sourceAccountKey)
            && policy.references.some(r => r.accountId === row.accountId && r.reference === original.reference);
    }
    for (const t of data.transactions) {
        if (!accounts.has(t.accountId) || t.date < plan.from || t.date > end || t.outflowCents <= 0 || t.status !== "posted") continue;
        const attest = attestations.get(t.id), ref = contributionTransferReference(t.description);
        if (attest?.outcome === "reversed" || attest?.outcome === "cancelled") continue;
        if (attest?.outcome === "unassigned") { warnings.add("attribution-incomplete"); continue; }
        const others=otherAllocations.filter(other=>other.accounts.has(t.accountId) && other.target.from<=t.date && other.target.through>=t.date);
        const reviewedElsewhere = plans.some(other => other.id!==plan.id && other.from<=t.date && other.through>=t.date &&
            reviewedGoals.get(other.id)?.ids.has(t.id));
        if (!attest && !legacy.has(t.id) && !reviewed?.ids.has(t.id) && !(p && references(p, t, ref))) {
            const resolvedElsewhere = reviewedElsewhere || others.some(other => other.ids.has(t.id) ?
                other.ids.get(t.id)!=="unassigned" : references(other.policy,t,ref));
            if (!resolvedElsewhere && (plan.unassignedTransferDescriptions?.includes(t.description)
                || plan.exactTransferDescriptions.includes(t.description) || plan.verifiedTransferTransactionIds?.includes(t.id)
                || ["transfer","investment"].includes(state.decisions[t.id]?.nature)
                || ref || /\b(?:transfer|virement)\b/i.test(t.description))) warnings.add("attribution-incomplete");
            continue;
        }
        if (reviewedElsewhere || others.some(other => other.ids.has(t.id) || references(other.policy, t, ref))
            || plans.some(other => other.id !== plan.id && other.debitAccounts.includes(t.accountId) && other.currency === t.currency
                && other.from <= t.date && other.through >= t.date && (other.verifiedTransferTransactionIds?.includes(t.id)
                    || other.attribution === "confirmed" && other.exactTransferDescriptions.includes(t.description)))) {
            warnings.add("attribution-incomplete"); continue;
        }
        if (t.currency !== plan.currency || !Number.isSafeInteger(t.outflowCents) || !t.sources.length || !t.fingerprint) {
            warnings.add("transfer-status-unverified"); continue;
        }
        const potentialReturn=possibleReversals.get(reversalGroup(t));
        if (contradicted.has(t.id) || (potentialReturn && potentialReturn>=t.date)) { warnings.add("transfer-status-unverified"); continue; }
        if (t.duplicateCandidate || occurrences.get(occurrenceKey(t)) !== 1) { warnings.add("duplicate-ambiguous"); continue; }
        const decision = state.decisions[t.id];
        if (decision && !["transfer", "investment"].includes(decision.nature)) { warnings.add("transfer-status-unverified"); continue; }
        payments.push({id:t.id, date:t.date, amountCents:t.outflowCents});
    }
    payments.sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    return result(warnings.size ? "partial" : "complete");
}
