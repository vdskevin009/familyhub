import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  contributionGoalEvidence,
  contributionSourceDay,
  formatContributionPercent,
  type ContributionCard,
} from "../contributions";
import { Sheet, noteSheetActivation } from "./primitives";
import "./goal-progress-summary.css";

type Props = {
  plan: ContributionCard;
  evaluatedOn: string;
  scopeKey: string | object;
  variant?: "cockpit" | "compact";
  onOpen: () => void;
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

/** Keep one visual amount for the arc, the amount label and the percentage.
 *  A scope change snaps during render, before an old value could be painted.
 */
function useConfirmedCents(amount: number, scope: object, sourceDay: string, evaluatedOn: string) {
  const [display, setDisplay] = useState({ scope, cents: amount });
  const previous = useRef({ scope, cents: amount, sourceDay, evaluatedOn });

  useLayoutEffect(() => {
    const prior = previous.current;
    const next = { scope, cents: amount, sourceDay, evaluatedOn };
    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    function finish() {
      cancelAnimationFrame(frame);
      previous.current = next;
      setDisplay(last => last.scope === scope && last.cents === amount ? last : { scope, cents: amount });
    }

    if (prior.scope !== scope || prior.cents === amount || prefersReduced.matches ||
        sourceDay < prior.sourceDay || evaluatedOn < prior.evaluatedOn) {
      finish();
      return;
    }

    const from = prior.cents;
    const start = performance.now();
    // Each new update starts from the actually drawn figure, even if the preceding one was interrupted.
    function paint(now: number) {
      const progress = Math.min(1, Math.max(0, (now - start) / 320));
      if (progress === 1) { finish(); return; }
      const eased = 1 - (1 - progress) ** 3;
      const cents = Math.round(from + (amount - from) * eased);
      previous.current = { ...next, cents };
      setDisplay({ scope, cents });
      frame = requestAnimationFrame(paint);
    }
    const preferenceChanged = () => { if (prefersReduced.matches) finish(); };
    prefersReduced.addEventListener("change", preferenceChanged);
    frame = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(frame);
      prefersReduced.removeEventListener("change", preferenceChanged);
    };
  }, [amount, scope, sourceDay, evaluatedOn]);

  return display.scope === scope ? display.cents : amount;
}

function ConfirmedFigures({ plan, evaluatedOn, scope, variant }: Pick<Props, "plan" | "evaluatedOn" | "variant"> & {scope: object}) {
  const cents = useConfirmedCents(plan.identifiedCents, scope, contributionSourceDay(plan.sourceAsOf)!, evaluatedOn);
  const percent = cents / plan.goalCents * 100;
  const label = formatContributionPercent(percent);
  // Exceptionally large percentages need room outside the circle at either density.
  const outside = label.length > (variant === "compact" ? 6 : 8);
  return <>
    <span className="goal-summary-dial" aria-hidden="true">
      <svg viewBox="0 0 100 100" focusable="false">
        <circle className="goal-summary-track" cx="50" cy="50" r="44" />
        <circle data-goal-arc="" className="goal-summary-arc" cx="50" cy="50" r="44" pathLength="100"
          strokeDasharray="100" strokeDashoffset={100 - Math.min(100, percent)} />
      </svg>
      {!outside && <span data-goal-percent="" className={label.length > 4 ? "smaller" : undefined}>{label}</span>}
    </span>
    <strong className="goal-summary-kind">{plan.kind.toUpperCase()}</strong>
    <span className="goal-summary-figures">
      {outside && <span data-goal-percent="">{label} · </span>}
      <span data-goal-amount="">{formatMoney(cents, plan.currency)}</span> of <span data-goal-target="">{formatMoney(plan.goalCents, plan.currency)}</span>
    </span>
  </>;
}

