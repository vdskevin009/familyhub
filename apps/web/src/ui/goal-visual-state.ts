import type { ContributionCard } from "../contributions";

export function goalVisualState(plan: ContributionCard, asOf: string, current = true) {
  const { sentCents, status } = plan.sourcePersonalGoal;
  if (sentCents === null || status === "unavailable") return "neutral";
  if (sentCents >= plan.goalCents) return "reached";
  if (status === "partial") return "observed";
  if (!current || !plan.from || plan.goalCents <= 0) return "neutral";
  const [start, end, observed] = [plan.from, plan.deadline, asOf].map(d => Date.parse(d + "T00:00:00Z"));
  if (![start, end, observed].every(Number.isFinite) || end <= start || observed < start) return "neutral";
  const elapsed = Math.min(1, (observed - start) / (end - start));
  return sentCents / plan.goalCents < elapsed ? "behind" : "on-track";
}

export const goalStateLabel = {
  reached: "Personal goal reached", behind: "Behind pace", "on-track": "On track", observed: "Recorded progress; coverage incomplete", neutral: "",
};
