import { goalRemaining, estimateTransfers } from "../contribution-estimate";
import { localToday } from "../finance-trends";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, Check, History, RefreshCw } from "lucide-react";
import type { WorkerConfig } from "../types";
import { useAnimatedGoalCents } from "../ui/useAnimatedGoalCents";
import { CardSkeleton } from "../ui/CardSkeleton";
import { goalStateLabel, goalVisualState } from "../ui/goal-visual-state";
import "../ui/goal-ring-state.css";
import { PageHeader, Sheet } from "../ui/primitives";
import { contributionGaps, formatContributionPercent as formattedPercent, transferWarning, type ContributionCard, type ContributionsSnapshot, type SourcePersonalGoal, type TransferSummary } from "../contributions";
import { fetchContributions } from "../contributions-api";
import FinanceImportNotice from "./FinanceImportNotice";
import "../finance-visual.css";
import "../contributions.css";

const title = (kind: ContributionCard["kind"]) => kind.toUpperCase();
const money = (cents: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency, maximumFractionDigits: 2 }).format(cents / 100);
const cardMoney = (cents: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency, minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }).format(cents / 100);
const date = (day: string) => new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
type RingValue = Pick<ContributionCard, "goalCents" | "beneficiary" | "deadline" | "from" | "currency"> & { cents: number; evaluatedOn: string };
function GoalRing({ plan, sentCents, cents, evaluatedOn, additional = 0, reveal = true, identifiedOnly = false }: { plan: ContributionCard; sentCents: number; cents: number; evaluatedOn: string; identifiedOnly?: boolean; additional?: number; reveal?: boolean }) {
  const clamped = Math.min(100, sentCents / plan.goalCents * 100);
  const percent = cents / plan.goalCents * 100;
  const label = Math.round(percent) + "%";
  const start = Math.min(100, clamped);
  const extent = Math.min(100 - start, 100 * additional / plan.goalCents);
  const point = (pct: number) => [60 + 52 * Math.cos(pct*Math.PI/50),60 + 52 * Math.sin(pct*Math.PI/50)].join(" ");
  const arc = "M " + point(start) + " A 52 52 0 " + (extent > 50 ? "1" : "0") + " 1 " + point(start+Math.min(99.9999,extent));
  const tone = goalVisualState(plan, evaluatedOn);
  const compact = label.length > 9;
  const completed = tone === "reached" && percent >= 100;
  return <div className={`contribution-ring${identifiedOnly ? " contribution-ring-identified" : ""}`}
    data-goal-tone={tone} data-contribution-ring={identifiedOnly ? undefined : true} data-contribution-identified={identifiedOnly ? true : undefined}>
    <div className="contribution-ring-art" aria-hidden={!identifiedOnly ? true : undefined}>
      <svg viewBox="0 0 120 120" focusable="false" aria-hidden="true">
        <circle className="contribution-ring-outline" cx="60" cy="60" r="52" />
        <circle className="contribution-ring-track" cx="60" cy="60" r="52" />
        <circle data-ring-fill={identifiedOnly ? undefined : true} data-identified-fill={identifiedOnly ? true : undefined} className="contribution-ring-fill" cx="60" cy="60" r="52" pathLength="100"
          strokeDashoffset={100 - Math.min(100, percent)} opacity={percent === 0 ? 0 : undefined} />
        {extent > 0 && cents === sentCents && <path d={arc} className="estimated-ring-arc" data-reveal={reveal} strokeDasharray="3 3" fill="none" />}
      </svg>
      <div className="contribution-ring-centre">
        {completed ? <span className="goal-reached-check" role="img" aria-label="Personal goal reached"><Check strokeWidth={3} /></span> : <span className={compact ? "contribution-ring-number compact" : "contribution-ring-number"}>{label}{identifiedOnly && <span className="sr-only"> of personal goal recorded.</span>}</span>}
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
      <div className="contribution-ring-centre"><span>—</span></div>
    </div>
  </div>;
}

