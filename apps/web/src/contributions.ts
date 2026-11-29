import { gapsInPeriod, validTransactionGaps } from "./finance-import-coverage";
import type { FinanceImportGap } from "../../worker/src/finance-model";
/** Read-only private projection. No default household goal or beneficiary. */
export type ContributionPayment = { id: string; date: string; amountCents: number };
export type SourcePersonalGoal = {
  basis: "verified-outgoing-transfers";
  status: "complete" | "partial" | "unavailable";
  sentCents: number | null;
  remainingCents: number | null;
  payments: ContributionPayment[];
  warnings: string[];
};
export type InferredContributionPayment = ContributionPayment & {
  attribution: "inferred"; rationale: string; evidenceTransactionIds: string[];
  sourceKey: string; collectedAt: string; bankReceiptConfirmed: false;
};
export type ContributionCard = {
  kind: "rrsp" | "resp"; currency: string; goalCents: number; identifiedCents: number;
  from?: string; deadline: string; attribution: "confirmed" | "unconfirmed";
  beneficiary: string | null; beneficiaryConfirmed: boolean;
  sourcePersonalGoal?: SourcePersonalGoal;
  weeklyPaid: ContributionPayment[]; oneOffPaid: ContributionPayment[];
  unassigned: ContributionPayment[];
  inferredCents?: number | null; inferenceStatus?: "not-configured" | "requires-review" | "source-unavailable" | "available" | "partial-conflict" | "partial-canonical-overlap"; inferredPayments?: InferredContributionPayment[];
  weeklyForecast: { amountCents: number; count: number; totalCents: number; assumption: string } | null;
  warnings: string[];
  sourceAsOf?: string | null; retrievedAt?: string | null;
};
export type ContributionsSnapshot = {
  schema: "familyhub.contributions-ui.v1";
  evaluatedOn: string;
  daysPerMonth: number;
  transactionGaps?: FinanceImportGap[];
  plans: ContributionCard[];
};

export const contributionGaps = (plan: ContributionCard, snapshot: ContributionsSnapshot) =>
  gapsInPeriod(snapshot.transactionGaps, plan.from ?? "", plan.deadline < snapshot.evaluatedOn ? plan.deadline : snapshot.evaluatedOn);

