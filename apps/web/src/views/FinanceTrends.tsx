import { useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAnimatedGoalCents } from "../ui/useAnimatedGoalCents";
import { expenseCategories, type ExpenseCategory, type FinanceState } from "../../../worker/src/finance-model";
import { baselineWindowMonths, monthEnd, type SpendingTrend } from "../finance-trends";
import { gapsInPeriod } from "../finance-import-coverage";
import FinanceImportNotice from "./FinanceImportNotice";
import { Sheet } from "../ui/primitives";
import { useFinanceDialogHistory } from "../use-finance-dialog-history";
import { attributeSpendingDifference, leadingSpendingDifferences } from "../finance-trend-attribution";
import { displayFinanceCapture, FinanceCollectionNote } from "./FinanceCollectionNote";
import InfoPopover from "../ui/InfoPopover";
import { financeMonthLabel as monthName } from "./FinanceMonthRail";
import "../finance-trends.css";

const money = (cents: number | null, currency: string) => cents === null ? "Unavailable" : new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(cents / 100);


/** Signed observed amounts on a common annual scale, never a goal or progress ring. */
export function Gauge({ actual, baseline, scale }: { actual: number | null; baseline: number | null; scale?: number }) {
    const maximum = Math.max(1, scale ?? Math.max(Math.abs(actual ?? 0), Math.abs(baseline ?? 0)));
    const position = (value: number) => 60 + Math.max(-1, Math.min(1, value / maximum)) * 55;
    return <svg className="trend-history-bars" viewBox="0 0 120 42" aria-hidden="true">
        <line x1="5" x2="115" y1="21" y2="21" stroke="var(--line)" />
        <line x1="60" x2="60" y1="2" y2="36" stroke="var(--muted)" />
        {actual !== null && actual !== 0 && <rect className="trend-observed-bar" x={Math.min(60, position(actual))} y="5" width={Math.max(1, Math.abs(position(actual) - 60))} height="10" rx="2" fill="var(--green)" />}
        {baseline !== null && baseline !== 0 && <rect className="trend-history-bar" x={Math.min(60, position(baseline))} y="26" width={Math.max(1, Math.abs(position(baseline) - 60))} height="7" rx="1" fill="none" stroke="var(--muted)" strokeDasharray="3 2" />}
        <text x="60" y="42" textAnchor="middle" fill="var(--muted)" fontSize="7">0</text>
    </svg>;
}

function TrendAmount({ cents, currency }: { cents: number | null; currency: string }) {
    const scope = useMemo(() => ({}), []);
    const animated = useAnimatedGoalCents(cents ?? 0, scope, "", cents !== null);
    return <strong className="trend-total" data-trend-actual={cents ?? "unknown"}>
        <span aria-hidden="true">{money(cents === null ? null : animated, currency)}</span>
        <span className="sr-only">{money(cents, currency)}</span>
    </strong>;
}

export function FinanceTrendsSkeleton({ month, placeholderRail = false }: { month?: string; placeholderRail?: boolean }) {
    return <>
      {placeholderRail && <div className="trend-loading-rail" aria-hidden="true"><i className="trend-placeholder" /><i className="trend-placeholder" /></div>}
      <div className="finance-trends view-stack" role="status" aria-label="Loading spending trends">
        <span className="sr-only">Loading spending trends</span>
        <div className="trend-overview-stack" aria-hidden="true">
            <section className="surface view-stack trend-overview">
                <div className="trend-headline">
                    {month ? <h2>{monthName(month)}</h2> : <i className="trend-placeholder trend-placeholder-heading" />}
                    <div className="trend-month-totals"><div><small>Expenses</small><i className="trend-placeholder trend-placeholder-total" /></div><div><small>Savings</small><i className="trend-placeholder trend-placeholder-total" /></div></div>
                    <i className="trend-placeholder trend-placeholder-delta" />
                </div>
                <div className="trend-placeholder trend-placeholder-chart" />
                
            <section className="trend-day-explorer">
                <div className="trend-scrub-readout"><strong>Explore by day</strong></div>
                <div className="trend-placeholder trend-placeholder-controls" />
            </section></section>
        </div>
      </div>
    </>;
}

