import { addMonths, simulateLoan, latestDecisionProfile, type CostEvidence, type DecisionProfile } from "../../worker/src/mortgage-decision";
import type { MortgageDailyReport } from "../../worker/src/mortgage-daily";
import type { MortgageState, ProductKey } from "../../worker/src/mortgage-model";
import { visibleQuotes } from "./mortgage-display";

type DatedPenalty = CostEvidence & { amount: number; asOf: string; source: string };
type Benchmark = {
  date: string; source: string; product: ProductKey; rate: number;
  kind: "Public observation" | "Indicative quote" | "Historical quote";
};
export type OverviewSimulation = {
  penalty?: DatedPenalty; retrievedOn?: string; benchmark?: Benchmark;
  balanceDate?: string; maturity?: string; compounding?: string;
  difference?: number; missing: string[];
};

function lastPenalty(profiles: DecisionProfile[], current: DecisionProfile | undefined, today: string) {
  if (!current) return;
  const sameTerm = profiles.filter(p => p.id === current.id ||
    (current.maturityDate && p.maturityDate === current.maturityDate));
  const dated = sameTerm.map(p => p.penalty).filter((p): p is DatedPenalty =>
    p.amount !== null && !!p.source && !!p.asOf && p.asOf <= today
  ).sort((a, b) => b.asOf.localeCompare(a.asOf) || Number(!!b.emailRetrievedOn) - Number(!!a.emailRetrievedOn));
  const latest = dated[0];
  if (latest && !dated.some(p => p.asOf === latest.asOf &&
    (p.amount !== latest.amount || p.financed !== latest.financed))) return latest;
}

function comparisonRate(state: MortgageState, today: string, now: number, maturity?: string | null) {
  const rates: Benchmark[] = [];
  const terms = (state.terms ?? []).filter(t => Date.parse(t.recordedAt) <= now);
  for (const q of visibleQuotes([...state.quotes, ...(state.offers ?? [])].filter(q => q.receivedDate <= today))) {
    const latestTerms = terms.filter(t => t.offerId === q.id).sort((a,b) => b.recordedAt.localeCompare(a.recordedAt))[0];
    const historical = q.status === "historical" || !!(latestTerms?.validUntil && latestTerms.validUntil < today);
    rates.push({date:q.receivedDate, source:q.lender + " · " + q.source, product:q.product, rate:q.rate,
      kind:historical ? "Historical quote" : "Indicative quote"});
  }
  for (const s of state.snapshots) {
    if (Date.parse(s.collectedAt) > now || s.localDate > today || s.status === "failed" || !s.source.controlsVerified) continue;
    for (const o of s.observations) {
      if (o.status === "observed" && o.rate !== null && o.lender) rates.push({date:s.localDate,
        source:s.source.title + " · " + o.lender, product:o.product, rate:o.rate, kind:"Public observation"});
    }
  }
  // Most recently documented comparable term first, then personal evidence and fixed rate on ties.
  // Do not choose a benchmark by the apparent savings.
  return rates.filter(r => !maturity || addMonths(today, r.product.endsWith("3") ? 36 : 60) >= maturity)
    .sort((a,b) => b.date.localeCompare(a.date) ||
      Number(a.kind === "Public observation") - Number(b.kind === "Public observation") ||
      a.product.localeCompare(b.product) || a.source.localeCompare(b.source))[0];
}

/** Only use a still-eligible, confirmed comparison from today's saved assessment. */
export function confirmedOverviewGain(state: MortgageState, report: MortgageDailyReport | undefined, today: string) {
  if (!report || report.localDate !== today || report.netGain === null) return null;
  const liveQuotes = visibleQuotes([...state.quotes, ...(state.offers ?? [])].filter(q => q.receivedDate <= today));
  const ids = new Set(liveQuotes.filter(q => q.status !== "historical").map(q => q.id));
  const confirmed = report.comparisons.filter(c => ids.has(c.offerId) && c.confirmed &&
    c.status === "estimated" && c.netGain !== null && c.validUntil && c.validUntil >= today);
  return confirmed.length ? Math.max(...confirmed.map(c => c.netGain!)) : null;
}

/** Read-only illustration. No decision, notification or persistence path consumes this result. */
export function overviewSimulation(state: MortgageState, today: string, now: number): OverviewSimulation {
  const profiles = (state.profiles ?? []).filter(p => Date.parse(p.recordedAt) <= now);
  const p = latestDecisionProfile(profiles);
  const penalty = lastPenalty(profiles, p, today);
  const benchmark = comparisonRate(state, today, now, p?.maturityDate);
  const missing: string[] = [];
  const result: OverviewSimulation = {penalty, benchmark, missing};
  const retrieved = penalty?.emailRetrievedOn;
  if (typeof retrieved === "string" && /^\d{4}-\d\d-\d\d$/.test(retrieved) && Number.isFinite(Date.parse(retrieved)) &&
      new Date(retrieved).toISOString().slice(0,10) === retrieved && retrieved <= today) result.retrievedOn = retrieved;
  if (!penalty) missing.push("a dated, unambiguous prepayment penalty for this mortgage term");
  if (!benchmark) missing.push("a sourced, dated comparison rate covering the remaining term");
  if (!p) { missing.push("the current mortgage profile"); return result; }
  const {principal, balanceAsOf, currentRate, remainingMonths, maturityDate, nextPaymentDate, paymentAmount, compounding} = p;
  if (!principal || !balanceAsOf || balanceAsOf > today) missing.push("a dated outstanding balance");
  if (currentRate === null) missing.push("the current mortgage rate");
  if (!remainingMonths) missing.push("the remaining amortization");
  if (!maturityDate || maturityDate <= today) missing.push("a future contractual maturity date");
  if (!nextPaymentDate || !paymentAmount) missing.push("the contractual payment amount and next payment date at the balance date");
  if (!compounding) missing.push("the current interest compounding convention");
  if (missing.length || !penalty || !benchmark || !principal || !balanceAsOf || currentRate === null ||
      !remainingMonths || !maturityDate || !nextPaymentDate || !paymentAmount || !compounding) return result;
  if (maturityDate > addMonths(balanceAsOf,remainingMonths)) {
    missing.push("consistent maturity and remaining amortization"); return result;
  }
  try {
    const current = {principal, annualRate:currentRate, remainingMonths, startDate:balanceAsOf, nextPaymentDate,
      compounding, paymentMode:"fixed-payment" as const, paymentAmount};
    const elapsed = simulateLoan({...current, endDate:today});
    const paid = elapsed.rows.filter(row => row.payment > 0).length;
    if (elapsed.balance <= 0 || remainingMonths <= paid || elapsed.warnings.length) {
      missing.push("an updated mortgage balance and payment schedule"); return result;
    }
    const common = {startDate:today, endDate:maturityDate, nextPaymentDate:addMonths(nextPaymentDate,paid),
      remainingMonths:remainingMonths-paid, compounding};
    const keep = simulateLoan({...current, ...common, principal:elapsed.balance});
    const alternative = simulateLoan({...common, principal:elapsed.balance + (penalty.financed ? penalty.amount : 0),
      annualRate:benchmark.rate, paymentMode:"adjustable-payment", paymentAmount:null});
    if (keep.warnings.length || alternative.warnings.length) {
      missing.push("a payment schedule covering the accrued interest"); return result;
    }
    result.difference = Math.round((keep.interest - alternative.interest - penalty.amount) * 100) / 100;
    result.balanceDate = balanceAsOf; result.maturity = maturityDate; result.compounding = compounding;
  } catch {
    missing.push("a consistent monthly payment calendar for the comparison period");
  }
  return result;
}