const dayTime = (value: string): number => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
};
const cents = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
function validSourceGoal(plan: ContributionCard, evaluatedOn: string) {
  const goal = plan.sourcePersonalGoal;
  if (goal === undefined) return true;
  if (!goal || goal.basis !== "verified-outgoing-transfers" ||
      !["complete", "partial", "unavailable"].includes(goal.status) || !Array.isArray(goal.payments) ||
      !Array.isArray(goal.warnings) || goal.warnings.some(w => typeof w !== "string")) return false;
  const identities = new Set<string>();
  let total = 0;
  for (const payment of goal.payments) {
    if (!payment || typeof payment.id !== "string" || !payment.id.trim() || identities.has(payment.id) ||
        !Number.isFinite(dayTime(payment.date)) || payment.date > evaluatedOn || payment.date > plan.deadline ||
        (plan.from !== undefined && payment.date < plan.from) || !cents(payment.amountCents) || payment.amountCents === 0) return false;
    identities.add(payment.id);
    total += payment.amountCents;
  }
  if (!Number.isSafeInteger(total)) return false;
  if (goal.status === "complete") {
    return goal.warnings.length === 0 && goal.sentCents === total && goal.remainingCents === Math.max(0, plan.goalCents - total);
  }
  if (goal.remainingCents !== null) return false;
  return goal.status === "partial" ? goal.sentCents === (total || null) : total === 0 && goal.sentCents === null;
}
export function validateContributions(value: unknown): ContributionsSnapshot {
  const s = value as ContributionsSnapshot;
  const bad = () => { throw new Error("Contribution data was invalid. No amounts were used."); };
  if (!s || s.schema !== "familyhub.contributions-ui.v1" || !Number.isFinite(dayTime(s.evaluatedOn)) || !Number.isFinite(s.daysPerMonth) || s.daysPerMonth < 1 || s.daysPerMonth > 366 || !Array.isArray(s.plans) || s.plans.length > 2) return bad();
  const kinds = new Set<string>(), assignedTransfers = new Set<string>();
  if (!validTransactionGaps(s.transactionGaps)) return bad();
  for (const p of s.plans) {
    if (!p || !["rrsp", "resp"].includes(p.kind) || kinds.has(p.kind) || !/^[A-Z]{3}$/.test(p.currency) || !cents(p.goalCents) || p.goalCents <= 0 || !cents(p.identifiedCents) || !Number.isFinite(dayTime(p.deadline)) || !["confirmed", "unconfirmed"].includes(p.attribution) || (p.beneficiary !== null && typeof p.beneficiary !== "string") || typeof p.beneficiaryConfirmed !== "boolean" || !Array.isArray(p.warnings) || p.warnings.some(w => typeof w !== "string")) return bad();
    kinds.add(p.kind);
    if (p.from !== undefined && (!Number.isFinite(dayTime(p.from)) || p.from > p.deadline)) return bad();
    if (!validSourceGoal(p, s.evaluatedOn)) return bad();
    for (const payment of p.sourcePersonalGoal?.payments ?? []) {
      if (assignedTransfers.has(payment.id)) return bad();
      assignedTransfers.add(payment.id);
    }
    if ((p.sourceAsOf != null && !Number.isFinite(Date.parse(p.sourceAsOf))) || (p.retrievedAt != null && !Number.isFinite(Date.parse(p.retrievedAt))) || (p.kind === "resp" && p.beneficiaryConfirmed && !p.beneficiary?.trim())) return bad();
    const ids = new Set<string>();
    for (const list of [p.weeklyPaid, p.oneOffPaid, p.unassigned]) {
      if (!Array.isArray(list)) return bad();
      for (const row of list) {
        if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id) || !Number.isFinite(dayTime(row.date)) || row.date > s.evaluatedOn || !cents(row.amountCents)) return bad();
        ids.add(row.id);
      }
    }
    if (p.weeklyPaid.concat(p.oneOffPaid).reduce((sum, row) => sum + row.amountCents, 0) !== p.identifiedCents) return bad();
    const inferred = p.inferredPayments ?? [];
    if ((p.inferredPayments === undefined) !== (p.inferredCents === undefined) || !Array.isArray(inferred) || (p.inferredCents !== null && !cents(p.inferredCents ?? 0))) return bad();
    if (p.inferenceStatus !== undefined && !["not-configured", "requires-review", "source-unavailable", "available", "partial-conflict", "partial-canonical-overlap"].includes(p.inferenceStatus)) return bad();
    if (p.inferredCents === null && inferred.length > 0) return bad();
    const sourceKeys = new Set<string>();
    for (const row of inferred) {
      if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id) || !Number.isFinite(dayTime(row.date)) || row.date > s.evaluatedOn || !cents(row.amountCents) || row.amountCents === 0 || row.attribution !== "inferred" || row.bankReceiptConfirmed !== false || typeof row.rationale !== "string" || !row.rationale.trim() || row.rationale.length > 2000 || typeof row.sourceKey !== "string" || !/^fsi_[a-f0-9]{64}$/.test(row.sourceKey) || sourceKeys.has(row.sourceKey) || !Number.isFinite(Date.parse(row.collectedAt)) || !Array.isArray(row.evidenceTransactionIds) || row.evidenceTransactionIds.length === 0 || row.evidenceTransactionIds.some(id => typeof id !== "string" || !id) || new Set(row.evidenceTransactionIds).size !== row.evidenceTransactionIds.length) return bad();
      ids.add(row.id); sourceKeys.add(row.sourceKey);
    }
    const inferredTotal = inferred.reduce((sum, row) => sum + row.amountCents, 0);
    if (!cents(inferredTotal) || inferredTotal !== (p.inferredCents ?? 0)) return bad();
    const f = p.weeklyForecast;
    if (f !== null && (p.kind !== "rrsp" || !cents(f?.amountCents) || !cents(f?.count) || !cents(f?.totalCents) || f.totalCents !== f.amountCents * f.count || typeof f.assumption !== "string" || !f.assumption.trim())) return bad();
  }
  if (!s.transactionGaps?.length) return s;
  // Today, Weekly spending and Contributions use the same scoped coverage warning.
  const plans = s.plans.map(plan => contributionGaps(plan, s).length && !plan.warnings.includes("coverage-incomplete")
    ? { ...plan, warnings: [...plan.warnings, "coverage-incomplete"] }
    : plan);
  return { ...s, plans };
}