export function DailyCurve({ trend, currency, month, heading }: {
    trend: {elapsedDays: number; daily: {day:number; actualCents:number|null; baselineCents:number|null; savingsCents?:number|null}[]}; currency: string; month?: string; heading?: ReactNode;
}) {
    const [selection, setSelection] = useState<number | null>(null);
    const touch = useRef<{id:number; x:number; y:number; horizontal:boolean} | null>(null);
    const compact = heading !== undefined;
    const lastDay = Math.min(trend.elapsedDays, trend.daily.length, month ? Number(monthEnd(month).slice(8)) : Infinity);
    const current = Math.max(1, Math.min(lastDay, selection ?? lastDay));
    const selected = selection === null ? null : trend.daily.find(day => day.day === current) ?? null;
    const labelDay = (day: number) => month ? new Intl.DateTimeFormat("en-CA", {month:"short", day:"numeric", timeZone:"UTC"}).format(new Date(`${month}-${String(day).padStart(2,"0")}T12:00:00Z`)) : `Day ${day}`;
    const values = trend.daily.flatMap(d => compact ? [d.actualCents, d.savingsCents ?? null] : [d.actualCents, d.baselineCents]).filter((v): v is number => v !== null);
    const chartDays = Math.max(1, compact ? lastDay : trend.daily.length);
    const low = Math.min(0, ...values), high = Math.max(1, ...values), height = 160, width = 360;
    const y = (v: number) => 10 + height - (v - low) / (high - low) * height;
    const x = (day: number) => 8 + (day - 1) / Math.max(1, chartDays - 1) * (width - 16);
    function series(key: "actualCents" | "baselineCents" | "savingsCents") {
        const segments: { x: number; y: number }[][] = [];
        let next = true;
        for (const day of trend.daily) {
            const v = day[key];
            if (v == null) { next = true; continue; }
            if (next) { segments.push([]); next = false; }
            segments.at(-1)!.push({ x: x(day.day), y: y(v) });
        }
        return segments;
    }
    const actual = series("actualCents"), baseline = compact ? [] : series("baselineCents");
    const path = (points: { x: number; y: number }[]) => points.map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`).join(" ");
    const scrub = (event: PointerEvent<SVGSVGElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        const point = ((event.clientX - box.left) / Math.max(1,box.width) * width - 8) / (width - 16);
        setSelection(Math.max(1, Math.min(lastDay, 1 + Math.round(point * (chartDays - 1)))));
    };
    const hasPlot = Boolean(values.length && lastDay);
    const plottedValue = trend.daily.find(day => day.day === current)?.actualCents ?? null;
    const labelAxis = (v: number) => new Intl.NumberFormat("en-CA", {notation:"compact", maximumFractionDigits:1, style:"currency", currency}).format(v / 100);
    const chartLabels = [...new Set([1, Math.ceil(chartDays / 2), chartDays])];
    const tags = selected ? [
        {key:"expense",value:selected.actualCents},
        {key:"saving",value:selected.savingsCents ?? null},
    ].filter((tag): tag is {key:string;value:number}=>tag.value!==null)
     .map(tag=>({...tag,top:Math.max(10,Math.min(90,100*y(tag.value)/180))})).sort((a,b)=>a.top-b.top) : [];
    if (tags.length===2 && tags[1].top-tags[0].top < 22) {
        const middle = Math.max(22,Math.min(78,(tags[0].top+tags[1].top)/2));
        tags[0].top=middle-11; tags[1].top=middle+11;
    }
    const graph = hasPlot ? <figure className="trend-curve">
        <div className="trend-plot">
            <div className="trend-y-labels" aria-hidden="true"><span>{labelAxis(high)}</span><span>{labelAxis((high + low) / 2)}</span><span>{labelAxis(low)}</span></div>
            <div className="trend-plot-stage">
                <svg viewBox="0 0 360 180" preserveAspectRatio="none" className="trend-scrub-plot" role="img"
                    aria-label={compact ? "Cumulative expenses and savings. Use Explore by day for exact values." : "Observed daily totals and baseline. Exact values are available in Daily values."}
                    onPointerDown={event => {
                        if (!event.isPrimary || event.button !== 0) return;
                        touch.current = {id:event.pointerId, x:event.clientX, y:event.clientY, horizontal:event.pointerType !== "touch"};
                        if (event.pointerType !== "touch") { event.currentTarget.setPointerCapture(event.pointerId); scrub(event); }
                    }}
                    onPointerMove={event => {
                        const drag = touch.current;
                        if (!drag || drag.id !== event.pointerId) return;
                        if (!drag.horizontal) {
                            const horizontal = Math.abs(event.clientX-drag.x), vertical = Math.abs(event.clientY-drag.y);
                            if (vertical >= 8 && vertical > horizontal) { touch.current = null; return; }
                            if (horizontal < 8 || horizontal <= vertical) return;
                            drag.horizontal = true;
                        }
                        scrub(event);
                    }}
                    onPointerUp={event => { if (touch.current?.id === event.pointerId) { scrub(event); touch.current = null; } }}
                    onPointerCancel={() => { touch.current = null; }} onLostPointerCapture={() => { touch.current = null; }}>
                    {[low, (high + low) / 2, high].map(v => <line key={v} x1="8" x2="352" y1={y(v)} y2={y(v)} stroke="var(--line)" />)}
                    {baseline.map((segment, i) => <path key={i} d={path(segment)} fill="none" stroke="var(--muted)" strokeWidth="2" strokeDasharray="6 4" />)}
                    <g className="trend-observed-curve">
                        {actual.map((segment, i) => {
                            const first = segment[0], end = segment.at(-1)!;
                            return <g key={i}>
                                {compact && segment.length > 1 && <path className="trend-curve-area" d={path(segment) + ` L${end.x},${y(0)} L${first.x},${y(0)} Z`} />}
                                <path className="trend-curve-stroke" d={path(segment)} fill="none" stroke={compact ? "var(--trend-expense,#3675ae)" : "var(--green)"} strokeWidth="3" vectorEffect="non-scaling-stroke" />
                                {(!compact || segment.length === 1) && <circle cx={end.x} cy={end.y} r="4" fill="var(--green)" />}
                            </g>;
                        })}
                    </g>
                    {compact && series("savingsCents").map((segment, index) => <g key={index}>
                        <path d={path(segment)} fill="none" stroke="var(--green)" strokeWidth="2.5" strokeDasharray="5 3" />
                        <circle cx={segment[0].x} cy={segment[0].y} r="2" fill="var(--green)" />
                    </g>)}
                    {selected && <><line x1={x(selected.day)} x2={x(selected.day)} y1="6" y2="174" className="trend-crosshair" />
                        {selected.actualCents !== null && <circle cx={x(selected.day)} cy={y(selected.actualCents)} r="5" className="trend-selected-point" />}</>}
                </svg>
                {compact && selected && tags.map(tag=><span key={tag.key} aria-hidden="true" data-point-tag={tag.key} className={tag.key==="expense"?"trend-chart-value trend-point-tag":"trend-point-tag"} style={{left:x(selected.day)/width*100+"%",top:tag.top+"%",transform:"translate("+(-x(selected.day)/width*100)+"%, -50%)"}}>{money(tag.value,currency)}</span>)}
            </div>
        </div>
        <div className="trend-x-labels" aria-hidden="true">{chartLabels.map(day => <span key={day}>{day}</span>)}</div>
        {!compact && <figcaption className="trend-legend"><span className="trend-key actual">Observed cumulative spending</span><span className="trend-key typical">Baseline {baseline.length ? "available" : "unavailable"}</span></figcaption>}
    </figure> : <div className="trend-empty-chart"><p>No observed daily totals for this month.</p></div>;
    const savings = trend.daily.find(day => day.day === current)?.savingsCents ?? null;
    const explorer = hasPlot && <section className="trend-day-explorer" aria-label="Daily spending explorer">
            <div className="trend-scrub-readout">
                <strong>Explore by day</strong>
                <time dateTime={month ? `${month}-${String(current).padStart(2,"0")}` : undefined}>{labelDay(current)}</time>
                {selection !== null && <strong className={compact ? "sr-only" : undefined}>{money(plottedValue, currency)}</strong>}
            </div>
            <div className="trend-day-controls">
                <button type="button" className="icon-button" aria-label="Previous day" disabled={current <= 1} onClick={() => setSelection(current-1)}><ChevronLeft size={18} aria-hidden="true" /></button>
                <input type="range" aria-label="Explore by day" min={1} max={lastDay} value={current} disabled={lastDay <= 1}
                    onChange={event => setSelection(Number(event.target.value))}
                    aria-valuetext={labelDay(current) + ", expenses " + money(plottedValue,currency) + (compact ? ", savings " + money(savings,currency) : "")} />
                <button type="button" className="icon-button" aria-label="Next day" disabled={current >= lastDay} onClick={() => setSelection(current+1)}><ChevronRight size={18} aria-hidden="true" /></button>
            </div>
        </section>;
    return <>
        {compact ? <section className="surface view-stack trend-overview" aria-label="Monthly summary">{heading}{graph}
          
          {explorer}</section> : <>{graph}{explorer}</>}
        {trend.daily.length > 0 && <details className="trend-daily-details"><summary>Daily values</summary><table className="trend-table"><caption>Cumulative spending, net of refunds</caption><thead><tr><th>Day</th><th>Observed</th><th>Baseline</th></tr></thead><tbody>{trend.daily.map(d => <tr key={d.day}><th>{d.day}</th><td>{d.actualCents === null && d.day > trend.elapsedDays ? "Month ended" : money(d.actualCents, currency)}</td><td>{money(d.baselineCents, currency)}</td></tr>)}</tbody></table></details>}
    </>;
}

export default function FinanceTrends({ state, trend, account, currency, onCategory, unresolvedCount = 0 }: {
    state: FinanceState; trend: SpendingTrend; account: string; currency: string;
    onCategory: (category: ExpenseCategory) => void; unresolvedCount?: number;
}) {
    const [detail,setDetail] = useState(false), trigger = useRef<HTMLButtonElement>(null);
    const attribution = useMemo(()=>attributeSpendingDifference(trend),[trend]);
    const leaders = leadingSpendingDifferences(attribution);
    const leaderScale = Math.max(1, ...leaders.map(row => Math.abs(row.displayDifferenceCents)));
    const signed = (cents:number)=>`${cents>0?"+":""}${money(cents,currency)}`;
    const collection = state.imports.at(-1)?.collection;
    const importGaps = gapsInPeriod(state.transactionGaps, trend.from, trend.to);
    const close = ()=>{setDetail(false);requestAnimationFrame(()=>trigger.current?.focus());};
    useFinanceDialogHistory(detail,close);
    const method = <div className="view-stack trend-method">
        <p>{trend.from} to {trend.to}{trend.partial ? ` · ${trend.elapsedDays} first days` : ""}. {trend.referenceIndicative ? "Indicative baseline." : ""}</p>
        <p>The baseline averages observed periods from the prior {baselineWindowMonths} months, excluding the selected month. A partial month is compared over the same first {trend.elapsedDays} days. Missing months are excluded, not treated as zero. No values are extrapolated.</p>
        <p>Transaction dates do not establish complete history. Incomplete accounts are not assumed to be zero. A favourable difference is not guaranteed savings.</p>
        <p>Transfers, card payments, investments, confirmed duplicates and transaction types that need review are excluded. Refunds keep their original sign. {trend.summary.included.filter(r=>!r.reviewed).length} classifications are still suggestions.</p>
        {unresolvedCount>0 && <p>{unresolvedCount} source transactions without verified matches are excluded from this subtotal. Find them in Spending.</p>}
        <FinanceCollectionNote state={state}/>
        <details><summary>Method and source coverage</summary>
            <ul>{trend.candidates.map(c=><li key={c.month}>{c.month} : {c.reasons.length ? c.reasons.join("; ") : `eligible, compared from ${c.from} to ${c.comparisonTo}`}</li>)}</ul>
            <ul>{trend.coverage.map(c=><li key={c.account}><strong>{c.account}</strong>{c.rows.length ? c.rows.map((r,i)=><p key={i}>{r.earliest ?? "Unknown start"} to {r.latest ?? "Unknown end"}{r.warning ? ` · ${r.warning}` : ""}</p>) : <p>Date range missing</p>}</li>)}</ul>
            {!!state.data?.limits.length && <details><summary>Source preparation notes</summary><ul>{state.data.limits.map((limit,i)=><li key={i}>{limit}</li>)}</ul></details>}
            {trend.pendingCount>0 && <p>{trend.pendingCount} pending item(s) in the full import, excluded from spending. {trend.pendingRows.length ? `${trend.pendingRows.length} in this selection.` : "Dates and accounts are not available for this selection."}</p>}
        </details>
    </div>;
    return <div className="finance-trends view-stack">
        <FinanceImportNotice gaps={importGaps} />
        <div className="trend-overview-stack">
            <DailyCurve key={trend.month + "-" + account + "-" + currency} trend={trend} currency={currency} month={trend.month} heading={
            <div className="trend-headline"><h2 id="trends-month-title" tabIndex={-1}>{monthName(trend.month)}</h2><div className="trend-month-totals"><div><small>Expenses</small><TrendAmount cents={trend.actualCents} currency={currency} /></div><div><small>Savings</small><strong data-month-savings>{money(trend.daily.find(d=>d.day===trend.elapsedDays)?.savingsCents ?? null,currency)}</strong></div></div>
                {attribution.available ? <button type="button" ref={trigger} className={`trend-difference ${attribution.displayDifferenceCents!<0?"favorable":attribution.displayDifferenceCents!>0?"higher":"equal"}`} data-trend-delta={attribution.displayDifferenceCents} aria-label={signed(attribution.displayDifferenceCents!) + ", difference from baseline. View details."} aria-haspopup="dialog" aria-expanded={detail} onClick={()=>setDetail(true)}>{signed(attribution.displayDifferenceCents!)} <span aria-hidden="true">›</span></button> : <p className="trend-no-reference">{attribution.unavailableReason==="observed-unavailable" ? "Difference not established: observed amount unavailable." : attribution.unavailableReason==="inconsistent-categories" ? "A breakdown of the difference is not available." : "Baseline unavailable"}</p>}
            </div>} />
        </div>
        <section className="surface view-stack trend-explanation" aria-label="Explanation of the difference"><h2>What explains the difference</h2>
            {attribution.available ? <><p className="finance-signed-legend" aria-hidden="true"><span>Less</span><span>0</span><span>More</span></p><ul>{leaders.map(c=>{
                const width = Math.abs(c.displayDifferenceCents) / leaderScale * 50;
                return <li key={c.key}><button type="button" className="trend-category" data-uncategorized={c.key==="other" || /uncategori[sz]ed/i.test(c.label)} data-trend-leading={c.key} onClick={()=>c.categoryKeys.length===1 ? onCategory(c.categoryKeys[0] as ExpenseCategory) : setDetail(true)}>
                    <span className="trend-leading-label"><span>{c.key==="other"?"Uncategorized":c.label}</span><strong className={c.displayDifferenceCents<0?"favorable":c.displayDifferenceCents>0?"higher":""}>{signed(c.displayDifferenceCents)}</strong></span>
                    <span className="trend-attribution-track" aria-hidden="true"><span className={c.displayDifferenceCents<0?"favorable":c.displayDifferenceCents>0?"higher":""} style={{ left: `${c.displayDifferenceCents < 0 ? 50 - width : 50}%`, width: `${width}%` }} /></span>
                </button></li>;
            })}</ul></> : <p>No comparable baseline is available. No difference is assumed.</p>}
        </section>
        <div className="trend-collection compact-heading">{collection && <small>Collected on <time dateTime={collection.retrievedAt}>{displayFinanceCapture(collection.retrievedAt)}</time></small>}<InfoPopover title="How to read trends">{method}</InfoPopover></div>
        <Sheet open={detail} onClose={close} title="Difference from baseline" wide className="trend-attribution-dialog">
            <div className="view-stack"><p>{monthName(trend.month)}{account && " · " + (state.data?.accounts.find(a=>a.id===account)?.name ?? "Selected account")}</p>
                <strong className={`trend-attribution-total ${attribution.displayDifferenceCents!==null&&attribution.displayDifferenceCents<0?"favorable":"higher"}`}>{attribution.displayDifferenceCents===null ? "Not established" : signed(attribution.displayDifferenceCents)}</strong>
                <p>{money(trend.actualCents,currency)} observed / {money(trend.baselineCents,currency)} baseline. {trend.referenceIndicative ? "Indicative baseline." : ""}</p>
                <h3>What changed</h3><p className="trend-axis-legend">Less ← 0 → More</p>
                <ul className="trend-attribution-list">{attribution.categories.map(c=>{const width=Math.abs(c.displayDifferenceCents)/attribution.scaleCents!*50;return <li key={c.key}><button type="button" data-uncategorized={c.key==="other"} data-trend-category={c.key} data-difference-cents={c.displayDifferenceCents} aria-label={`${c.label}: difference ${signed(c.displayDifferenceCents)}. Observed ${money(c.actualCents,currency)}, baseline ${money(c.displayBaselineCents,currency)}. View transactions.`} onClick={()=>onCategory(c.key as ExpenseCategory)}><span><strong>{c.key==="other"?"Uncategorized":expenseCategories[c.key as ExpenseCategory] ?? c.label}</strong><small>{money(c.actualCents,currency)} observed</small></span><span><span className="trend-attribution-track" aria-hidden="true"><span className={c.displayDifferenceCents<0?"favorable":"higher"} style={{left:`${c.displayDifferenceCents<0?50-width:50}%`,width:`${width}%`}}/></span><strong className={c.displayDifferenceCents<0?"favorable":"higher"}>{signed(c.displayDifferenceCents)}</strong></span></button></li>;})}</ul>
                <p>All categories are included. Their displayed differences account for the total. A favourable difference is not guaranteed savings.</p>
                <button type="button" className="button secondary" onClick={close}>Close difference details</button>
            </div>
        </Sheet>
    </div>;
}
