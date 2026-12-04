import type { ContributionCard, SourcePersonalGoal } from "./contributions";

const dayMs = 86_400_000;
const dayNumber = (date: string) => Date.parse(date + "T00:00:00Z") / dayMs;
const isoDay = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);

export function goalRemaining(goal: SourcePersonalGoal, target: number) {
  return goal.sentCents === null ? null : Math.max(0, target - goal.sentCents);
}

export function estimateTransfers(plan: ContributionCard, evaluatedOn: string, today: string) {
  if (plan.kind === "resp" || evaluatedOn > today || today >= plan.deadline) return null;
  const goal = plan.sourcePersonalGoal;
  if (goal.status === "unavailable" || goal.sentCents === null || goal.warnings.some(w => w !== "coverage-incomplete")) return null;
  const rows = [...goal.payments].sort((a, b) => a.date.localeCompare(b.date));
  if (rows.length < 5 || rows.some(p => p.date > evaluatedOn || p.amountCents <= 0) ||
      new Set(rows.map(p => p.id)).size !== rows.length) return null;
  const recent = rows.slice(-5);
  const amount = recent[0].amountCents;
  if (!recent.every(p => p.amountCents === amount)) return null;
  const days = recent.map(p => dayNumber(p.date));
  const interval = days[1] - days[0];
  const fixed = [7, 14].includes(interval) && days.every((d, i) => d === days[0] + interval * i);
  const dates = recent.map(p => new Date(p.date + "T00:00:00Z"));
  const monthIndex = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();
  const monthEnd = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const ends = dates.every(d => d.getUTCDate() === monthEnd(d));
  const anchor = dates[0].getUTCDate();
  const monthly = dates.every((d, i) => monthIndex(d) === monthIndex(dates[0]) + i &&
    (ends || d.getUTCDate() === anchor));
  if (!fixed && !monthly) return null;
  const last = dates[4];
  function nextDate(i: number) {
    if (fixed) return isoDay(days[4] + i * interval);
    const first = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + i, 1));
    first.setUTCDate(ends ? monthEnd(first) : Math.min(anchor, monthEnd(first)));
    return first.toISOString().slice(0, 10);
  }
  if (nextDate(1) <= today) return null;
  const future: string[] = [];
  for (let i = 1; i <= 5200; i++) {
    const date = nextDate(i);
    if (date > plan.deadline) break;
    future.push(date);
  }
  const additional = future.length * amount;
  return future.length && Number.isSafeInteger(additional) && Number.isSafeInteger(goal.sentCents + additional)
    ? { rows, future, amount, additional } : null;
}