function TransferGoalCard({ plan, previous, evaluatedOn, onOpen }: { plan: ContributionCard; previous?: RingValue; evaluatedOn: string; onOpen: () => void }) {
  const goal = plan.sourcePersonalGoal;
  const { sentCents, status } = goal;
  const remainingCents = goalRemaining(goal, plan.goalCents);
  const estimate = estimateTransfers(plan, evaluatedOn, localToday());
  const [showRemaining, setShowRemaining] = useState(true);
  const amountLabel = showRemaining ? "Remaining" : "Personal goal";
  const displayCents = showRemaining ? remainingCents : plan.goalCents;
  const amount = displayCents === null ? "Not established" : money(displayCents, plan.currency);
  const scope = useMemo(() => ({}), [plan.kind, plan.goalCents, plan.deadline, plan.from, plan.beneficiary, plan.currency]);
  const sameGoal = previous?.goalCents === plan.goalCents && previous.deadline === plan.deadline && previous.from === plan.from && previous.beneficiary === plan.beneficiary && previous.currency === plan.currency;
  const initial = previous ? (sameGoal && evaluatedOn >= previous.evaluatedOn ? previous.cents : sentCents ?? 0) : 0;
  const cents = useAnimatedGoalCents(sentCents ?? 0, scope, evaluatedOn, sentCents !== null, initial);
  const tone = goalVisualState(plan, evaluatedOn);
  const reached = tone === "reached";
  return <article className={`contribution-card contribution-goal-layout${reached ? " reached" : ""}`} aria-labelledby={`contribution-${plan.kind}`} data-goal-tone={tone}>
    <header className="contribution-card-title"><h2 id={`contribution-${plan.kind}`}>{title(plan.kind)}</h2>{plan.beneficiary && <p>{plan.beneficiary}</p>}</header>
    {status === "complete" && tone !== "neutral" && <span className="sr-only">{goalStateLabel[tone]}</span>}
    <dl className="contribution-summary">
      <div className="contribution-identified">
        <dt>{status === "partial" && sentCents !== null ? "Transfers observed" : "Transfers sent"}</dt>
        <dd>{sentCents === null ? "Not established" : <span data-goal-amount="" aria-label={money(sentCents, plan.currency)}>{cardMoney(cents, plan.currency)}</span>}</dd>
      </div>
    </dl>
    {sentCents === null ? <UnconfirmedGoalRing /> : <GoalRing plan={plan} evaluatedOn={evaluatedOn} sentCents={sentCents} cents={cents} additional={estimate?.additional} reveal={!sameGoal || previous?.cents !== sentCents} identifiedOnly={status !== "complete"} />}

    <footer className="contribution-card-footer">
      <button type="button" className="contribution-amount-toggle" data-mode={showRemaining ? "remaining" : "goal"} onClick={() => setShowRemaining(value => !value)}
        aria-label={`${amountLabel}: ${amount}. Show ${showRemaining ? "personal goal" : "remaining amount"}`}>
        <span key={amountLabel} className="contribution-amount-value"><span>{amountLabel}</span><strong>{displayCents === null ? amount : cardMoney(displayCents, plan.currency)}</strong></span>
        <ArrowLeftRight size={15} aria-hidden="true" />
      </button>
      <TransferHistoryButton onOpen={onOpen} />
    </footer>
    {estimate && remainingCents !== null && <div className="contribution-estimate-line"><span>Remaining after estimate <strong>{cardMoney(Math.max(0,remainingCents-estimate.additional),plan.currency)}</strong></span><small>Estimated additional transfers: {money(estimate.additional, plan.currency)}</small></div>}
  </article>;
}