export function contributionMetrics(plan: ContributionCard, snapshot: Pick<ContributionsSnapshot, "evaluatedOn" | "daysPerMonth">) {
  const remainingDays = Math.max(0, Math.round((dayTime(plan.deadline) - dayTime(snapshot.evaluatedOn)) / 86400000));
  const forecastCents = plan.kind === "rrsp" && remainingDays > 0 ? plan.weeklyForecast?.totalCents ?? 0 : 0;
  const remainingCents = Math.max(0, plan.goalCents - plan.identifiedCents - forecastCents);
  const monthlyCents = remainingDays > 0 ? remainingCents * snapshot.daysPerMonth / remainingDays : null;
  const confirmed = plan.attribution === "confirmed" && (plan.kind !== "resp" || plan.beneficiaryConfirmed);
  const reached = plan.identifiedCents >= plan.goalCents && confirmed;
  return { remainingDays, forecastCents, remainingCents, monthlyCents, reached,
    percent: plan.identifiedCents / plan.goalCents * 100,
    effort: !reached && (monthlyCents === null ? remainingCents > 0 : monthlyCents > 100000),
    months: Math.floor(remainingDays / snapshot.daysPerMonth),
    days: Math.floor(remainingDays % snapshot.daysPerMonth),
  };
}

export const contributionSourceDay = (stamp?: string | null) => {
  const day = stamp?.slice(0, 10);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const time = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : null;
};
export const hasCurrentSourceEvidence = (plan: ContributionCard, evaluatedOn: string) => {
  // Same calendar prefix as the detail display; do not shift the source date by timezone.
  const day = contributionSourceDay(plan.sourceAsOf);
  return day !== null && day <= evaluatedOn;
};
const hasConfirmedAllocation = (plan: ContributionCard) =>
  plan.attribution === "confirmed" && (plan.kind !== "resp" || plan.beneficiaryConfirmed);
const canShowGoalProgress = (plan: ContributionCard, evaluatedOn: string) =>
  Number.isSafeInteger(plan.goalCents) && plan.goalCents > 0
  && hasCurrentSourceEvidence(plan, evaluatedOn)
  && plan.warnings.length === 0
  && hasConfirmedAllocation(plan);

// These warnings describe missing coverage or observations already excluded from the reported amount.
// Do not infer an identified ratio from an unverified account, misdated source, or unknown warning.
const identifiedOnlyWarnings = new Set([
  "source-freshness-unverified", "coverage-unverified", "coverage-incomplete", "source-not-current",
  "pending-excluded", "excluded-observations", "source-limitations",
]);
const canShowIdentifiedRatio = (plan: ContributionCard, evaluatedOn: string) =>
  plan.identifiedCents > 0 && hasConfirmedAllocation(plan)
  && (plan.sourceAsOf == null || hasCurrentSourceEvidence(plan, evaluatedOn))
  && plan.warnings.every(warning => identifiedOnlyWarnings.has(warning));

const percentNumber = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 2 });
export const formatContributionPercent = (percent: number) => {
  if (percent > 0 && percent < 0.01) return "< 0.01%";
  if (percent < 100 && percent >= 99.995) return "< 100%";
  if (percent > 100 && percent < 100.005) return "> 100%";
  return percentNumber.format(percent) + "%";
};
export type GoalEvidence = "confirmed" | "identified" | "unknown";

/** This describes the received contribution evidence, independently of forecasts and inferred transfers. */
export function contributionGoalEvidence(plan: ContributionCard, evaluatedOn: string): GoalEvidence {
  if (canShowGoalProgress(plan, evaluatedOn)) return "confirmed";
  return canShowIdentifiedRatio(plan, evaluatedOn) ? "identified" : "unknown";
}
