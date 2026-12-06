import { reviewRows, savingsComposition, type ReviewRow } from "./finance-review";
import { classifiedRows, summarizeSpending, type FinanceState } from "../../worker/src/finance-model";

import { gapsInPeriod } from "./finance-import-coverage";
import type { reconcileFinanceRegister, RegisterObservation } from "./finance-register";

export const weeklySpendingHref = "?view=finances&tab=weekly";

type Register = ReturnType<typeof reconcileFinanceRegister>;
type Options = { accountId?: string; currency?: string; today?: string; throughMonth?: string; register?: Register; sourcesUnavailable?: boolean; prepared?: ReviewRow[] };
const dayLength = 86_400_000;

function day(value: string | undefined) {
  const iso = typeof value === "string" ? value.slice(0, 10) : null;
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const timestamp = Date.parse(iso + "T12:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === iso ? iso : null;
}
const shiftDay = (date: string, offset: number) =>
  new Date(Date.parse(date + "T12:00:00Z") + offset * dayLength).toISOString().slice(0, 10);

const vancouverDate = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Vancouver",year:"numeric",month:"2-digit",day:"2-digit"});
// B.C.'s final spring transition. Older browser ICU data still falls back in November.
// https://news.gov.bc.ca/releases/2026AG0013-000209
const permanentPacificTime = Date.UTC(2026, 2, 8, 10);
export function weeklyToday(now = new Date()) {
  if (now.getTime() >= permanentPacificTime) {
    return new Date(now.getTime() - 7 * 3_600_000).toISOString().slice(0, 10);
  }
  return vancouverDate.format(now);
}
type LedgerRow = NonNullable<FinanceState["data"]>["transactions"][number];

function nativePlaidRow(row: LedgerRow) {
  const [source] = row.sources;
  return /^plaid:[a-f0-9]{64}$/.test(row.id) && row.fingerprint === row.id.slice(6) &&
    row.occurrence === 1 && row.sources.length === 1 && source.name === "Plaid Transactions" &&
    typeof source.sha256 === "string" && /^[a-f0-9]{64}$/.test(source.sha256) &&
    Number.isSafeInteger(source.page) && Number(source.page) > 0 &&
    Number.isSafeInteger(source.record) && Number(source.record) > 0;
}

export function weeklyPeriod(state: FinanceState, accountId="", currency="CAD", today=weeklyToday()) {
  const data=state.data, current=day(today);
  const legacyStart=day(data?.scope.from), end=day(data?.scope.to), collected=day(data?.collectedOn);
  const upper=end && collected && current ? [end,collected,current].sort()[0] : null;
  const legacyEnd=legacyStart && upper && legacyStart<=upper ? upper : null;
  let from=legacyEnd ? legacyStart : null, through=legacyEnd;
  const candidates=Array.isArray(state.weeklyPlaidWindows) ? state.weeklyPlaidWindows : [];
  const windows=candidates.filter(w=>w && typeof w.from==="string" && typeof w.through==="string" && w.currency===currency && (!accountId || w.accountId===accountId) &&
    data?.accounts.some(a=>a.id===w.accountId && a.currency===currency) &&
    day(w.from)===w.from && day(w.through)===w.through && w.from<=w.through && current && w.from<=current);
  function include(first:string,last:string) {
    if(!from || first<from) from=first;
    if(!through || last>through) through=last;
  }
  if (current && data) {
    for (const w of windows) include(w.from,w.through<current?w.through:current);
    for (const row of data.transactions) {
      if (row.status!=="posted" || row.currency!==currency || (accountId && row.accountId!==accountId) ||
          state.decisions[row.id]?.nature==="duplicate" || !nativePlaidRow(row) || !day(row.date) || row.date>current) continue;
      include(row.date,row.date);
    }
  }
  return {from,through,legacyStart,legacyEnd,collected,windows};
}

export function weeklySpending(state: FinanceState, { accountId = "", currency = "CAD", today = weeklyToday(), throughMonth, register, sourcesUnavailable = false, prepared }: Options = {}) {
  const data = state.data;
  const {from:start,through:lastRecorded,collected,legacyStart,legacyEnd,windows} = weeklyPeriod(state,accountId,currency,today);
  // An explicitly selected empty archive month must keep its own dates and unknown totals.
  const through = lastRecorded && throughMonth === today.slice(0,7) && lastRecorded.slice(0,7) < throughMonth
    ? today : lastRecorded;
  const accountName = accountId ? data?.accounts.find(a => a.id === accountId)?.name ?? "Selected account" : "All accounts";
  const weeks: SpendingWeek[] = [];
  if (!data || !start || !through) return {weeks,currency,accountName,through,collected};

  // Keep each row inside its own stream. An extended Plaid display range cannot
  // admit out-of-scope legacy rows or make unobserved days complete.
  const inRange=(r:LedgerRow)=>nativePlaidRow(r) || Boolean(legacyStart && legacyEnd && r.date>=legacyStart && r.date<=legacyEnd);
  const rows=(prepared ?? reviewRows(state,null)).filter(inRange);
  const total=summarizeSpending(state,shiftDay(through,-27),through,accountId,currency,rows);
  const plaidAccounts = new Set(windows.map(w=>w.accountId));
  const legacyAccounts = new Set<string>();
  for (const row of data.transactions) {
    if (row.currency!==currency || row.status!=="posted" || row.date>today) continue;
    (nativePlaidRow(row) ? plaidAccounts : legacyAccounts).add(row.accountId);
  }
  const observed = new Set(total.included.map(row => row.accountId));
  const accounts = accountId ? data.accounts.filter(a => a.id === accountId) :
    data.accounts.filter(a => (a.currency === currency && ["bank", "depository", "credit-card", "credit"].includes(a.type)) || observed.has(a.id));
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
    const bounded = start <= from && accounts.length > 0 && !gapsInPeriod(state.transactionGaps, from, to).length && accounts.every(a => {
      if (a.currency !== currency) return false;
      const plaid = plaidAccounts.has(a.id);
      const legacy = legacyAccounts.has(a.id) || !plaid;
      const legacyBounded = legacyStart && legacyEnd && from >= legacyStart && to <= legacyEnd &&
        coverage.some(c => c.accountId===a.id && c.earliest && c.latest && c.earliest<=from && c.latest>=to && !c.warning);
      return (!plaid || windows.some(w=>w.accountId===a.id && w.from<=from && w.through>=to)) &&
        (!legacy || Boolean(legacyBounded));
    });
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
    weeks.push({ from, to, savings: savingsComposition(rows, from, to, accountId, currency), cents, delta, limited, bounded, unresolved, hasPending, needsReview, sourcesUnavailable, observedAccounts,
      included });
  }
  return { weeks, currency, accountName, through, collected };
}

export type SpendingWeek = {
  from: string; to: string; savings: ReturnType<typeof savingsComposition>; cents: number | null; delta: number | null; limited: boolean; bounded: boolean;
  unresolved: number; hasPending: boolean; needsReview: boolean; sourcesUnavailable: boolean;
  observedAccounts: string[]; included: ReturnType<typeof classifiedRows>;
};
export type WeeklySpendingModel = ReturnType<typeof weeklySpending>;
