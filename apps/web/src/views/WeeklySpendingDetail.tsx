import { ExpenseGroups, SavingsCard } from "./SpendingBreakdown";
import { savingsComposition, type ReviewRow } from "../finance-review";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FinanceState } from "../../../worker/src/finance-model";
import { transactionLabel, type reconcileFinanceRegister } from "../finance-register";
import { weeklySpending, type SpendingWeek, type WeeklySpendingModel } from "../finance-weekly-spending";
import { useWeeklyMotion, useWeeklyReveal } from "../weekly-motion";
import { useFinanceDialogHistory } from "../use-finance-dialog-history";
import { localToday, monthEnd } from "../finance-trends";
import { Sheet } from "../ui/primitives";
import { comparison, dateLabel, displayedCents, money, WeekBars, WeeklyChartSkeleton } from "./WeeklySpending";

function scopeLabel(model: WeeklySpendingModel, week: SpendingWeek) {
  if (week.cents === null) return "No posted spending is established for this scope.";
  return (week.limited ? "Partial observations" : "Observed in the register") + " · " +
    (model.accountName === "All accounts" ? week.observedAccounts.length + (week.observedAccounts.length === 1 ? " observed account" : " observed accounts") : model.accountName) + " · " + model.currency;
}

type WeeklyProps = {
  state: FinanceState; prepared: ReviewRow[]; accountId: string; currency: string; register: ReturnType<typeof reconcileFinanceRegister>;
  sourcesUnavailable: boolean; registerReadFailed: boolean; refreshing: boolean; scopeKey: object; throughMonth?: string; loading?: boolean; children?: ReactNode;
};
export default function WeeklySpending({ state, prepared, register, accountId, currency, sourcesUnavailable, registerReadFailed, refreshing, scopeKey, throughMonth, loading, children }: WeeklyProps) {
  const today = localToday(), upperBound = throughMonth ? monthEnd(throughMonth) : today;
  const cutoff = upperBound < today ? upperBound : today;
  const current = useMemo(() => weeklySpending(state, {prepared, register, accountId, currency, sourcesUnavailable, today:cutoff}), [state, prepared, register, accountId, currency, sourcesUnavailable, cutoff]);
  const lastRead = useRef<{scopeKey: object; accountId: string; currency: string; cutoff: string; model: WeeklySpendingModel} | null>(null);
  const cached = lastRead.current;
  const sameScope = cached?.scopeKey === scopeKey && cached.accountId === accountId && cached.currency === currency && cached.cutoff === cutoff;
  const motion = useWeeklyMotion();
  const seed = motion?.seed;
  const useSeed = Boolean((refreshing || registerReadFailed) && current.weeks.length === 0 &&
    (cutoff === today || seed?.through?.slice(0,7) === throughMonth) && seed?.currency === currency && !accountId && seed.weeks.length > 0);
  const model = useSeed && seed ? seed : refreshing && sameScope && cached.model.weeks.length > 0 ? cached.model : current;
  const board = useRef<HTMLDivElement>(null);
  const {progress} = useWeeklyReveal(board, "detail", model.weeks.some(item => item.cents !== null), !registerReadFailed);
  useEffect(() => {
    if (!refreshing) lastRead.current = {scopeKey, accountId, currency, cutoff, model: current};
    else if (!sameScope) lastRead.current = null;
  }, [accountId, currency, current, cutoff, refreshing, sameScope, scopeKey]);
  const [selections, setSelections] = useState<Record<string,string>>({});
  const selectedDate = selections[throughMonth ?? "latest"];
  const setSelectedDate = (date: string) => setSelections(previous => ({ ...previous, [throughMonth ?? "latest"]:date }));
  const [detail, setDetail] = useState(false);
  const [showRows, setShowRows] = useState(false);
  const close = () => { setShowRows(false); setDetail(false); };
  useFinanceDialogHistory(detail, close);
  const week = model.weeks.find(item => item.to === selectedDate) ?? model.weeks.at(-1);
  const change = week ? comparison(week, currency) : null;
  const orderedRows = useMemo(() => detail && showRows && week ? [...week.included].sort((a,b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)) : [], [detail,showRows,week]);
  return <section className="weekly-domain" aria-labelledby="weekly-title">
    <div className="weekly-domain-head"><h2 id="weekly-title" tabIndex={-1}>Weekly spending</h2><span role="status">{refreshing && model.weeks.length > 0 ? "Updating · " : ""}{currency}</span></div>
    {week ? <>
      <div ref={board} className="weekly-board weekly-shared-surface">
        <h3>Expenses</h3>
        <strong className="weekly-net"><span aria-hidden="true">{week.cents === null ? "Not established" : money(displayedCents(week.cents, progress),currency)}</span><span className="weekly-visually-hidden">{week.cents === null ? "Not established" : money(week.cents,currency)}</span></strong>
        <p className="weekly-comparison">{change || scopeLabel(model,week)}</p>
        <ExpenseGroups rows={week.included} register={register} currency={currency} />
        <WeekBars model={model} selected={week.to} onSelect={setSelectedDate} progress={progress}/>
        <p className="weekly-caption">{registerReadFailed && !refreshing && model.through ? "Last available register through " + dateLabel(model.through, true) + ". Refresh failed." : useSeed ? "Showing the last saved register while updating." : change ? scopeLabel(model,week) : "Posted spending less refunds · " + model.accountName}</p>
      </div>
      <SavingsCard composition={savingsComposition(prepared,week.from> (state.data?.scope.from ?? "") ? week.from : state.data!.scope.from,week.to,accountId,currency)} currency={currency} label="Weekly savings" period={dateLabel(week.from)+" – "+dateLabel(week.to)} />
      <div className="weekly-controls">
        <button type="button" className="button secondary" aria-haspopup="dialog" onClick={() => setDetail(true)}>Week details</button></div>
      <Sheet open={detail} onClose={close} title="Weekly spending details" resetScrollOnOpen>
        {detail && <div className="weekly-detail"><p className="weekly-period">{dateLabel(week.from, true)} – {dateLabel(week.to, true)}</p>
          <strong>{week.cents === null ? "Not established" : money(week.cents, currency) + " " + currency}</strong><p>{scopeLabel(model,week)}</p>
          <p>Source: saved transaction register. Imported through {dateLabel(model.through!,true)}. Posted spending and refunds use their transaction dates. Pending items, transfers, income and investments are excluded.</p>
          {!week.bounded && <p>The imported date ranges do not cover every account across this week.</p>}
          {week.unresolved > 0 && <p>{week.unresolved} source transaction(s) awaiting reconciliation are excluded.</p>}
          {week.hasPending && <p>Pending observations are excluded from this week.</p>}
          {week.needsReview && <p>Some transactions still require a spending decision.</p>}
          {week.sourcesUnavailable && <p>Some register or matching evidence could not be verified.</p>}
          <p>Imported dates do not establish complete account history. Amounts use the register’s current classifications.</p>
          <table><caption>Observed net by week · {currency}</caption><thead><tr><th scope="col">Week ending</th><th scope="col">Observed net</th></tr></thead><tbody>
            {model.weeks.map(w => <tr key={w.to}><th scope="row">{dateLabel(w.to,true)}</th><td>{w.cents === null ? "Not established" : money(w.cents,currency)}</td></tr>)}
          </tbody></table>
          {week.included.length > 0 && <details onToggle={event => setShowRows(event.currentTarget.open)}><summary>Included transactions ({week.included.length})</summary><ul>{orderedRows.map(row =>
            <li key={row.id}><span>{transactionLabel(row)} · {dateLabel(row.date)}</span><strong>{money(row.outflowCents,currency)}</strong></li>)}</ul></details>}
        </div>}
      </Sheet>
    </> : loading ? <div className="weekly-board weekly-shared-surface" aria-busy="true">
      <span className="sr-only" role="status">Loading weekly spending</span>
      <span className="weekly-skeleton-value" aria-hidden="true" /><WeeklyChartSkeleton />
    </div> : <p className="weekly-unavailable weekly-shared-surface" role="status">Weekly spending is not established. A dated register of posted transactions is needed.</p>}
    {children}
  </section>;
}
