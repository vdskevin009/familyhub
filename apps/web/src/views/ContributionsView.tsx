import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, CircleAlert } from "lucide-react";
import type { WorkerConfig } from "../types";
import { useAnimatedGoalCents } from "../ui/useAnimatedGoalCents";
import { PageHeader, Sheet } from "../ui/primitives";
import { contributionGaps, formatContributionPercent as formattedPercent, transferWarning, type ContributionCard, type ContributionsSnapshot, type SourcePersonalGoal, type TransferSummary } from "../contributions";
import { fetchContributions } from "../contributions-api";
import FinanceImportNotice from "./FinanceImportNotice";
import "../finance-visual.css";
import "../contributions.css";

const title = (kind: ContributionCard["kind"]) => kind === "rrsp" ? "RRSP" : "RESP";
const money = (cents: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency, maximumFractionDigits: 2 }).format(cents / 100);
const date = (day: string) => new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
type RingValue = Pick<ContributionCard, "goalCents" | "beneficiary" | "deadline" | "from" | "currency"> & { cents: number; evaluatedOn: string };
function GoalRing({ plan, sentCents, previous, evaluatedOn, identifiedOnly = false }: { plan: ContributionCard; sentCents: number; previous?: RingValue; evaluatedOn: string; identifiedOnly?: boolean }) {
  const scope = useMemo(() => ({}), [plan.kind, plan.goalCents, plan.deadline, plan.from, plan.beneficiary, plan.currency]);
  const clamped = Math.min(100, sentCents / plan.goalCents * 100);
  const sameGoal = previous?.goalCents === plan.goalCents && previous.deadline === plan.deadline && previous.from === plan.from && previous.beneficiary === plan.beneficiary && previous.currency === plan.currency;
  const initial = previous ? (sameGoal && evaluatedOn >= previous.evaluatedOn ? previous.cents : sentCents) : 0;
  const cents = useAnimatedGoalCents(sentCents, scope, evaluatedOn, !identifiedOnly, initial);
  const percent = cents / plan.goalCents * 100;
  const label = formattedPercent(percent);
  const compact = label.length > 9;
  return <div className={`contribution-ring${identifiedOnly ? " contribution-ring-identified" : ""}`}
    data-contribution-ring={identifiedOnly ? undefined : true} data-contribution-identified={identifiedOnly ? true : undefined}>
    <div className="contribution-ring-art" aria-hidden={!identifiedOnly ? true : undefined}>
      <svg viewBox="0 0 120 120" focusable="false" aria-hidden="true">
        <circle className="contribution-ring-outline" cx="60" cy="60" r="52" />
        <circle className="contribution-ring-track" cx="60" cy="60" r="52" />
        <circle data-ring-fill={identifiedOnly ? undefined : true} data-identified-fill={identifiedOnly ? true : undefined} className="contribution-ring-fill" cx="60" cy="60" r="52" pathLength="100"
          strokeDashoffset={100 - Math.min(100, percent)} />
      </svg>
      <div className="contribution-ring-centre">
        <span className={compact ? "contribution-ring-number compact" : "contribution-ring-number"}>{label}{identifiedOnly && <span className="sr-only"> of personal goal.</span>}</span>
        {identifiedOnly ? <span className="contribution-ring-certainty">Partial</span> : <span>of goal</span>}
      </div>
    </div>
    {!identifiedOnly && <progress className="sr-only" max={100} value={clamped} aria-label={`${title(plan.kind)}: progress toward your personal goal`}
      aria-valuetext={`${formattedPercent(sentCents / plan.goalCents * 100)} of goal. ${money(sentCents, plan.currency)} sent out of ${money(plan.goalCents, plan.currency)}.`} />}
  </div>;
}

/** Decorative duplicate of the adjacent text state; it represents no measured value. */
function UnconfirmedGoalRing() {
  return <div className="contribution-ring contribution-ring-unconfirmed" data-contribution-unconfirmed aria-hidden="true">
    <div className="contribution-ring-art">
      <svg viewBox="0 0 120 120" focusable="false">
        <circle className="contribution-ring-dashed" cx="60" cy="60" r="52" pathLength="100" />
      </svg>
      <div className="contribution-ring-centre"><span>Not<br />established</span></div>
    </div>
  </div>;
}

