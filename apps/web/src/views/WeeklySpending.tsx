import { useMemo } from "react";
import type { FinanceState } from "../../../worker/src/finance-model";
import { weeklySpending, weeklySpendingHref, type SpendingWeek, type WeeklySpendingModel } from "../finance-weekly-spending";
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
export function comparison(week: SpendingWeek, currency: string) {
  if (week.delta === null) return null;
  if (week.delta === 0) return "Same observed net as the previous week";
  return money(Math.abs(week.delta), currency) + (week.delta < 0 ? " less" : " more") + " than the previous week in this register";
}
export function WeekBars({ model, selected, onSelect }: { model: WeeklySpendingModel; selected: string; onSelect?: (date: string) => void }) {
  const amounts = model.weeks.map(w => w.cents ?? 0);
  const high = Math.max(0, ...amounts), low = Math.min(0, ...amounts), span = high - low || 1;
  const baseline = high === 0 && low === 0 ? 100 : high / span * 100;
  return <ol className="weekly-bars" aria-label="Four weeks of observed net spending">
    {model.weeks.map(week => {
      const value = week.cents;
      const height = value === null ? 0 : Math.abs(value / span) * 100;
      const selectedWeek = selected === week.to;
      const label = dateLabel(week.to, true) + ", " + (value === null ? "not established" : money(value, model.currency) + " " + model.currency + " observed");
      const contents = <><span className="weekly-bar-amount">{value === null ? "—" : money(value, model.currency, true)}</span>
        <span className="weekly-bar-plot" aria-hidden="true"><span className="weekly-axis" style={{top: baseline + "%"}}/>
          {value !== null && <span className={"weekly-column" + (value === 0 ? " is-zero" : "")}
            style={{top: (value > 0 ? baseline - height : baseline) + "%", height: height + "%"}}/>}</span>
        <span className="weekly-bar-date">{dateLabel(week.to)}</span></>;
      return <li key={week.to} data-selected={selectedWeek} data-known={value !== null}>{onSelect ?
        <button type="button" className="weekly-bar" aria-pressed={selectedWeek} aria-label={label} onClick={() => onSelect(week.to)}>{contents}</button> :
        <span className="weekly-bar" aria-label={label}>{contents}</span>}</li>;
    })}
  </ol>;
}

export function WeeklySpendingPreview({ state, onOpen }: { state: FinanceState; onOpen?: () => void }) {
  const model = useMemo(() => weeklySpending(state, { sourcesUnavailable: true }), [state]);
  const last = model.weeks.at(-1);
  return <a href={weeklySpendingHref} className="weekly-preview" onClick={event => {
    if (!onOpen || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault(); onOpen();
  }}>
    <div className="weekly-topline"><h2>Weekly spending</h2><strong>{last?.cents != null ? money(last.cents, model.currency) : "Not established"}</strong></div>
    {last ? <><p>Week ending {dateLabel(last.to, true)}{last.delta !== null && " · " + comparison(last, model.currency)}</p>
      <WeekBars model={model} selected={last.to}/><p>Saved register only · {model.currency}. {last.cents === null ? "No posted spending established." : "Coverage is unverified."}</p></> : <p>No dated spending register is available.</p>}
    <span className="weekly-preview-action">Explore weekly spending</span>
  </a>;
}
