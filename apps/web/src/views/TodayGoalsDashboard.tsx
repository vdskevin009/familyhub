import { contributionGaps, type ContributionsSnapshot } from "../contributions";
import { CardSkeleton } from "../ui/CardSkeleton";
import { GoalProgressSummary } from "../ui/GoalProgressSummary";

type Props = {
  snapshot: ContributionsSnapshot | null;
  status: "loading" | "ready" | "error" | "unpaired";
  scopeKey: object;
  onOpen: () => void;
};

const goalKinds = ["rrsp", "resp"] as const;
const evaluationDate = new Intl.DateTimeFormat("en-CA", { day: "numeric", month: "short", year: "numeric" });

export function TodayContributionGoals({ snapshot, status, scopeKey, onOpen }: Props) {
  const tfsa = snapshot?.tfsaTransfers;
  const sent = tfsa?.sourcePersonalGoal.sentCents;
  const tfsaAmount = tfsa && sent != null
    ? new Intl.NumberFormat("en-CA", { style: "currency", currency: tfsa.currency, maximumFractionDigits: 2 }).format(sent / 100)
    : null;
  const cold = status === "loading" && !snapshot;
  const label = snapshot
    ? "Evaluated " + evaluationDate.format(new Date(snapshot.evaluatedOn + "T12:00:00"))
    : cold ? "Checking your PC" : status === "error" ? "Source unavailable" : "No confirmed data";

  return <section className="today-goals" aria-labelledby="today-goals-title" aria-busy={cold}>
    <div className="today-goals-heading">
      <h2 id="today-goals-title">Contribution goals</h2>
      <span className={cold ? "sr-only" : undefined}>{label}</span>
    </div>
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
          <small>{snapshot ? "Goal not configured" : "Unavailable"}</small>
        </div>;
      })}
      {cold ? <CardSkeleton /> : <button type="button" data-goal-kind="tfsa" className="goal-summary today-tfsa" onClick={onOpen}>
        <span className="goal-summary-dial today-tfsa-dial" aria-hidden="true">
          <svg viewBox="0 0 100 100" focusable="false"><circle className="goal-summary-track" cx="50" cy="50" r="44" /></svg>
          <span>{tfsaAmount ? tfsa?.currency : "–"}</span>
        </span>
        <strong className="goal-summary-kind">TFSA</strong>
        <span className="goal-summary-figures">{tfsaAmount ?? "Not established"}</span>
        {tfsaAmount && <small className="goal-summary-deadline">{tfsa?.sourcePersonalGoal.status === "complete" ? "Year to date" : "Posted transfers observed"}</small>}
      </button>}
    </div>
    {!cold && (!snapshot || snapshot.plans.length < goalKinds.length) && <button type="button" className="text-action" onClick={onOpen}>Open all contributions</button>}
    {status === "error" && snapshot && <p className="today-dashboard-note" role="status">Could not refresh. Showing the last contribution read.</p>}
  </section>;
}
