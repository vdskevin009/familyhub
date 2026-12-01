import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import {
  transferWarning,
  formatContributionPercent,
  type ContributionCard,
} from "../contributions";
import { Sheet, noteSheetActivation } from "./primitives";
import "./goal-progress-summary.css";
import "./goal-ring-state.css";
import { goalStateLabel, goalVisualState } from "./goal-visual-state";
import { useAnimatedGoalCents } from "./useAnimatedGoalCents";

type Props = {
  plan: ContributionCard;
  evaluatedOn: string;
  scopeKey: string | object;
  hasImportGap: boolean;
  variant?: "cockpit" | "compact";
  onOpen: () => void;
  animate?: boolean;
};

const cad = new Intl.NumberFormat("en-CA", {
  style: "currency", currency: "CAD", minimumFractionDigits: 0, maximumFractionDigits: 2,
});

const deadlineFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

const formatDay = (day: string) => deadlineFormat.format(new Date(day + "T12:00:00Z"));

function formatMoney(cents: number, currency: string) {
  const format = currency === "CAD" ? cad : new Intl.NumberFormat("en-CA", {
    style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 2,
  });
  return format.format(cents / 100);
}

function ConfirmedFigures({ plan, sentCents, evaluatedOn, scope, variant, animate }: Pick<Props, "plan" | "evaluatedOn" | "variant" | "animate"> & { scope: object; sentCents: number }) {
  const cents = useAnimatedGoalCents(sentCents, scope, evaluatedOn, animate);
  const percent = cents / plan.goalCents * 100;
  const tone = goalVisualState(plan, evaluatedOn, animate);
  const label = Math.round(percent) + "%";
  // Exceptionally large percentages need room outside the circle at either density.
  const completed = variant === "cockpit" && plan.sourcePersonalGoal.status === "complete" && tone === "reached" && percent >= 100;
  const outside = !completed && label.length > (variant === "compact" ? 6 : 8);
  return <>
    <span className="goal-summary-dial" aria-hidden="true">
      <svg viewBox="0 0 100 100" focusable="false">
        <circle className="goal-summary-track" cx="50" cy="50" r="44" />
        <circle data-goal-arc="" className="goal-summary-arc" cx="50" cy="50" r="44" pathLength="100"
          strokeDasharray="100" strokeDashoffset={100 - Math.min(100, percent)} />
      </svg>
      {completed ? <span className="goal-reached-check"><Check strokeWidth={3} /></span> : !outside && <span data-goal-percent="" className={label.length > 4 ? "smaller" : undefined}>{label}</span>}
    </span>
    <strong className="goal-summary-kind">{plan.kind.toUpperCase()}</strong>
    <span className="goal-summary-figures">
      {outside && <span data-goal-percent="">{label} · </span>}
      <span data-goal-amount="">{formatMoney(cents, plan.currency)}</span>{variant === "compact" && <> sent of <span data-goal-target="">{formatMoney(plan.goalCents, plan.currency)}</span></>}{variant === "cockpit" && <span className="sr-only" data-goal-target="">{formatMoney(plan.goalCents, plan.currency)}</span>}
    </span>
  </>;
}

export function GoalProgressSummary({ plan, evaluatedOn, scopeKey, hasImportGap, variant = "cockpit", onOpen, animate = true }: Props) {
  const goal = plan.sourcePersonalGoal;
  const { sentCents, status } = goal;
  const tone = goalVisualState(plan, evaluatedOn, animate);
  const evidence = status === "complete" ? "confirmed" : sentCents !== null ? "identified" : "unknown";
  const name = plan.kind.toUpperCase();
  const target = formatMoney(plan.goalCents, plan.currency);
  const deadline = formatDay(plan.deadline);
  const observed = sentCents === null ? "Not established" : formatMoney(sentCents, plan.currency);
  const goalScope = useMemo(() => ({}), [scopeKey, plan.kind, plan.currency, plan.from, plan.deadline, plan.goalCents, plan.beneficiary]);
  const [openedScope, setOpenedScope] = useState<object | null>(null);
  const explanation = status === "complete" ? "This goal counts posted transfers sent to the identified destination."
    : status === "partial" ? "Partial transfer history. The full amount sent is unknown." : "The amount sent has not been established.";
  const description = evidence === "confirmed" && sentCents !== null
    ? `${name}: ${formatContributionPercent(sentCents / plan.goalCents * 100)} of personal goal. ${observed} sent of ${target}.`
    : `${name}: ${sentCents === null ? "Amount sent not established." : observed + " sent."} ${explanation} Personal goal ${target}.`;
  return <><button type="button" aria-haspopup="dialog" className={"goal-summary goal-summary-" + variant} data-goal-kind={plan.kind}
    data-goal-state={evidence} data-goal-tone={tone} aria-label={description + (goalStateLabel[tone] ? " " + goalStateLabel[tone] + "." : "") + " Personal goal due " + deadline + ". View goal details."}
    onClick={event => { noteSheetActivation(event.nativeEvent); setOpenedScope(goalScope); }}>
    {sentCents !== null && (evidence === "confirmed" || variant === "cockpit") ? <ConfirmedFigures plan={plan} sentCents={sentCents} evaluatedOn={evaluatedOn} scope={goalScope} variant={variant} animate={animate} /> : <>
      <span className="goal-summary-dial goal-summary-no-value" aria-hidden="true">-</span>
      <strong className="goal-summary-kind">{name}</strong>
      <span className="goal-summary-figures">
        {evidence === "identified" && <><span data-goal-amount="">{observed}</span> sent · </>}
        <span>{variant === "cockpit" ? "—" : status === "partial" ? "Partial transfer history" : "Not established"}</span>
      </span>
    </>}
  </button>
    <Sheet open={openedScope === goalScope} onClose={() => setOpenedScope(null)} title={name + " personal goal"}
      className="goal-summary-sheet" resetScrollOnOpen
      footer={<button type="button" className="button secondary" onClick={() => { setOpenedScope(null); onOpen(); }}>Open all contributions</button>}>
      <p className="goal-sheet-state">{explanation}</p>
      {hasImportGap && <p>A transaction import was partial during this period. This goal shows coverage for its sending accounts.</p>}
      {goal.warnings.length > 0 && <ul>{[...new Set(goal.warnings.map(transferWarning))].map(warning => <li key={warning}>{warning}</li>)}</ul>}
      <dl className="goal-sheet-facts">
        <div><dt>Transfers sent</dt><dd>{observed}</dd></div>
        <div><dt>Personal goal</dt><dd>{target} {plan.currency}</dd></div>
        {evidence === "confirmed" && sentCents !== null && <div><dt>Progress</dt><dd>{new Intl.NumberFormat("en-CA", { style: "percent", maximumFractionDigits: 2 }).format(sentCents / plan.goalCents)}</dd></div>}
        <div><dt>Goal deadline</dt><dd><time dateTime={plan.deadline}>{deadline}</time></dd></div>
        {plan.from && <div><dt>Period starts</dt><dd><time dateTime={plan.from}>{formatDay(plan.from)}</time></dd></div>}
        <div><dt>Evaluated on</dt><dd><time dateTime={evaluatedOn}>{formatDay(evaluatedOn)}</time></dd></div>
      </dl>
    </Sheet>
  </>;
}
