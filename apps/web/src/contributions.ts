import { gapsInPeriod, validTransactionGaps } from "./finance-import-coverage";
import type { FinanceImportGap } from "../../worker/src/finance-model";

export type ContributionPayment = { id: string; date: string; amountCents: number };
export type SourcePersonalGoal = {
  basis: "verified-outgoing-transfers";
  status: "complete" | "partial" | "unavailable";
  sentCents: number | null;
  remainingCents: number | null;
  payments: ContributionPayment[];
  warnings: string[];
};
export type ContributionCard = {
  kind: "rrsp" | "resp" | "tfsa"; currency: string; goalCents: number;
  from?: string; deadline: string; beneficiary: string | null;
  sourcePersonalGoal: SourcePersonalGoal;
  weeklyForecast: { amountCents: number; count: number; totalCents: number; assumption: string } | null;
};
export type ContributionsSnapshot = {
  evaluatedOn: string;
  transactionGaps?: FinanceImportGap[];
  plans: ContributionCard[];
  tfsaTransfers?: TransferSummary;
  tfsaGoal?: ContributionCard;
  unallocatedTransfers?: (TransferSummary & { kind: ContributionCard["kind"] })[];
};
export type TransferSummary = { from: string; through: string; currency: "CAD"; sourcePersonalGoal: SourcePersonalGoal };

const validDay = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};
const cents = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
function invalid(): never { throw new Error("Contribution data was invalid. No amounts were used."); }

function readSourceGoal(goal: unknown, from: string | undefined, through: string, target: number | null, assigned: Set<string>): SourcePersonalGoal {
  // Preserve the plan even when the worker cannot attest its owner-classified projection.
  if (goal === undefined) return { basis: "verified-outgoing-transfers", status: "unavailable", sentCents: null,
    remainingCents: null, payments: [], warnings: ["sending-evidence-unavailable"] };
  if (!record(goal) || goal.basis !== "verified-outgoing-transfers" ||
      (goal.status !== "complete" && goal.status !== "partial" && goal.status !== "unavailable") ||
      !Array.isArray(goal.payments) || !Array.isArray(goal.warnings) || !goal.warnings.every((w): w is string => typeof w === "string")) return invalid();
  const payments: ContributionPayment[] = [];
  let total = 0;
  for (const row of goal.payments) {
    if (!record(row) || typeof row.id !== "string" || !row.id.trim() || assigned.has(row.id) ||
        !validDay(row.date) || row.date > through || (from !== undefined && row.date < from) ||
        !cents(row.amountCents) || row.amountCents === 0) return invalid();
    assigned.add(row.id);
    total += row.amountCents;
    payments.push({ id: row.id, date: row.date, amountCents: row.amountCents });
  }
  if (!Number.isSafeInteger(total) || (goal.status === "unavailable" && payments.length)) return invalid();
  const complete = goal.status === "complete";
  const sentCents = payments.length || complete ? total : null;
  const remainingCents = complete && target !== null ? Math.max(0, target - total) : null;
  if (goal.sentCents !== sentCents || goal.remainingCents !== remainingCents || (complete && goal.warnings.length)) return invalid();
  return { basis: goal.basis, status: goal.status, sentCents, remainingCents, payments, warnings: goal.warnings };
}

// The weekly schedule is a plan assumption, independent of the transactions used for progress.
function readWeeklyForecast(value: unknown, kind: ContributionCard["kind"]): ContributionCard["weeklyForecast"] {
  if (value == null) return null;
  if (!record(value) || kind !== "rrsp" || !cents(value.amountCents) || !cents(value.remainingOccurrences) ||
      !cents(value.futureCents) || value.futureCents !== value.amountCents * value.remainingOccurrences ||
      typeof value.assumption !== "string" || !value.assumption.trim()) return invalid();
  return { amountCents: value.amountCents, count: value.remainingOccurrences, totalCents: value.futureCents, assumption: value.assumption };
}

