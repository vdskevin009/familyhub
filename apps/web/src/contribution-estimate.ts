import type { ContributionCard, SourcePersonalGoal } from "./contributions";

const dayMs = 86_400_000;
const dayNumber = (date: string) => Date.parse(date + "T00:00:00Z") / dayMs;
const isoDay = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);

export function goalRemaining(goal: SourcePersonalGoal, target: number) {
  return goal.sentCents === null ? null : Math.max(0, target - goal.sentCents);
}

type Payment = SourcePersonalGoal["payments"][number];
type Series = { cadence: "Weekly" | "Every two weeks" | "Monthly"; amount: number; ids: string[]; future: string[]; exact: number };

function fixedSeries(rows: Payment[], today: number, deadline: number, amount: number) {
  const byDay = new Map<number, Payment[]>();
  for (const row of rows) {
    const day = dayNumber(row.date);
    byDay.set(day, [...(byDay.get(day) ?? []), row]);
  }
  const candidates: Series[] = [];
  for (const interval of [7, 14]) {
    for (let phase = 0; phase < interval; phase++) {
      const due = today + (phase - today % interval + interval) % interval;
      // A payment posted today or a day early may already satisfy this occurrence.
      const filled = [due - 1, due, due + 1].some(d => byDay.has(d));
      const next = filled ? due + interval : due;
      const ids: string[] = [];
      let exact = 0;
      for (let slot = next - interval; ; slot -= interval) {
        const same = byDay.get(slot) ?? [];
        const near = same.length ? same : [...(byDay.get(slot - 1) ?? []), ...(byDay.get(slot + 1) ?? [])];
        if (near.length !== 1) break;
        ids.push(near[0].id);
        if (same.length) exact++;
      }
      if (ids.length < 5 || exact <= ids.length / 2 || next > deadline) continue;
      // Alternating samples of an established weekly rhythm do not establish a second rhythm after it stops.
      if (interval===14 && [1,2,3,4].filter(i=>{
        const midway=next-14*i-7;
        return [midway-1,midway,midway+1].some(d=>byDay.has(d));
      }).length>=3) continue;
      const future: string[] = [];
      for (let d = next; d <= deadline; d += interval) future.push(isoDay(d));
      candidates.push({cadence: interval === 7 ? "Weekly" : "Every two weeks", amount, ids, exact, future});
    }
  }
  return candidates;
}

function monthlySeries(rows: Payment[], today: string, deadline: string, amount: number): Series | null {
  if (rows.length < 5) return null;
  const last = rows.slice(-5);
  const dates = last.map(row => new Date(row.date + "T00:00:00Z"));
  const index = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();
  const end = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)).getUTCDate();
  const ends = dates.every(d => end(d) === d.getUTCDate());
  const anchor = dates[0].getUTCDate();
  if (!dates.every((d,i) => index(d) === index(dates[0])+i && (ends || d.getUTCDate() === anchor))) return null;
  const at = dates[4], future: string[] = [];
  for (let i=1; ; i++) {
    const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth()+i, 1));
    day.setUTCDate(ends ? end(day) : Math.min(anchor,end(day)));
    const iso = day.toISOString().slice(0,10);
    if (iso < today) return null;
    if (iso > deadline) break;
    future.push(iso);
  }
  return future.length ? {cadence:"Monthly", amount, ids:last.map(r=>r.id), exact:5, future} : null;
}

export function estimateTransfers(plan: ContributionCard, evaluatedOn: string, today: string) {
  const goal = plan.sourcePersonalGoal;
  if (plan.kind === "resp" || evaluatedOn > today || today > plan.deadline || goal.status === "unavailable" ||
      goal.sentCents === null || goal.warnings.some(w => w !== "coverage-incomplete")) return null;
  const rows = [...goal.payments].sort((a,b) => a.date.localeCompare(b.date));
  if (rows.some(r => r.date > evaluatedOn || r.amountCents <= 0) || new Set(rows.map(r=>r.id)).size !== rows.length) return null;
  const byAmount = new Map<number,Payment[]>();
  for (const row of rows) {
    const group = byAmount.get(row.amountCents) ?? [];
    group.push(row);
    byAmount.set(row.amountCents, group);
  }
  const series: Series[] = [];
  for (const [amount, payments] of byAmount) {
    const candidates = fixedSeries(payments, dayNumber(today), dayNumber(plan.deadline), amount);
    const monthly = monthlySeries(payments,today,plan.deadline,amount);
    if (monthly) candidates.push(monthly);
    candidates.sort((a,b) => b.ids.length-a.ids.length || b.exact-a.exact);
    const used = new Set<string>();
    for (const candidate of candidates) {
      if (candidate.ids.some(id=>used.has(id))) continue;
      // Equally supported incompatible interpretations are ambiguous.
      if (candidates.some(other=>other!==candidate && other.ids.length===candidate.ids.length &&
        other.exact===candidate.exact && other.ids.some(id=>candidate.ids.includes(id)) &&
        other.future.join()!==candidate.future.join())) continue;
      series.push(candidate);
      for (const id of candidate.ids) used.add(id);
    }
  }
  const future = series.flatMap(s=>s.future).sort();
  const additional = series.reduce((n,s)=>n+s.amount*s.future.length,0);
  return future.length && Number.isSafeInteger(additional) && Number.isSafeInteger(goal.sentCents+additional)
    ? {rows, future, series, additional} : null;
}
