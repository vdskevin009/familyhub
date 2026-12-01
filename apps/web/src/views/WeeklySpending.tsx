import { useMemo, useRef, type CSSProperties } from "react";
import type { FinanceState } from "../../../worker/src/finance-model";
import { weeklySpending, weeklySpendingHref, type SpendingWeek, type WeeklySpendingModel } from "../finance-weekly-spending";
import { useWeeklyMotion, useWeeklyReveal } from "../weekly-motion";
import "../weekly-spending.css";

const shortDate = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
const longDate = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const dateLabel = (date: string, year = false) => (year ? longDate : shortDate).format(new Date(date + "T12:00:00Z"));
const moneyFormats = new Map<string, Intl.NumberFormat>();
export function money(cents: number, currency: string, short = false) {
  const compact = short && Math.abs(cents) >= 100_000;
  const key = currency + (compact ? "-short" : "");
  let formatter = moneyFormats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-CA", { style: "currency", currency, notation: compact ? "compact" : "standard",
      minimumFractionDigits: 0, maximumFractionDigits: compact ? 1 : 2 });
    moneyFormats.set(key, formatter);
  }
  return formatter.format(cents / 100);
}
export const displayedCents = (cents: number, progress: number) => Math.round(cents * progress) || 0;

export function comparison(week: SpendingWeek, currency: string) {
  if (week.delta === null) return null;
  if (week.delta === 0) return "Same observed net as the previous week";
  return money(Math.abs(week.delta), currency) + (week.delta < 0 ? " less" : " more") + " than the previous week in this register";
}
export function WeekBars({ model, selected, onSelect, progress = 1 }: { model: WeeklySpendingModel; selected: string; onSelect?: (date: string) => void; progress?: number }) {
  const amounts = model.weeks.map(w => w.cents ?? 0);
  const high = Math.max(0, ...amounts), low = Math.min(0, ...amounts), span = high - low || 1;
  const baseline = high === 0 && low === 0 ? 100 : high / span * 100;
  return <ol className="weekly-bars" aria-label="Four weeks of observed net spending">
    {model.weeks.map(week => {
      const value = week.cents;
      const height = value === null ? 0 : Math.abs(value / span) * 100;
      const drawn = value === null ? null : displayedCents(value, progress);
      const selectedWeek = selected === week.to;
      const label = dateLabel(week.to, true) + ", " + (value === null ? "not established" : money(value, model.currency) + " " + model.currency + " observed");
      const contents = <><span className="weekly-bar-amount" aria-hidden="true" data-visual-cents={drawn ?? undefined}>{drawn === null ? "—" : money(drawn, model.currency, true)}</span>
        <span className="weekly-bar-plot" aria-hidden="true"><span className="weekly-axis" style={{top: baseline + "%"}}/>
          {value !== null && <span className={"weekly-column" + (value === 0 ? " is-zero" : "")}
            style={{top: (value > 0 ? baseline - height : baseline) + "%", height: height + "%",
              transformOrigin: value > 0 ? "bottom" : "top", transform: value === 0 || value === drawn ? undefined : `scaleY(${Math.abs((drawn ?? 0) / value)})`}}/>}</span>
        <span className="weekly-bar-date">{dateLabel(week.to)}</span></>;
      return <li key={week.to} data-selected={selectedWeek} data-known={value !== null}>{onSelect ?
        <button type="button" className="weekly-bar" aria-pressed={selectedWeek} aria-label={label} onClick={() => onSelect(week.to)}>{contents}</button> :
        <span className="weekly-bar" role="img" aria-label={label}>{contents}</span>}</li>;
    })}
  </ol>;
}

export function WeeklyChartSkeleton() {
  return <div className="weekly-bars weekly-bars-skeleton" aria-hidden="true">
    {[35, 61, 43, 84].map(height => <span className="weekly-bar" key={height}>
      <i className="weekly-skeleton-label" /><span className="weekly-bar-plot">
        <i className="weekly-column" style={{ bottom: 0, height: height + "%" }} />
      </span><i className="weekly-skeleton-label" />
    </span>)}
  </div>;
}

export function WeeklySpendingPreview({ state, status, reloading, onOpen }: {
  state: FinanceState | null; status?: string; reloading?: boolean; onOpen?: () => void;
}) {
  const motion = useWeeklyMotion();
  const model = useMemo(() => state ? weeklySpending(state, { sourcesUnavailable: true }) : motion?.seed ?? null, [state, motion]);
  const last = model?.weeks.at(-1);
  const link = useRef<HTMLAnchorElement>(null);
  const hasData = model?.weeks.some(week => week.cents !== null) ?? false;
  const loading = Boolean(reloading || (status === "loading" && !hasData));
  const {progress, pending} = useWeeklyReveal(link, "preview", hasData && !loading, status !== "error");
  const cents = last?.cents ?? null;
  if (loading) return <section className="weekly-preview weekly-shared-surface" aria-busy="true" aria-label="Weekly spending">
    <div className="weekly-topline"><h2>Weekly spending</h2><span className="weekly-skeleton-value" aria-hidden="true" /></div>
    <span className="sr-only" role="status">Loading weekly spending</span>
    <WeeklyChartSkeleton />
  </section>;
  const caption = status === "error" && model?.through ? "Refresh failed. Showing the last available week."
    : hasData ? "Coverage not verified. Open for details." : "Spending records unavailable.";
  return <a ref={link} href={weeklySpendingHref} className="weekly-preview weekly-shared-surface"
    style={pending ? { "--weekly-opacity": .25 + .75 * progress, "--weekly-drift": `${(1 - progress) * 20}px` } as CSSProperties : undefined}
    aria-label="Explore weekly spending" aria-describedby="today-weekly-description" data-weekly-revealing={pending || undefined}
    onClick={event => {
      if (!onOpen || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (motion) {
        motion.seed = model;
        if (hasData) motion.revealed.add("preview");
      }
      onOpen();
    }}>
    <div className="weekly-topline"><h2>Weekly spending</h2><strong aria-hidden="true">{cents !== null && model ? money(displayedCents(cents, progress), model.currency) : "Not established"}</strong></div>
    <span className="weekly-visually-hidden" id="today-weekly-description">{last && `Week ending ${dateLabel(last.to, true)}. `}{cents !== null && model ? money(cents, model.currency) : "Not established"}. {caption}</span>
    {last && model && <WeekBars model={model} selected={last.to} progress={progress}/>}
    {(status === "error" || !hasData) && <p className="weekly-preview-note" role="status">{caption}</p>}
  </a>;
}