/** Read only personal-goal fields. The register and inferred allocations have a separate contract. */
export function validateContributions(raw: unknown): ContributionsSnapshot {
  if (!record(raw) || raw.schema !== 1 || !validDay(raw.evaluatedOn) || !Array.isArray(raw.plans) ||
      raw.plans.length > 2 || !validTransactionGaps(raw.transactionGaps)) return invalid();
  const evaluatedOn = raw.evaluatedOn;
  const ownerRules = raw.goalProjection === "owner-classified-outgoing-v1";
  const kinds = new Set<string>(), assigned = new Set<string>();
  const plans = raw.plans.map((p: unknown): ContributionCard => {
    if (!record(p) || (p.kind !== "rrsp" && p.kind !== "resp") || kinds.has(p.kind) || p.currency !== "CAD" ||
        !cents(p.personalGoalCents) || p.personalGoalCents === 0 || !validDay(p.deadline) ||
        (p.from !== undefined && (!validDay(p.from) || p.from > p.deadline)) ||
        (p.beneficiaryName != null && typeof p.beneficiaryName !== "string")) return invalid();
    kinds.add(p.kind);
    return { kind: p.kind, currency: p.currency, goalCents: p.personalGoalCents, from: p.from, deadline: p.deadline,
      beneficiary: p.beneficiaryName ?? null,
      sourcePersonalGoal: readSourceGoal(ownerRules ? p.sourcePersonalGoal : undefined, p.from,
        evaluatedOn < p.deadline ? evaluatedOn : p.deadline, p.personalGoalCents, assigned),
      weeklyForecast: readWeeklyForecast(p.weeklyProjection, p.kind) };
  });
  const result: ContributionsSnapshot = { evaluatedOn, plans, transactionGaps: raw.transactionGaps };
  function readSummary(value: unknown): TransferSummary {
    const yearStart = evaluatedOn.slice(0, 4) + "-01-01";
    if (!record(value) || value.currency !== "CAD" || value.from !== yearStart || value.through !== evaluatedOn) return invalid();
    return { from: yearStart, through: evaluatedOn, currency: "CAD",
      sourcePersonalGoal: readSourceGoal(value.sourcePersonalGoal, yearStart, evaluatedOn, null, assigned) };
  }
  if (ownerRules && raw.tfsaTransfers != null) {
    const tfsa = readSummary(raw.tfsaTransfers);
    result.tfsaTransfers = tfsa;
    const target = raw.tfsaPersonalGoalCents;
    if (cents(target) && target > 0) {
      const goal = tfsa.sourcePersonalGoal;
      result.tfsaGoal = { kind:"tfsa", currency:tfsa.currency, goalCents:target, from:tfsa.from, deadline:evaluatedOn.slice(0,4)+"-12-31", beneficiary:null, weeklyForecast:null,
        sourcePersonalGoal:{...goal,remainingCents:goal.status === "complete" && goal.sentCents !== null ? Math.max(0,target-goal.sentCents) : null} };
    }
  }
  if (ownerRules && raw.unallocatedTransfers != null) {
    if (!Array.isArray(raw.unallocatedTransfers) || raw.unallocatedTransfers.length > 2) return invalid();
    const summaryKinds = new Set<string>();
    result.unallocatedTransfers = raw.unallocatedTransfers.map((value: unknown) => {
      if (!record(value) || (value.kind !== "rrsp" && value.kind !== "resp") || summaryKinds.has(value.kind)) return invalid();
      summaryKinds.add(value.kind);
      const summary = readSummary(value);
      if (!summary.sourcePersonalGoal.payments.length) return invalid();
      return { ...summary, kind: value.kind };
    });
  }
  return result;
}

export function contributionGaps(plan: ContributionCard, snapshot: ContributionsSnapshot) {
  return gapsInPeriod(snapshot.transactionGaps, plan.from ?? "", plan.deadline < snapshot.evaluatedOn ? plan.deadline : snapshot.evaluatedOn);
}

const percentNumber = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 2 });
export const formatContributionPercent = (percent: number) => {
  if (percent > 0 && percent < 0.01) return "< 0.01%";
  if (percent < 100 && percent >= 99.995) return "< 100%";
  if (percent > 100 && percent < 100.005) return "> 100%";
  return percentNumber.format(percent) + "%";
};
export const transferWarning = (code: string) => ({
  "source-unavailable": "The source transactions are unavailable.",
  "sending-evidence-unavailable": "This PC has not supplied transfers verified under your goal rules.",
  "owner-rules-unavailable": "Your goal rules are unavailable. Check the saved transfer rules on your paired PC.",
  "source-account-unverified": "Check which sending account is assigned to this goal on your paired PC.",
  "beneficiary-unverified": "Check the beneficiary assigned to this goal on your paired PC.",
  "pending-excluded": "A matching transfer is pending. Only posted transfers count.",
  "coverage-incomplete": "The source history is incomplete for this period.",
  "attribution-incomplete": "Some transfers could not be attributed to this goal.",
  "transfer-status-unverified": "Transfers with an unresolved status were excluded.",
  "duplicate-ambiguous": "Possible duplicate transfers were excluded.",
}[code] ?? "Some source records need review.");