function TransferGoalCard({ plan, previous, evaluatedOn, onOpen, unassigned, onOpenSummary }: { plan: ContributionCard; previous?: RingValue; evaluatedOn: string; onOpen: () => void;
  unassigned?: TransferSummary; onOpenSummary: (selection: SummarySelection) => void }) {
  const goal = plan.sourcePersonalGoal;
  const { sentCents, remainingCents, status } = goal;
  const reached = status === "complete" && remainingCents === 0;
  return <article className={`contribution-card${reached ? " reached" : ""}`} aria-labelledby={`contribution-${plan.kind}`}>
    <header>
      <div><h2 id={`contribution-${plan.kind}`}>{title(plan.kind)}</h2>{plan.beneficiary && !unassigned && <p>{plan.beneficiary}</p>}</div>
      {reached && <span className="contribution-achieved"><Check size={16} aria-hidden="true" />Personal goal reached</span>}
    </header>
    {unassigned && <TransferAmount heading={title(plan.kind)} summary={unassigned} unallocated onOpen={onOpenSummary} />}
    <div className="contribution-figure has-ring">
      <dl className="contribution-summary">
        <div className="contribution-identified"><dt>{unassigned ? (plan.beneficiary ? `Sent toward the goal for ${plan.beneficiary}` : "Sent toward this goal") : "Transfers sent"}</dt><dd>{sentCents === null ? "Not established" : money(sentCents, plan.currency)}</dd></div>
        <div><dt>Personal goal</dt><dd>{money(plan.goalCents, plan.currency)}</dd></div>
        {remainingCents !== null && <div><dt>Remaining to send</dt><dd>{money(remainingCents, plan.currency)}</dd></div>}
      </dl>
      {sentCents === null ? <UnconfirmedGoalRing /> : <GoalRing plan={plan} previous={previous} evaluatedOn={evaluatedOn} sentCents={sentCents} identifiedOnly={status !== "complete"} />}
    </div>
    {status !== "complete" && <p className="contribution-state"><CircleAlert size={16} aria-hidden="true" />
      <span>{status === "partial" ? "Partial transfer history." : "Transfer total unavailable."} {goal.warnings.filter(w => ["source-unavailable","sending-evidence-unavailable","owner-rules-unavailable","source-account-unverified","beneficiary-unverified","attribution-incomplete","pending-excluded"].includes(w)).map(transferWarning).join(" ")}</span></p>}
    <button type="button" className="contribution-open" onClick={onOpen}>View transfers sent<ChevronRight size={18} aria-hidden="true" /></button>
  </article>;
}

function TransferGoalDetails({ plan, evaluatedOn }: { plan: ContributionCard; evaluatedOn: string }) {
  const goal = plan.sourcePersonalGoal;
  const forecast = plan.weeklyForecast;
  return <div className="contribution-details">
    <p>This personal goal counts posted transfers sent to {plan.beneficiary ? `the ${title(plan.kind)} for ${plan.beneficiary}` : `this ${title(plan.kind)}`} when the destination is identified.</p>
    <dl className="contribution-detail-summary">
      <div><dt>Transfers sent</dt><dd>{goal.sentCents === null ? "Not established" : money(goal.sentCents, plan.currency)}</dd></div>
      <div><dt>Personal goal</dt><dd>{money(plan.goalCents, plan.currency)}</dd></div>
      <div><dt>Remaining to send</dt><dd>{goal.remainingCents === null ? "Not established" : money(goal.remainingCents, plan.currency)}</dd></div>
      <div><dt>Deadline</dt><dd><time dateTime={plan.deadline}>{date(plan.deadline)}</time></dd></div>
      <div><dt>Evaluated on</dt><dd><time dateTime={evaluatedOn}>{date(evaluatedOn)}</time></dd></div>
    </dl>
    <RecordedTransfers goal={goal} currency={plan.currency} />
    {forecast && <details className="contribution-forecast"><summary>Weekly forecast</summary><p>{forecast.count} planned × {money(forecast.amountCents, plan.currency)} = {money(forecast.totalCents, plan.currency)}. Excluded from transfers sent.</p><p>{forecast.assumption}</p></details>}
  </div>;
}

function RecordedTransfers({ goal, currency }: { goal: SourcePersonalGoal; currency: string }) {
  const payments = [...goal.payments].sort((a, b) => b.date.localeCompare(a.date));
  return <>
    {payments.length ? <section className="contribution-payments"><h3>Recorded transfers</h3>
      <ul>{payments.map(row => <li key={row.id}><time dateTime={row.date}>{date(row.date)}</time><strong>{money(row.amountCents, currency)}</strong></li>)}</ul>
    </section> : <p>{goal.status === "complete" ? "No eligible transfers were sent during this period." : "The available records do not establish a transfer total."}</p>}
    {goal.warnings.length > 0 && <section><h3>Source limitations</h3><ul>{[...new Set(goal.warnings.map(transferWarning))].map(w => <li key={w}>{w}</li>)}</ul></section>}
  </>;
}

