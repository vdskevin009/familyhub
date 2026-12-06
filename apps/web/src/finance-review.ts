import { classifiedRows, expenseCategories, type FinanceState, type ExpenseCategory } from "../../worker/src/finance-model";
import type { ContributionsSnapshot } from "./contributions";

export type FinanceRow = ReturnType<typeof classifiedRows>[number];

// This projection never changes the transaction register or its saved decisions.
export type SavingKind = "rrsp" | "tfsa" | "resp" | "other";
export function reviewRows(state: FinanceState, goals: ContributionsSnapshot | null) {
  const payments = new Map<string, {date: string; amountCents: number; currency: string; kind: SavingKind}>();
  for (const plan of [...(goals?.plans ?? []), ...(goals?.tfsaGoal ? [goals.tfsaGoal] : goals?.tfsaTransfers ? [{...goals.tfsaTransfers,kind:"tfsa" as const}] : []), ...(goals?.unallocatedTransfers ?? [])]) {
    for (const payment of plan.sourcePersonalGoal.payments)
      payments.set(payment.id, {...payment, currency: plan.currency, kind:plan.kind});
  }
  const bank = new Set(state.data?.accounts.filter(a => ["bank","depository"].includes(a.type)).map(a => a.id));
  return classifiedRows(state).map(row => {
    const payment = payments.get(row.id);
    const paired = payment && payment.currency === row.currency && payment.date === row.date && payment.amountCents === row.outflowCents;
    const savingsDecision = row.reviewed && row.category === "savings-investments" &&
      (row.nature === "investment" || row.nature === "transfer") && bank.has(row.accountId);
    if (row.status === "posted" && row.outflowCents > 0 && !row.duplicateCandidate &&
        (savingsDecision || (paired && (!row.reviewed || row.nature === "transfer" || row.nature === "investment")))) {
      return {...row, category: "savings-investments" as const, nature: "transfer" as const, identifiedSaving: true, savingKind:paired ? payment.kind : "other" as const};
    }
    if (row.nature === "refund" && !row.reviewed) return {...row, nature: "review" as const, identifiedSaving: false, savingKind:"other" as const};
    return {...row, identifiedSaving: false, savingKind:"other" as const};
  });
}

export type ReviewRow = ReturnType<typeof reviewRows>[number];
export function savingsComposition(rows: ReviewRow[], from: string, to: string, account: string, currency: string) {
  const seen = new Set<string>();
  const parts: Record<SavingKind,number> = {tfsa:0, rrsp:0, resp:0, other:0};
  let cents = 0;
  for (const row of rows) {
    if (!row.identifiedSaving || row.date < from || row.date > to || row.currency !== currency ||
        (account && row.accountId !== account) || seen.has(row.id)) continue;
    seen.add(row.id);
    cents += row.outflowCents;
    parts[row.savingKind] += row.outflowCents;
  }
  return {total:seen.size ? cents : null, parts};
}

export function savingsForPeriod(...scope: Parameters<typeof savingsComposition>) { return savingsComposition(...scope).total; }

const groups: Partial<Record<ExpenseCategory,string>> = {
  groceries: "Food", restaurants: "Food", housing: "Home & Bills", mortgage: "Home & Bills",
  utilities: "Home & Bills", communications: "Home & Bills", transport: "Transport",
  childcare: "Family & Health", children: "Family & Health",
  health: "Family & Health", pets: "Family & Health", household: "Shopping & Leisure",
  clothing: "Shopping & Leisure", recreation: "Shopping & Leisure", travel: "Travel",
  fees: "Services & Other", subscriptions: "Services & Other", other: "Services & Other",
  exceptional: "Needs review", "savings-investments": "Needs review",
};
const sourceGroups: Record<string, string> = {
  housing: "Home & Bills", bills_utilities: "Home & Bills", groceries: "Food", dining_drinks: "Food",
  transportation: "Transport", family_kids: "Family & Health", education: "Family & Health",
  health_wellness: "Family & Health", pets: "Family & Health", shopping: "Shopping & Leisure",
  entertainment: "Shopping & Leisure", gifts_donations: "Shopping & Leisure", travel: "Travel",
  services: "Services & Other", financial_fees: "Services & Other", other_category: "Services & Other",
};
export function categoryDisplayGroup(category: ExpenseCategory) {
  return groups[category] ?? (category.endsWith("-school") ? "Family & Health" : "Needs review");
}

export function expenseGroup(row: FinanceRow, source?: {primary: string | null; confidence: string | null}) {
  if (row.nature === "review" || row.duplicateCandidate) return "Needs review";
  if (!row.reviewed && source) return ["HIGH","VERY_HIGH","MEDIUM"].includes(source.confidence ?? "")
    ? sourceGroups[source.primary?.toLowerCase() ?? ""] ?? "Needs review" : "Needs review";
  if (row.category === "other" && !row.reviewed) return "Needs review";
  return categoryDisplayGroup(row.category);
}

export function categoryDetailLabel(category: ExpenseCategory) {
  if (category === "restaurants") return "Dining Out";
  if (category === "childcare" || category === "children") return "Family";
  return expenseCategories[category];
}