function TransferGoalDetails({ plan, evaluatedOn }: { plan: ContributionCard; evaluatedOn: string }) {
  const goal = plan.sourcePersonalGoal;
  const remaining = goalRemaining(goal, plan.goalCents);
  const [tab,setTab] = useState<"recorded"|"estimated">("recorded");
  const forecast = estimateTransfers(plan,evaluatedOn,localToday());
  return <div className="contribution-details">
    <details className="goal-evidence"><summary>Coverage information</summary><p>Only posted transfers with an identified destination count toward this goal.</p>
    {goal.status === "partial" && <p>Partial transfer history. The amounts shown are the transfers recorded so far.</p>}
    {goal.warnings.length>0 && <ul>{[...new Set(goal.warnings.map(transferWarning))].map(w=><li key={w}>{w}</li>)}</ul>}
    </details><dl className="contribution-detail-summary">
      <div><dt>Recorded</dt><dd>{goal.sentCents === null ? "Not established" : money(goal.sentCents, plan.currency)}</dd></div>
      <div className="contribution-personal-target"><dt>Personal goal</dt><dd>{money(plan.goalCents, plan.currency)}</dd></div>
      <div><dt>{goal.status === "partial" && goal.sentCents !== null ? "Remaining based on observed transfers" : "Remaining to send"}</dt><dd>{remaining === null ? "Not established" : money(remaining, plan.currency)}</dd></div>
      {goal.sentCents !== null && <div><dt>{goal.status === "complete" ? "Progress" : "Recorded progress"}</dt><dd>{formattedPercent(goal.sentCents / plan.goalCents * 100)}</dd></div>}
      <div><dt>Deadline</dt><dd><time dateTime={plan.deadline}>{date(plan.deadline)}</time></dd></div>
      <div><dt>Evaluated on</dt><dd><time dateTime={evaluatedOn}>{date(evaluatedOn)}</time></dd></div>
    </dl>
    {plan.kind !== "resp" && <div className="history-tabs" role="group" aria-label="Transfer history"><button type="button" aria-pressed={tab==="recorded"} onClick={()=>setTab("recorded")}>Recorded</button><button type="button" aria-pressed={tab==="estimated"} onClick={()=>setTab("estimated")}>Estimated</button></div>}
    {tab==="recorded" ? <RecordedTransfers goal={goal} currency={plan.currency} showWarnings={false} /> : forecast ? <section className="estimate-schedule"><h3>Estimated additional transfers: {money(forecast.additional,plan.currency)}</h3>{forecast.series.map(series=><section key={series.ids[0]}><h4>{series.cadence} · {money(series.amount,plan.currency)}</h4><ul>{series.future.map(day=><li key={day}><time dateTime={day}>{date(day)}</time><strong>{money(series.amount,plan.currency)}</strong></li>)}</ul></section>)}</section> : <p>No active series established.</p>}
    {plan.weeklyForecast && <details className="contribution-forecast"><summary>Weekly plan assumption</summary><p>{plan.weeklyForecast.count} planned transfers of {money(plan.weeklyForecast.amountCents, plan.currency)}. Recorded progress excludes planned amounts.</p></details>}
  </div>;
}

function RecordedTransfers({ goal, currency, showWarnings = true }: { goal: SourcePersonalGoal; currency: string; showWarnings?:boolean }) {
  const payments = [...goal.payments].sort((a, b) => b.date.localeCompare(a.date));
  const months = [...new Set(payments.map(p=>p.date.slice(0,7)))];
  return <>
    {payments.length ? <section className="contribution-payments"><h3>Recorded transfers</h3>
      {months.map((month,i)=><details key={month} open={i===0}><summary>{new Intl.DateTimeFormat("en-CA",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(month+"-01T12:00:00Z"))}</summary><ul>{payments.filter(p=>p.date.startsWith(month)).map(row => <li key={row.id}><time dateTime={row.date}>{date(row.date)}</time><strong>{money(row.amountCents, currency)}</strong></li>)}</ul></details>)}
    </section> : <p>{goal.status === "complete" ? "No eligible transfers were sent during this period." : "The available records do not establish a transfer total."}</p>}
    {showWarnings && goal.warnings.length > 0 && <section><h3>Source limitations</h3><ul>{[...new Set(goal.warnings.map(transferWarning))].map(w => <li key={w}>{w}</li>)}</ul></section>}
  </>;
}