type SummarySelection = { heading: string; summary: TransferSummary };
function TransferAmount({ heading, summary, onOpen, unallocated = false }: {
  heading: string; summary: TransferSummary; onOpen: (selection: SummarySelection) => void; unallocated?: boolean;
}) {
  const goal = summary.sourcePersonalGoal;
  const observed = goal.status === "partial";
  return <div className={unallocated ? "contribution-unassigned" : undefined}>
      <div className="contribution-figure"><dl className="contribution-summary"><div className="contribution-identified">
        <dt>{unallocated ? `${heading} transfers without a goal assignment` : observed ? "Posted transfers observed" : "Transfers sent"}</dt>
        <dd>{goal.sentCents === null ? "Not established" : money(goal.sentCents, summary.currency)}</dd>
      </div></dl></div>
      <p className="contribution-state"><span>{goal.status === "complete" ? "Year to date." :
        observed ? "Partial transfer history." : "Transfer history unavailable."}{unallocated && " Excluded from personal goal progress."}</span></p>
      <button type="button" className="contribution-open" onClick={() => onOpen({ heading: unallocated ? `Unassigned ${heading} transfers` : heading + " transfers", summary })}>
        {unallocated ? "View unassigned transfers" : "View transfers sent"}<ChevronRight size={18} aria-hidden="true" />
      </button>
  </div>;
}

export default function ContributionsView({ worker, embedded = false }: { worker: WorkerConfig; embedded?: boolean }) {
  const [snapshot, setSnapshot] = useState<ContributionsSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<ContributionCard | SummarySelection | null>(null);
  const lastVerified = useRef<Partial<Record<ContributionCard["kind"], RingValue>>>({});
  const [previous, setPrevious] = useState<Partial<Record<ContributionCard["kind"], RingValue>>>({});
  useEffect(() => { lastVerified.current = {}; }, [worker.Endpoint, worker.ApiKey]);
  useEffect(() => {
    const controller = new AbortController();
    setSnapshot(null); setSelected(null); setError(""); setLoading(true);
    void fetchContributions(worker, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const values: Partial<Record<ContributionCard["kind"], RingValue>> = {};
      for (const plan of result.plans) {
        const { status, sentCents } = plan.sourcePersonalGoal;
        if (status === "complete" && sentCents !== null) values[plan.kind] = { goalCents: plan.goalCents, from: plan.from, deadline: plan.deadline,
          beneficiary: plan.beneficiary, currency: plan.currency, cents: sentCents, evaluatedOn: result.evaluatedOn };
      }
      setPrevious(lastVerified.current);
      lastVerified.current = values;
      setSnapshot(result);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      lastVerified.current = {};
      setError(reason instanceof Error ? reason.message : "Contributions unavailable.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [worker.Endpoint, worker.ApiKey, attempt]);
  return <section className="view-stack contributions-view">
    {embedded ? <div className="compact-heading"><h2>Contributions</h2><button type="button" className="button secondary" aria-disabled={loading} onClick={() => { if (!loading) setAttempt(n => n + 1); }}>Refresh contributions</button></div> : <PageHeader title="Contributions"><button type="button" className="button secondary" aria-disabled={loading} onClick={() => { if (!loading) setAttempt(n => n + 1); }}>Refresh</button></PageHeader>}
    <div role="status" className={loading || error ? "notice" : "sr-only"}>{loading ? "Loading contributions." : error || "Contributions loaded."}</div>
    {snapshot && <FinanceImportNotice gaps={[...new Set(snapshot.plans.flatMap(plan => contributionGaps(plan, snapshot)))]} />}
    <div className="contribution-cards">{(["rrsp", "resp"] as const).map(kind => {
      const plan = snapshot?.plans.find(p => p.kind === kind);
      const unassigned = snapshot?.unallocatedTransfers?.find(summary => summary.kind === kind);
      if (!plan || !snapshot) return <article className="contribution-card unavailable" key={kind} aria-label={title(kind)}><h2>{title(kind)}</h2>
        {unassigned && <TransferAmount heading={title(kind)} summary={unassigned} unallocated onOpen={setSelected} />}
        <p>{loading ? "Loading." : error ? "Data unavailable" : "Private goal not configured"}</p>{!unassigned && <span>No amount assumed</span>}</article>;
      return <TransferGoalCard key={kind} plan={plan} previous={previous[kind]} evaluatedOn={snapshot.evaluatedOn} onOpen={() => setSelected(plan)} unassigned={unassigned} onOpenSummary={setSelected} />;
    })}
      {snapshot && <article className="contribution-card" aria-label="TFSA"><header><h2>TFSA</h2></header>
        {snapshot.tfsaTransfers ? <TransferAmount heading="TFSA" summary={snapshot.tfsaTransfers} onOpen={setSelected} /> :
          <p className="contribution-state">This PC has not supplied TFSA transfer history.</p>}</article>}
    </div>
    <Sheet open={selected !== null} onClose={() => setSelected(null)} title={selected && "summary" in selected ? selected.heading : "Transfers sent"} className="contribution-sheet" resetScrollOnOpen>
      {selected && snapshot && ("summary" in selected ? <div className="contribution-details">
        <p><time dateTime={selected.summary.from}>{date(selected.summary.from)}</time> to <time dateTime={selected.summary.through}>{date(selected.summary.through)}</time></p>
        <RecordedTransfers goal={selected.summary.sourcePersonalGoal} currency={selected.summary.currency} />
      </div> : <TransferGoalDetails plan={selected} evaluatedOn={snapshot.evaluatedOn} />)}
    </Sheet>
  </section>;
}
