import { reviewRows, savingsForPeriod, type ReviewRow } from "./finance-review";
import { classifiedRows, summarizeSpending, type FinanceState } from "../../worker/src/finance-model";
import { localToday } from "./finance-trends";
import { gapsInPeriod } from "./finance-import-coverage";
import type { reconcileFinanceRegister, RegisterObservation } from "./finance-register";

export const weeklySpendingHref = "?view=finances&tab=weekly";

type Register = ReturnType<typeof reconcileFinanceRegister>;
type Options = { accountId?: string; currency?: string; today?: string; register?: Register; sourcesUnavailable?: boolean; prepared?: ReviewRow[] };
const dayLength = 86_400_000;

function day(value: string | undefined) {
  const iso = value?.slice(0, 10);
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const timestamp = Date.parse(iso + "T12:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === iso ? iso : null;
}
const shiftDay = (date: string, offset: number) =>
  new Date(Date.parse(date + "T12:00:00Z") + offset * dayLength).toISOString().slice(0, 10);

export function weeklySpending(state: FinanceState, { accountId = "", currency = "CAD", today = localToday(), register, sourcesUnavailable = false, prepared }: Options = {}) {
  const data = state.data;
  const start = day(data?.scope.from), end = day(data?.scope.to), collected = day(data?.collectedOn), current = day(today);
  const through = end && collected && current ? [end, collected, current].sort()[0] : null;
  const accountName = accountId ? data?.accounts.find(a => a.id === accountId)?.name ?? "Selected account" : "All accounts";
  const weeks: SpendingWeek[] = [];
  if (!data || !start || !through || start > through) return { weeks, currency, accountName, through, collected };

  // Classify once. Reconciliation can corroborate these ledger rows but never adds a second copy.
  const savingsRows = prepared ?? reviewRows(state, null);
  const rows = prepared ?? classifiedRows(state);
  const total = summarizeSpending(state, shiftDay(through, -27), through, accountId, currency, rows);
  const observed = new Set(total.included.map(row => row.accountId));
  const accounts = accountId ? data.accounts.filter(a => a.id === accountId) :
    data.accounts.filter(a => (a.currency === currency && ["bank", "credit-card"].includes(a.type)) || observed.has(a.id));
  const pending = data.transactions.filter(r => r.status === "pending" && r.currency === currency && (!accountId || accountId === r.accountId));
  const matchesSource = (observation: RegisterObservation, from: string, to: string) => {
    const r = observation.row;
    return r.date >= from && r.date <= to && r.currency === currency &&
      (!accountId || register?.accountBindings[r.accountSourceKey] === accountId || "source:" + r.accountSourceKey === accountId);
  };
  for (let index = 0; index < 4; index++) {
    const to = shiftDay(through, (index - 3) * 7), from = shiftDay(to, -6);
    const included = total.included.filter(r => r.date >= from && r.date <= to && r.date >= start);
    const coverage = data.coverage ?? [];
    const bounded = start <= from && accounts.length > 0 && !gapsInPeriod(state.transactionGaps, from, to).length && accounts.every(a =>
      coverage.some(c => c.accountId === a.id && c.earliest && c.latest && c.earliest <= from && c.latest >= to && !c.warning));
    const unresolved = register?.unresolved.filter(item => item.observations.some(o => matchesSource(o, from, to))).length ?? 0;
    const hasPending = pending.some(r => r.date >= from && r.date <= to) || Boolean(register?.pending.some(obs => obs.some(o => matchesSource(o, from, to))));
    const needsReview = total.rows.some(r => r.date >= from && r.date <= to && r.nature === "review");
    const cents = included.length ? included.reduce((sum, r) => sum + r.outflowCents, 0) : null;
    const limited = !bounded || unresolved > 0 || hasPending || needsReview || sourcesUnavailable;
    const observedAccounts = [...new Set(included.map(r => r.accountId))].sort();
    const previous = weeks.at(-1);
    const sameAccounts = previous && previous.observedAccounts.length === observedAccounts.length &&
      previous.observedAccounts.every((id, n) => id === observedAccounts[n]);
    const delta = previous && sameAccounts && !limited && !previous.limited && previous.cents !== null && cents !== null ? cents - previous.cents : null;
    weeks.push({ from, to, savingsCents: savingsForPeriod(savingsRows, from > start ? from : start, to, accountId, currency), cents, delta, limited, bounded, unresolved, hasPending, needsReview, sourcesUnavailable, observedAccounts,
      included });
  }
  return { weeks, currency, accountName, through, collected };
}

export type SpendingWeek = {
  from: string; to: string; savingsCents?: number | null; cents: number | null; delta: number | null; limited: boolean; bounded: boolean;
  unresolved: number; hasPending: boolean; needsReview: boolean; sourcesUnavailable: boolean;
  observedAccounts: string[]; included: ReturnType<typeof classifiedRows>;
};
export type WeeklySpendingModel = ReturnType<typeof weeklySpending>;