export function GoalProgressSummary({ plan, evaluatedOn, scopeKey, variant = "cockpit", onOpen }: Props) {
  const evidence = contributionGoalEvidence(plan, evaluatedOn);
  const name = plan.kind.toUpperCase();
  const target = formatMoney(plan.goalCents, plan.currency);
  const deadline = formatDay(plan.deadline);
  const observed = formatMoney(plan.identifiedCents, plan.currency);
  const sourceDate = contributionSourceDay(plan.sourceAsOf);
  const goalScope = useMemo(() => ({}), [scopeKey, plan.kind, plan.currency, plan.deadline, plan.goalCents, plan.beneficiary]);
  const [openedScope, setOpenedScope] = useState<object | null>(null);
  let explanation: string;
  if (evidence === "confirmed") {
    explanation = formatContributionPercent(plan.identifiedCents / plan.goalCents * 100) + " of this personal goal is confirmed in the contribution register.";
  } else if (plan.warnings.includes("source-unavailable")) {
    explanation = "The contribution source is unavailable. Overall progress is unknown.";
  } else if (plan.kind === "resp" && !plan.beneficiaryConfirmed) {
    explanation = "The beneficiary still needs confirmation. Overall progress is unknown.";
  } else if (plan.attribution !== "confirmed") {
    explanation = "The contribution allocation still needs confirmation. Overall progress is unknown.";
  } else if (sourceDate && sourceDate > evaluatedOn) {
    explanation = "The source date falls after the evaluation date. Overall progress is unknown.";
  } else {
    explanation = "The available evidence does not establish complete progress for this goal.";
  }
  let description: string;
  if (evidence === "confirmed") {
    const percent = formatContributionPercent(plan.identifiedCents / plan.goalCents * 100);
    description = name + ": " + percent + " of personal goal. " + observed + " identified of " + target + ".";
  } else if (evidence === "identified") {
    description = name + ": " + observed + " identified. Overall progress unconfirmed. Personal goal " + target + ".";
  } else {
    description = name + ": progress unconfirmed.";
  }
  return <><button type="button" aria-haspopup="dialog" className={"goal-summary goal-summary-" + variant} data-goal-kind={plan.kind}
    data-goal-state={evidence} aria-label={description + " Personal goal due " + deadline + ". View goal details."}
    onClick={event => { noteSheetActivation(event.nativeEvent); setOpenedScope(goalScope); }}>
    {evidence === "confirmed" ? <ConfirmedFigures plan={plan} evaluatedOn={evaluatedOn} scope={goalScope} variant={variant} /> : <>
      <span className="goal-summary-dial goal-summary-no-value" aria-hidden="true">—</span>
      <strong className="goal-summary-kind">{name}</strong>
      <span className="goal-summary-figures">
        {evidence === "identified" && <><span data-goal-amount="">{observed}</span> identified · </>}
        <span>{plan.warnings.includes("source-unavailable") ? "Source unavailable" : "Progress unconfirmed"}</span>
      </span>
    </>}
    {variant === "cockpit" && <span className="goal-summary-deadline">Goal due <time dateTime={plan.deadline}>{deadline}</time></span>}
  </button>
    <Sheet open={openedScope === goalScope} onClose={() => setOpenedScope(null)} title={name + " personal goal"}
      className="goal-summary-sheet" resetScrollOnOpen
      footer={<button type="button" className="button secondary" onClick={() => { setOpenedScope(null); onOpen(); }}>Open all contributions</button>}>
      <p className="goal-sheet-state">{explanation}</p>
      <dl className="goal-sheet-facts">
        <div><dt>Identified contributions</dt><dd>{evidence === "unknown" ? "Unconfirmed" : observed}</dd></div>
        <div><dt>Personal goal</dt><dd>{target} {plan.currency}</dd></div>
        <div><dt>Goal deadline</dt><dd><time dateTime={plan.deadline}>{deadline}</time></dd></div>
        <div><dt>Source</dt><dd>Paired contribution register</dd></div>
        <div><dt>Source date</dt><dd>{sourceDate ? <time dateTime={sourceDate}>{formatDay(sourceDate)}</time> : "Unconfirmed"}</dd></div>
        <div><dt>Evaluated on</dt><dd><time dateTime={evaluatedOn}>{formatDay(evaluatedOn)}</time></dd></div>
      </dl>
    </Sheet>
  </>;
}