type SummarySelection = { heading: string; summary: TransferSummary };
function TransferHistoryButton({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className="contribution-open" onClick={onOpen} aria-haspopup="dialog"
    aria-label="History: view transfers sent" title="View transfers sent"><History size={16} aria-hidden="true" /> History</button>;
}

function TransferAmount({ summary }: { summary: TransferSummary }) {
  const goal = summary.sourcePersonalGoal;
  const observed = goal.status === "partial";
  return <div>
      <div className="contribution-figure"><dl className="contribution-summary"><div className="contribution-identified">
        <dt>{observed ? "Posted transfers observed" : "Transfers sent"}</dt>
        <dd>{goal.sentCents === null ? "Not established" : money(goal.sentCents, summary.currency)}</dd>
      </div></dl></div>
  </div>;
}

export default function ContributionsView({ worker, embedded = false, refreshSlot }: { worker: WorkerConfig; embedded?: boolean; refreshSlot?: HTMLElement | null }) {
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
      for (const plan of [...result.plans, ...(result.tfsaGoal ? [result.tfsaGoal] : [])]) {
        const { status, sentCents } = plan.sourcePersonalGoal;
        if (status !== "unavailable" && sentCents !== null) values[plan.kind] = { goalCents: plan.goalCents, from: plan.from, deadline: plan.deadline,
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
    {embedded ? refreshSlot && createPortal(<button type="button" className="icon-button contribution-refresh" aria-label="Refresh contributions" title="Refresh contributions" aria-disabled={loading} onClick={() => { if (!loading) setAttempt(n => n + 1); }}><RefreshCw size={18} aria-hidden="true" /></button>, refreshSlot) : <PageHeader title="Contributions"><button type="button" className="button secondary" aria-disabled={loading} onClick={() => { if (!loading) setAttempt(n => n + 1); }}>Refresh</button></PageHeader>}
    <div role="status" className={error ? "notice" : "sr-only"}>{loading ? "Loading contributions." : error || "Contributions loaded."}</div>
    {snapshot && <FinanceImportNotice gaps={[...new Set(snapshot.plans.flatMap(plan => contributionGaps(plan, snapshot)))]} />}
    <div className="contribution-cards">{(["rrsp", "resp"] as const).map(kind => {
      const plan = snapshot?.plans.find(p => p.kind === kind);
      if (loading && !snapshot) return <article className="contribution-card" key={kind} aria-busy="true" aria-label={title(kind)}><h2>{title(kind)}</h2><CardSkeleton layout="details" /></article>;
      if (!plan || !snapshot) return <article className="contribution-card unavailable" key={kind} aria-label={title(kind)}><h2>{title(kind)}</h2>
        <p>{error ? "Data unavailable" : "Private goal not configured"}</p><span>No amount assumed</span></article>;
      return <TransferGoalCard key={kind} plan={plan} previous={previous[kind]} evaluatedOn={snapshot.evaluatedOn} onOpen={() => setSelected(plan)} />;
    })}
      {loading && !snapshot && <article className="contribution-card" aria-busy="true" aria-label="TFSA"><h2>TFSA</h2><CardSkeleton layout="details" /></article>}
      {snapshot?.tfsaGoal && <TransferGoalCard plan={snapshot.tfsaGoal} previous={previous.tfsa} evaluatedOn={snapshot.evaluatedOn} onOpen={() => setSelected(snapshot.tfsaGoal!)} />}
      {snapshot && !snapshot.tfsaGoal && <article className="contribution-card" aria-label="TFSA"><header><h2>TFSA</h2>{snapshot.tfsaTransfers && <TransferHistoryButton onOpen={() => snapshot.tfsaTransfers && setSelected({ heading: "TFSA transfers", summary: snapshot.tfsaTransfers })} />}</header>
        {snapshot.tfsaTransfers ? <TransferAmount summary={snapshot.tfsaTransfers} /> :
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
