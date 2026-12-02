import { contributionGaps, type ContributionsSnapshot } from "../contributions";
import { CardSkeleton } from "../ui/CardSkeleton";
import { useAnimatedGoalCents } from "../ui/useAnimatedGoalCents";
import { GoalProgressSummary } from "../ui/GoalProgressSummary";

type Props = {
  snapshot: ContributionsSnapshot | null;
  status: "loading" | "ready" | "error" | "unpaired";
  scopeKey: object;
  onOpen: () => void;
};

const goalKinds = ["rrsp", "resp"] as const;

export function TodayContributionGoals({ snapshot, status, scopeKey, onOpen }: Props) {
  const cold = status === "loading" && !snapshot;

  return <section className="today-goals" aria-labelledby="today-goals-title" aria-busy={cold}>
    <div className="today-goals-heading">
      <h2 id="today-goals-title">Contribution goals</h2>
    </div>
    {cold && <span className="sr-only" role="status">Loading contribution goals</span>}
    <div className="today-goals-pair">
      {goalKinds.map(kind => {
        if (cold) return <CardSkeleton key={kind} />;
        const plan = snapshot?.plans.find(item => item.kind === kind);
        if (plan && snapshot) {
          return <GoalProgressSummary key={kind} plan={plan} evaluatedOn={snapshot.evaluatedOn}
            animate={status !== "error"} scopeKey={scopeKey} hasImportGap={contributionGaps(plan, snapshot).length > 0} variant="cockpit" onOpen={onOpen} />;
        }
        return <div key={kind} className="today-goal-missing">
          <span className="today-goal-empty-ring" aria-hidden="true" />
          <strong>{kind.toUpperCase()}</strong>
        </div>;
      })}
      {cold ? <CardSkeleton /> : snapshot?.tfsaGoal ? <GoalProgressSummary plan={snapshot.tfsaGoal} evaluatedOn={snapshot.evaluatedOn} scopeKey={scopeKey} hasImportGap={contributionGaps(snapshot.tfsaGoal,snapshot).length > 0} animate={status !== "error"} onOpen={onOpen} /> : <TodayTfsa snapshot={snapshot} scopeKey={scopeKey} onOpen={onOpen} animate={status !== "error"} />}
    </div>
    {status === "error" && snapshot && <p className="today-dashboard-note" role="status">Could not refresh. Showing the last contribution read.</p>}
  </section>;
}

function TodayTfsa({snapshot, scopeKey, onOpen, animate}: Pick<Props, "snapshot" | "scopeKey" | "onOpen"> & { animate: boolean }) {
  const transfer = snapshot?.tfsaTransfers;
  const sent = transfer?.sourcePersonalGoal.sentCents ?? null;
  const shown = useAnimatedGoalCents(sent ?? 0, scopeKey, snapshot?.evaluatedOn ?? "", animate && sent !== null);
  const money = new Intl.NumberFormat("en-CA", { style: "currency", currency: transfer?.currency ?? "CAD", maximumFractionDigits: 2 });
  const label = sent === null ? "TFSA: amount not established" : "TFSA: " + money.format(sent / 100) + " recorded transfers";
  return <button type="button" data-goal-kind="tfsa" className="goal-summary today-tfsa" aria-label={label} onClick={onOpen}>
    <span className="goal-summary-dial today-tfsa-dial" aria-hidden="true">
      <svg viewBox="0 0 100 100" focusable="false"><circle className="goal-summary-track" cx="50" cy="50" r="44" /></svg>
      {sent === null && <span>-</span>}
    </span>
    <strong className="goal-summary-kind">TFSA</strong>
    <span className="goal-summary-figures">{sent === null ? "—" : money.format(shown / 100)}</span>
  </button>;
}
