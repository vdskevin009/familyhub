import { mortgageEnglish } from "../mortgage-copy";
import { useEffect, useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { baselineSnapshot, localDate, productKeys, snapshotOn, referenceDates, type MortgageState, type ProductKey, type Snapshot } from "../../../worker/src/mortgage-model";
import { cad, percent, productLabel, shortDate } from "../mortgage-display";
import MortgageTabs from "./MortgageTabs";
import MortgageMarket from "./MortgageMarket";
import "../mortgage-assistant.css";

const colors: Record<ProductKey,string> = { "fixed-3":"var(--rate-fixed-3)", "fixed-5":"var(--rate-fixed-5)", "variable-3":"var(--rate-variable-3)", "variable-5":"var(--rate-variable-5)" };
const dayNumber = (day:string) => Date.parse(day + "T12:00:00Z") / 86400000;
const sameFilters = (a:Snapshot,b:Snapshot) => (["purpose","balance","amortizationMonths","location","occupancy","payment","cmhc","ltv"] as const).every(key=>a.filters[key]===b.filters[key]);
const dateTime = (at:string) => new Intl.DateTimeFormat("en-CA",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"America/Vancouver"}).format(new Date(at));
const fullDate = (day:string) => new Intl.DateTimeFormat("en-CA",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(day+"T12:00:00Z"));
const roundedCad = (value:number) => new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD",maximumFractionDigits:0}).format(value);
const amount = (value:number|null|undefined) => value === null || value === undefined ? "To confirm" : cad(value);
export type MortgageChartEvent = {id:string;date:string;label:string;source?:string};

export function MortgageRateChart({state,today,events=[]}:{state:MortgageState;today:string;events?:MortgageChartEvent[]}) {
  const [period,setPeriod]=useState("1m"), [selected,setSelected]=useState<ProductKey[]>(["fixed-3","variable-5"]), [showBaseline,setShowBaseline]=useState(true), [day,setDay]=useState<string|null>(null);
  const references=referenceDates(today), start=period==="all" ? null : references.find(d=>mortgageEnglish(d.label)===({"7d":"7 days","1m":"1 month","3m":"3 months","6m":"6 months"} as Record<string,string>)[period])?.date ?? today;
  const asOf=Date.now();
  const snapshots=useMemo(()=>{const observedState={...state,snapshots:state.snapshots.filter(s=>s.localDate<=today&&Date.parse(s.collectedAt)<=asOf)};return [...new Set(observedState.snapshots.map(s=>s.localDate))].sort().map(d=>snapshotOn(observedState,d)!);},[state,today,asOf]);
  const visible=snapshots.filter(s=>!start||s.localDate>=start), frozen=baselineSnapshot(state), baseline=frozen&&frozen.localDate<=today&&Date.parse(frozen.collectedAt)<=asOf?frozen:undefined, active=visible.find(s=>s.localDate===day)??visible.at(-1);
  const eligibleBaseline=showBaseline&&baseline&&active&&sameFilters(baseline,active)?baseline:undefined;
  const rates=visible.flatMap(s=>s.observations.filter(o=>selected.includes(o.product)&&o.status==="observed").map(o=>o.rate!));
  if(eligibleBaseline) rates.push(...eligibleBaseline.observations.filter(o=>selected.includes(o.product)&&o.status==="observed").map(o=>o.rate!));
  const low=rates.length?Math.floor((Math.min(...rates)-.1)*10)/10:0, high=rates.length?Math.ceil((Math.max(...rates)+.1)*10)/10:1;
  const first=start??[...visible.map(s=>s.localDate),...state.quotes.map(q=>q.receivedDate),...(state.offers??[]).map(q=>q.receivedDate),...events.map(e=>e.date)].filter(d=>d<=today).sort()[0]??today, last=today, x=(d:string)=>44+(dayNumber(d)-dayNumber(first))/Math.max(1,dayNumber(last)-dayNumber(first))*340, y=(r:number)=>20+(high-r)/Math.max(.2,high-low)*170;
  const scrub = (event:PointerEvent<SVGSVGElement>) => {
    if (!visible.length || (event.pointerType !== "mouse" && event.type === "pointermove" && !event.currentTarget.hasPointerCapture(event.pointerId))) return;
    const svg=event.currentTarget, matrix=svg.getScreenCTM(); if (!matrix) return;
    const pointer=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    if (pointer.y<0 || pointer.y>205) return;
    const closest=visible.reduce((a,b)=>Math.abs(x(a.localDate)-pointer.x)<=Math.abs(x(b.localDate)-pointer.x)?a:b);
    setDay(closest.localDate);
  };
  const allQuotes=[...state.quotes,...(state.offers??[])], markers=[...allQuotes.map(q=>({id:q.id,date:q.receivedDate,label:`Quote ${productLabel(q.product)} : ${percent(q.rate)}`,source:q.source})),...events].filter(e=>e.date>=first&&e.date<=last);
  const segments=(product:ProductKey)=>{const result:{snapshot:Snapshot;rate:number}[][]=[];let previous:Snapshot|undefined;for(const s of visible){const o=s.observations.find(o=>o.product===product);if(o?.status!=="observed"){previous=undefined;continue;}if(!previous||dayNumber(s.localDate)-dayNumber(previous.localDate)!==1||!sameFilters(s,previous))result.push([]);result.at(-1)!.push({snapshot:s,rate:o.rate!});previous=s;}return result;};
  return <section className="ma-rate-chart" aria-label="Mortgage rate chart">
    <div className="ma-section-title"><h2>Observed rates</h2><span>Annual rate (%)</span></div>
    <div className="ma-range" role="group" aria-label="Chart period">{[["7d","7 days"],["1m","1 month"],["3m","3 months"],["6m","6 months"],["all","All"]].map(([value,label])=><button type="button" key={value} aria-pressed={period===value} onClick={()=>{setPeriod(value);setDay(null);}}>{label}</button>)}</div>
    <div className="ma-series" role="group" aria-label="Chart products">{productKeys.map(p=><button type="button" key={p} aria-pressed={selected.includes(p)} onClick={()=>setSelected(s=>s.includes(p)?s.filter(v=>v!==p):[...s,p])}><i style={{background:colors[p]}}/>{productLabel(p)}</button>)}</div>
    <label className="ma-check"><input type="checkbox" checked={showBaseline} onChange={e=>setShowBaseline(e.target.checked)}/>Fixed baseline: October 20, 2026</label>
    {!selected.length?<p className="ma-empty">Select a product to see how its rate has changed.</p>:!rates.length?<p className="ma-empty">No observations in this period. Missing days remain blank.</p>:<figure>
      <svg className="ma-interactive-chart" viewBox="0 0 400 224" role="group" aria-label="Observed public rates. Select a date to read the values." onPointerDown={event=>{if(event.pointerType!=="mouse")event.currentTarget.setPointerCapture(event.pointerId);scrub(event);}} onPointerMove={scrub}>
        {[low,(low+high)/2,high].map((r,i)=><g key={i}><line x1="44" x2="384" y1={y(r)} y2={y(r)} stroke="var(--line)"/><text x="37" y={y(r)+4} textAnchor="end">{r.toFixed(2)}</text></g>)}
        {eligibleBaseline?.observations.filter(o=>selected.includes(o.product)&&o.status==="observed").map(o=><line key={o.product} x1="44" x2="384" y1={y(o.rate!)} y2={y(o.rate!)} stroke={colors[o.product]} opacity=".35" strokeWidth="1.5"/>)}
        {active&&<line aria-hidden="true" className="ma-chart-crosshair" x1={x(active.localDate)} x2={x(active.localDate)} y1="16" y2="195" stroke="var(--accent)" strokeDasharray="3 4" opacity=".65"/>}
        {markers.map(e=><g key={e.id}><line x1={x(e.date)} x2={x(e.date)} y1="16" y2="195" stroke="var(--muted)" opacity=".3"/><path d={`M${x(e.date)},197 l-4,6 h8 z`} fill="var(--muted)"/></g>)}
        {selected.flatMap(p=>segments(p).map((segment,i)=><g key={p+i}><path data-rate-series={p} pathLength={1} d={segment.map((point,n)=>`${n?"L":"M"}${x(point.snapshot.localDate)},${y(point.rate)}`).join(" ")} fill="none" stroke={colors[p]} strokeWidth="2.5"/>{segment.map(point=><g key={point.snapshot.id}><circle cx={x(point.snapshot.localDate)} cy={y(point.rate)} r={active?.id===point.snapshot.id?5:3.5} fill={colors[p]}/><circle className="ma-chart-hit" cx={x(point.snapshot.localDate)} cy={y(point.rate)} r="12" fill="transparent" tabIndex={0} role="button" aria-label={`${shortDate(point.snapshot.localDate)}, ${productLabel(p)}, ${percent(point.rate)}`} onClick={()=>setDay(point.snapshot.localDate)} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setDay(point.snapshot.localDate);}}}/></g>)}</g>))}
        <text x="44" y="220">{shortDate(first)}</text><text x="384" y="220" textAnchor="end">{shortDate(last)}</text>
      </svg>
      <figcaption>Solid lines: observations. Thin lines: fixed baseline. Triangles: quotes or events. Gaps are not interpolated.</figcaption>
    </figure>}
    {!!visible.length&&<div className="ma-selected-observation"><label>Date to review<select aria-label="Chart date" value={active?.localDate??""} onChange={e=>setDay(e.target.value)}>{visible.map(s=><option key={s.id} value={s.localDate}>{shortDate(s.localDate)}{s.status==="failed"?" · failed":s.status==="partial"?" · partial":""}</option>)}</select></label>{active&&<><dl>{selected.map(p=>{const o=active.observations.find(o=>o.product===p);return <div key={p}><dt><i style={{background:colors[p]}}/>{productLabel(p)}</dt><dd>{percent(o?.rate)}</dd></div>;})}</dl><details><summary>Sources and terms for {shortDate(active.localDate)}</summary><p>Collected: {dateTime(active.collectedAt)} (Vancouver). Published: {active.source.publishedAt??"not provided"}.</p><p><a href={active.source.url} target="_blank" rel="noreferrer">{active.source.title}</a></p><p>{active.source.method}</p>{active.observations.filter(o=>selected.includes(o.product)).map(o=><p key={o.product}>{productLabel(o.product)} : {o.lender??o.reason}. {o.eligibility.join(" ")}</p>)}<p>Filters: renewal, {cad(active.filters.balance)}, {active.filters.amortizationMonths} months, {active.filters.location}, owner-occupied, monthly, not CMHC-insured. Personal eligibility is not confirmed.</p></details></>}</div>}
    {showBaseline&&baseline&&active&&!eligibleBaseline&&<p className="ma-note">The baseline is still saved, but its filters differ. No comparison line is shown.</p>}
    {!!markers.length&&<details><summary>{markers.length} quotes and events in this period</summary>{markers.map(m=><p key={m.id}><strong>{shortDate(m.date)}</strong> {mortgageEnglish(m.label)}{m.source&&<small>{m.source}</small>}</p>)}</details>}
    <details><summary>Observation table</summary><div className="ma-table-scroll" tabIndex={0} role="region" aria-label="Observed values"><table><caption>Latest actual attempt each day</caption><thead><tr><th>Date</th>{productKeys.map(p=><th key={p}>{productLabel(p)}</th>)}</tr></thead><tbody>{visible.map(s=><tr key={s.id}><th>{s.localDate}</th>{productKeys.map(p=><td key={p}>{percent(s.observations.find(o=>o.product===p)?.rate)}</td>)}</tr>)}</tbody></table></div></details>
  </section>;
}

import type { MortgageDailyReport } from "../../../worker/src/mortgage-daily";
import type { MortgageIndicator } from "../../../worker/src/mortgage-sources";

function MortgageIndicators({indicators,contextSources=[]}:{indicators:MortgageIndicator[];contextSources?:import("../../../worker/src/mortgage-sources").MortgageContextSource[]}) {
  return <section aria-label="Market indicators"><h2>What influences the market</h2><p className="ma-note">These indicators inform the scenarios. They do not determine your rate or eligibility.</p>
    {!indicators.length?<p className="ma-empty">No dated indicators saved. The next report should include sources and observation dates.</p>:<div className="ma-indicators">{indicators.map(i=><article className="ma-indicator" data-status={i.status} key={i.id}><div><h3>{mortgageEnglish(i.label)}</h3><strong>{i.status==="observed"?percent(i.value):"Unavailable"}</strong></div><p>{i.status==="observed"&&i.observationDate?`Observed on ${shortDate(i.observationDate)}`:mortgageEnglish(i.error ?? "")}</p>{i.status!=="observed"&&i.lastKnown&&<p>Last known value: {percent(i.lastKnown.value)} on {shortDate(i.lastKnown.observationDate)}. This value has not been updated.</p>}<details><summary>Source and limitations</summary><p><a href={i.sourceUrl} target="_blank" rel="noreferrer">{mortgageEnglish(i.sourceTitle)}</a></p><p>{i.reliability==="official"?"Official source":i.reliability==="lender"?"Lender source":"External forecast"} · collected on {dateTime(i.collectedAt)} (Vancouver).</p>{i.status==="observed"&&(i.effectiveDate||i.reliability==="lender")&&<p>{i.effectiveDate?`Effective since ${fullDate(i.effectiveDate)}.`:"The source does not give an effective date."}</p>}{i.conditions.map((c,n)=><p key={n}>{mortgageEnglish(c)}</p>)}</details></article>)}</div>}<MortgageContext sources={contextSources}/>
  </section>;
}

function MortgageReport({report}:{report:MortgageDailyReport}) {
  const groups:[string,string[]][]=[["Observed facts",report.facts],["External forecasts",report.forecasts],["Simulation assumptions",report.assumptions],["What could change the assessment",report.diagnosisTriggers],["Information to confirm",report.missing]];
  return <article className="ma-report-body"><header className="ma-report-header"><h2>Report for {shortDate(report.localDate)}</h2><p>Generated on {dateTime(report.generatedAt)} (Vancouver).</p><p>{mortgageEnglish(report.summary)}</p></header>
    <dl className="ma-costs"><dt>Estimated net gain</dt><dd>{amount(report.netGain)}</dd><dt>Next action</dt><dd>{mortgageEnglish(report.nextAction)}</dd></dl>
    {!!report.signals.length&&<section aria-label="Report alerts">{report.signals.map(s=><article className="ma-signal" key={s.id}><h3>{mortgageEnglish(s.title)}</h3><small>{s.confirmation==="confirmed-offer"?"Confirmed offer":"Opportunity to review"}</small><p>{mortgageEnglish(s.changed)}</p><p>Potential gain: {amount(s.potentialGain)}</p><p>{mortgageEnglish(s.nextAction)}</p>{!!s.uncertainties.length&&<details><summary>Uncertainties</summary><ul>{s.uncertainties.map((u,n)=><li key={n}>{mortgageEnglish(u)}</li>)}</ul></details>}</article>)}</section>}
    {groups.map(([label,items])=><details key={label}><summary>{label}{items.length?` (${items.length})`:""}</summary>{items.length?<ul>{items.map((item,n)=><li key={n}>{mortgageEnglish(item)}</li>)}</ul>:<p>{label==="External forecasts"?"This report contains no sourced external forecast.":"Nothing saved for this section."}</p>}</details>)}
    {!!report.uncertainties.length&&<details><summary>Limitations of the assessment</summary><ul>{report.uncertainties.map((u,n)=><li key={n}>{mortgageEnglish(u)}</li>)}</ul></details>}
    <details><summary>Saved comparisons</summary>{report.comparisons.length?report.comparisons.map(c=><section className="ma-signal" key={c.offerId}><h3>{c.confirmed?"Confirmed offer":"Quote to review"}</h3><p>Net gain: {amount(c.netGain)}{c.endDate?` through ${fullDate(c.endDate)}`:""}. Break-even: {c.breakEvenMonths===null?"not established":`${c.breakEvenMonths} months`}.</p><p>{mortgageEnglish(c.nextAction)}</p>{c.uncertainties.map((u,n)=><p key={n}>{mortgageEnglish(u)}</p>)}</section>):<p>No complete comparison available.</p>}</details>
    <details><summary>Freshness and collection</summary><p>Public rates: {({current:"complete observation",partial:"partial collection",failed:"collection failed",missing:"no collection"} as const)[report.freshness.rates]}.</p><p>Latest attempt: {report.freshness.lastRateAttemptAt?dateTime(report.freshness.lastRateAttemptAt):"none"}.</p>{report.freshness.sourceFailures.map((s,n)=><p key={n}>{mortgageEnglish(s)}</p>)}</details><details><summary>Economic context and calendar</summary><MortgageContext sources={report.contextSources??[]}/></details>
  </article>;
}

export function MortgageDailyOverview({report,today,onNavigate}:{report?:MortgageDailyReport;today:string;onNavigate:(tab:string)=>void}) {
  const current=report?.localDate===today;
  const status=current?report.status:"blocked";
  const heading=!current?"Today’s assessment is pending":status==="opportunity"?"An opportunity to review":status==="blocked"?"Information to confirm":"No alerts require action";
  return <><article className="ma-decision" data-status={status}><div className="ma-decision-heading"><h2>{heading}</h2><span>{shortDate(today)}</span></div><p>{current?mortgageEnglish(report.summary):report?`The latest report is from ${shortDate(report.localDate)}. Its assessment reflects that date.`:"The report will appear after the first saved daily run."}</p><div className="ma-key-number"><strong>{current?amount(report.netGain):"To confirm"}</strong><span>Estimated net gain through your current term’s maturity</span></div><div className="ma-next"><strong>Next useful action</strong>{current?mortgageEnglish(report.nextAction):"Review collection status and confirm the loan details."}<button type="button" onClick={() => onNavigate(current && status === "opportunity" ? "offers" : "reports")}>{current && status === "opportunity" ? "Review offers" : "Review activity"}</button></div><div className="ma-freshness"><span>{current?`Today’s report at ${new Intl.DateTimeFormat("en-CA",{hour:"2-digit",minute:"2-digit",timeZone:"America/Vancouver"}).format(new Date(report.generatedAt))}`:"Today’s report is unavailable"}</span><span>{current?({current:"4 products observed",partial:"Partial rates",failed:"Rate collection failed",missing:"No rates for today"} as const)[report.freshness.rates]:"Older rates are not shown as current"}</span></div></article>
    {current&&report.contextSources?.filter(s=>s.key==="policy-calendar"&&s.status==="observed"&&s.date&&s.date>=today).map(s=><p className="ma-upcoming" key={s.key}>Next Bank of Canada decision: <a href={s.sourceUrl} target="_blank" rel="noreferrer">{shortDate(s.date!)}</a>. No rate change is assumed.</p>)}
    {current&&!!report.uncertainties.length&&<details><summary>What remains uncertain ({report.uncertainties.length})</summary><ul>{report.uncertainties.map((u,n)=><li key={n}>{mortgageEnglish(u)}</li>)}</ul></details>}
    

  </>;
}

import { compareMortgage, decisionTermsFor, latestDecisionProfile, rateScenarios, type DecisionProfile, type DecisionTerms, type MortgageComparison } from "../../../worker/src/mortgage-decision";
import { currentContacts } from "../../../worker/src/mortgage-contacts";
import { visibleQuotes } from "../mortgage-display";
import { defaultMortgageAlertSettings, mortgageThresholdExplanations, type MortgageAlertSettings } from "../../../worker/src/mortgage-daily";
export type MortgageAssistantState = MortgageState & { profiles?:DecisionProfile[]; terms?:DecisionTerms[]; reports?:MortgageDailyReport[]; settings?:MortgageAlertSettings[] };

function historicalPenalty(profile: DecisionProfile | undefined, today: string) {
  const cost = profile?.penalty;
  return cost?.asOf && cost.amount !== null && (cost.validUntil ? cost.validUntil < today : dayNumber(today) - dayNumber(cost.asOf) > 14) ? cost.asOf : null;
}

function MortgageOutlook({state, report, today, settings}: {state: MortgageAssistantState; report?: MortgageDailyReport; today: string; settings: MortgageAlertSettings}) {
  const [shock, setShock] = useState(25);
  const profile = latestDecisionProfile(state.profiles ?? []);
  const quotes = visibleQuotes([...state.quotes, ...(state.offers ?? [])]).filter(q => q.status !== "historical" && q.receivedDate <= today);
  const current = report?.localDate === today ? report : undefined;
  const signals = current?.signals.filter(s => s.kind === "net-gain" || s.kind === "offer-expiry") ?? [];
  const orderedSignals = [...signals].sort((a,b) => Number(b.kind === "offer-expiry" && b.confirmation === "confirmed-offer") - Number(a.kind === "offer-expiry" && a.confirmation === "confirmed-offer"));
  const quote = orderedSignals.map(s => quotes.find(q => q.id === s.offerId)).find(q => !!q) ?? quotes.slice().sort((a,b) => b.receivedDate.localeCompare(a.receivedDate))[0];
  const terms = quote && decisionTermsFor(state.terms ?? [], quote.id);
  const scenarios = rateScenarios(today);
  const outcomes = ["up-" + shock, "stable", "down-" + shock].map(id => {
    const path = scenarios.find(s => s.id === id)!;
    return quote ? compareMortgage(profile, quote, terms, today, path, {maximumQuoteAgeDays:settings.maximumQuoteAgeDays}) : undefined;
  });
  const stable = outcomes[1];
  const actionable = stable?.netGain != null && stable.netGain >= settings.minimumNetGain && signals.some(s => s.offerId === quote?.id);
  const due = actionable && stable?.confirmed && signals.some(s => s.kind === "offer-expiry" && s.offerId === quote?.id) ? terms?.validUntil : null;
  const preliminary = historicalPenalty(profile, today);
  const conclusion = due ? "Act before " + fullDate(due) : actionable ? "Review offer" : "Wait";
  return <section className="ma-outlook" aria-label="Mortgage Outlook"><small>Mortgage Outlook</small><h2>{conclusion}</h2>
    <p>{preliminary ? "Preliminary assessment. The last penalty was dated " + fullDate(preliminary) + ". Request an updated penalty quote." : actionable ? "Review the dated personal terms and confirm costs before deciding." : stable?.netGain != null ? "The supported comparison does not establish a new action today." : "Confirm the personal quote, current mortgage and dated costs before comparing."}</p>
    <details><summary>Three rate scenarios</summary><label>Variable-rate change <select value={shock} onChange={e => setShock(Number(e.target.value))}><option value={25}>25 basis points</option><option value={50}>50 basis points</option></select></label>
    <p>Conditional estimates through {profile?.maturityDate ? fullDate(profile.maturityDate) : "the current term’s maturity (date unknown)"}. The change starts next month and applies only to contractual variable rates.</p>
    {quote && <p>Comparison quote: {quote.lender}, received {fullDate(quote.receivedDate)}. {stable?.confirmed ? "Confirmed terms." : "Indicative or incomplete terms."}</p>}
    <dl className="ma-costs">{outcomes.map((result,i) => <div key={i}><dt>{["Rates rise","Rates hold","Rates fall"][i]}</dt><dd>{result?.netGain == null ? "Estimate unavailable" : cad(result.netGain) + " estimated net gain"}</dd></div>)}</dl>
    {stable?.uncertainties.map((item,i) => <p key={i}>{mortgageEnglish(item)}</p>)}</details></section>;
}

function MortgageCurrentCard({profile,today}:{profile?:DecisionProfile;today:string}) {
  return <article className="ma-current"><span className="ma-kicker">Current mortgage</span><strong className="ma-principal">{amount(profile?.principal)}</strong><p>{profile?.balanceAsOf?"Balance as of "+fullDate(profile.balanceAsOf):"No dated balance saved"}</p>
    <dl><div><dt>Current rate</dt><dd>{profile?.currentRate==null?"To confirm":percent(profile.currentRate)}{profile?.rateType?" "+profile.rateType:""}</dd></div>
    <div><dt>{profile?.maturityDate&&profile.maturityDate<today?"Term ended":"Term maturity"}</dt><dd>{profile?.maturityDate?fullDate(profile.maturityDate):"To confirm"}</dd></div></dl>
  </article>;
}
function MortgageActivity({state,today}:{state:MortgageAssistantState;today:string}) {
  const quoteEvents=visibleQuotes([...state.quotes,...(state.offers??[])]).filter(q=>q.status!=="historical"&&q.receivedDate<=today).flatMap(q=>{
    const until=decisionTermsFor(state.terms??[],q.id)?.validUntil;
    return until&&until>=today?[{id:q.id,date:until,title:"Quote expires",detail:q.lender+" · "+productLabel(q.product)}]:[];
  });
  const appointments=currentContacts(state.contacts??[]).flatMap(c=>{
    const at=c.appointment?.startsAt;
    const date=at?localDate(new Date(at)):"";
    return at&&date>=today&&Date.parse(at)>=Date.now()&&c.status==="appointment"?[{id:c.id,date,title:"Appointment",detail:c.name+" · "+dateTime(at)}]:[];
  });
  const followUps=currentContacts(state.contacts??[]).filter(contact=>["awaiting-response","email-sent"].includes(contact.status) && localDate(new Date(contact.recordedAt)) <= today);
  const events=[...quoteEvents,...appointments].sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  return <section className="ma-activity" aria-label="Upcoming mortgage activity"><h2>Upcoming</h2>{!events.length?<p className="ma-empty">No upcoming dates are documented.</p>:<ol>{events.map(event=><li key={event.title+event.id}><time dateTime={event.date}>{shortDate(event.date)}</time><strong>{event.title}</strong><span>{event.detail}</span></li>)}</ol>}<h3>Follow-ups</h3>{followUps.length ? <ul>{followUps.map(contact=><li key={contact.contactId}><strong>{contact.name}</strong><span>{contact.status==="email-sent"?"Email sent":"Awaiting response"} · recorded {shortDate(localDate(new Date(contact.recordedAt)))}</span></li>)}</ul> : <p className="ma-empty">No contacts awaiting a reply.</p>}</section>;
}
function MortgageCostBars({comparison}:{comparison:MortgageComparison}) {
  const keep=comparison.current, next=comparison.replacement;
  if(!keep||!next||comparison.netGain===null)return null;
  // Match the decision engine: payments plus balance and upfront costs net of incentives.
  const currentCost=keep.totalPayments+keep.balance;
  const switchCost=currentCost-comparison.netGain;
  const scale=Math.max(currentCost,switchCost,1);
  return <section className="ma-cost-bars" aria-label="Comparable costs at term maturity"><h3>Costs to current maturity</h3><p className="ma-note">Payments + balance + up-front costs, net of incentives.</p>{[["Keep current mortgage",currentCost],["Switch to this quote",switchCost]].map(([label,value])=><div className="ma-cost-bar" key={String(label)}><div><span>{label}</span><strong>{roundedCad(Number(value))}</strong></div><div aria-hidden="true" className="ma-cost-track"><i style={{width:Math.max(0,Number(value))/scale*100+"%"}}/></div></div>)}</section>;
}
function MortgageProjectionChart({comparison}:{comparison:MortgageComparison}) {
  const [metric,setMetric]=useState<"balance"|"cumulativeInterest"|"cumulativePayments">("balance");
  const current=comparison.current, replacement=comparison.replacement;
  if(!current||!replacement) return null;
  const values=[...current.rows,...replacement.rows].map(r=>r[metric]), high=Math.max(1,...values), first=dayNumber(comparison.startDate), last=dayNumber(comparison.endDate!);
  const x=(d:string)=>52+(dayNumber(d)-first)/Math.max(1,last-first)*330, y=(v:number)=>180-v/high*160;
  const label={balance:"Projected balance",cumulativeInterest:"Cumulative interest",cumulativePayments:"Cumulative payments"}[metric];
  const path=(rows:typeof current.rows)=>rows.map((r,n)=>`${n?"L":"M"}${x(r.date)},${y(r[metric])}`).join(" ");
  return <><div className="ma-range" role="group" aria-label="Amount to chart">{(["balance","cumulativeInterest","cumulativePayments"] as const).map(m=><button type="button" key={m} aria-pressed={metric===m} onClick={()=>setMetric(m)}>{{balance:"Balance",cumulativeInterest:"Interest",cumulativePayments:"Payments"}[m]}</button>)}</div><figure className="ma-simulation-chart"><h3>{label} (CAD)</h3><svg viewBox="0 0 400 215" role="img" aria-label={`${label} in Canadian dollars, keeping or switching loans. Projections only.`}>{[0,high/2,high].map((v,n)=><g key={n}><line x1="52" x2="382" y1={y(v)} y2={y(v)} stroke="var(--line)"/><text x="45" y={y(v)+4} textAnchor="end">{new Intl.NumberFormat("en-CA",{notation:"compact",maximumFractionDigits:1}).format(v)}</text></g>)}<path d={path(current.rows)} fill="none" stroke="var(--muted)" strokeWidth="2" strokeDasharray="4 4"/><path d={path(replacement.rows)} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeDasharray="7 4"/><text x="52" y="210">{fullDate(comparison.startDate)}</text><text x="382" y="210" textAnchor="end">{fullDate(comparison.endDate!)}</text></svg><div className="ma-chart-legend"><span><i/>Keep</span><span><i/>Switch</span></div><figcaption>Dashed lines are simulations with no assigned probability. The comparison ends at your current term’s maturity.</figcaption></figure></>;
}

function MortgageSimulation({state,today,initialOfferId=""}:{state:MortgageAssistantState;today:string;initialOfferId?:string}) {
  const quotes=visibleQuotes([...state.quotes,...(state.offers??[])]).filter(q=>q.receivedDate<=today).sort((a,b)=>Number(a.status==="historical")-Number(b.status==="historical"));
  const [offerId,setOfferId]=useState(initialOfferId),[scenarioId,setScenarioId]=useState("stable");
  const quote=quotes.find(q=>q.id===offerId)??quotes[0], profile=latestDecisionProfile(state.profiles??[]), scenarios=rateScenarios(today), scenario=scenarios.find(s=>s.id===scenarioId)??scenarios[0], terms=quote?decisionTermsFor(state.terms??[],quote.id):undefined;
  const settings=[...(state.settings??[])].sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt))[0]??defaultMortgageAlertSettings();
  const comparison=quote?compareMortgage(profile,quote,terms,today,scenario,{maximumQuoteAgeDays:settings.maximumQuoteAgeDays}):undefined;
  return <section aria-label="Financial simulations"><h2>Keep or switch</h2><p className="ma-note">Same starting principal and comparable amortization through your current term’s maturity. Financed costs increase the new principal.</p>
    {!quotes.length?<p className="ma-empty">No current personal quote to compare. Public rates do not replace a quote with terms.</p>:<><label className="ma-offer-select">Quote to compare<select aria-label="Quote to compare" value={quote?.id} onChange={e=>setOfferId(e.target.value)}>{quotes.map(q=><option key={q.id} value={q.id}>{q.lender} · {productLabel(q.product)} · {percent(q.rate)}</option>)}</select></label><div className="ma-scenario-select" role="group" aria-label="Rate scenario">{scenarios.map(s=><button type="button" key={s.id} aria-pressed={scenario.id===s.id} onClick={()=>setScenarioId(s.id)}>{mortgageEnglish(s.label)}</button>)}</div><p className="ma-note">{scenario.events.length?mortgageEnglish(scenario.notes[0] ?? ""):"Stability assumption: rates remain constant until your current term matures."} Changes apply to variable-rate loans only.</p>
    {comparison?.status==="estimated"&&comparison.current&&comparison.replacement?<><div className="ma-simulation-summary"><dl><div><dt>Estimated net gain</dt><dd>{amount(comparison.netGain)}</dd></div><div><dt>Break-even</dt><dd>{comparison.breakEvenMonths===null?"Not reached":comparison.breakEvenMonths===0?"At the start":`${comparison.breakEvenMonths} months`}</dd></div><div><dt>Comparison end</dt><dd>{comparison.endDate?fullDate(comparison.endDate):"To confirm"}</dd></div></dl></div><MortgageCostBars key={quote?.id+":"+scenario.id} comparison={comparison}/><p className="ma-note">{comparison.confirmed?"Confirmed offer. Simulated result, not guaranteed.":"Opportunity to review. Simulated result, not guaranteed."}</p><div className="ma-table-scroll" tabIndex={0} role="region" aria-label="Financial comparison"><table className="ma-comparison-table"><caption>Payments and savings shown separately · amounts rounded to the dollar</caption><thead><tr><th>At current term maturity</th><th>Keep</th><th>Switch</th></tr></thead><tbody><tr><th>Initial monthly payment</th><td>{roundedCad(comparison.current.initialPayment)}</td><td>{roundedCad(comparison.replacement.initialPayment)}</td></tr><tr><th>Total payments</th><td>{roundedCad(comparison.current.totalPayments)}</td><td>{roundedCad(comparison.replacement.totalPayments)}</td></tr><tr><th>Interest paid</th><td>{roundedCad(comparison.current.interest)}</td><td>{roundedCad(comparison.replacement.interest)}</td></tr><tr><th>Remaining balance</th><td>{roundedCad(comparison.current.balance)}</td><td>{roundedCad(comparison.replacement.balance)}</td></tr></tbody></table></div><p className="ma-note">Initial monthly cash flow freed up: {amount(comparison.monthlyPaymentChange)}. A negative value means a higher payment. This figure is not the net gain.</p><MortgageProjectionChart comparison={comparison}/><details><summary>Costs, incentives and clawbacks</summary><dl className="ma-costs">{([["Penalty",comparison.costs.penalty],["Fees",comparison.costs.fees],["Existing incentive to repay",comparison.costs.currentCashbackClawback],["Upfront costs",comparison.costs.upfront],["Costs added to the new principal",comparison.costs.financed],["New incentive received",comparison.costs.cashback],["New incentive due back at the comparison date",comparison.costs.cashbackClawback]] as [string,number|null][]).map(([label,value])=><div style={{display:"contents"}} key={label}><dt>{label}</dt><dd>{amount(value)}</dd></div>)}</dl><p>A financed penalty is still owed and accrues interest. The remaining balance includes these costs, so they are not deducted again.</p>{terms?.conditions.map((c,n)=><p key={n}>{c}</p>)}</details></>:<div className="ma-empty"><strong>Net gain unavailable</strong><p>{comparison?.nextAction ? mortgageEnglish(comparison.nextAction) : "Confirm your loan terms and the quote."}</p></div>}
    {!!comparison?.uncertainties.length&&<details open={comparison.status==="unavailable"}><summary>{comparison.status==="unavailable"?"Information needed":"Simulation uncertainties"}</summary><ul>{comparison.uncertainties.map((u,n)=><li key={n}>{mortgageEnglish(u)}</li>)}</ul></details>}
    <details><summary>Scenario timeline and method</summary>{scenario.notes.map((note,n)=><p key={n}>{mortgageEnglish(note)}</p>)}{scenario.events.map(e=><p key={e.effectiveDate}>{e.effectiveDate}: {e.changePercentagePoints>0?"+":""}{e.changePercentagePoints.toFixed(2)} percentage points on the contractual variable rate.</p>)}<p>Bond yields, the policy rate, the lender’s prime rate and the contract rate are separate figures.</p></details></>}
    <details><summary>My saved mortgage</summary>{profile?<><dl className="ma-costs"><dt>Balance from source</dt><dd>{amount(profile.principal)}</dd><dt>Balance date</dt><dd>{profile.balanceAsOf??"To confirm"}</dd><dt>Current rate</dt><dd>{percent(profile.currentRate)}</dd><dt>Remaining amortization</dt><dd>{profile.remainingMonths===null?"To confirm":`${profile.remainingMonths} months`}</dd><dt>Current term maturity</dt><dd>{profile.maturityDate??"To confirm"}</dd></dl><p>{profile.source}</p><p>Saved on {dateTime(profile.recordedAt)} (Vancouver).</p>{profile.notes.map((n,i)=><p key={i}>{n}</p>)}</>:<p>Confirmed contract terms and costs have not been saved yet. Earlier illustration assumptions remain separate and do not replace this information.</p>}</details>
  </section>;
}

export default function MortgageAssistant({state,today,busy,error,onRefresh,offers,onSaveSettings,readVersion=0}:{state:MortgageAssistantState;today:string;busy:boolean;error:string;onRefresh:()=>void;offers:ReactNode|((onCompare:(offerId?:string)=>void)=>ReactNode);readVersion?:number;onSaveSettings?:(settings:MortgageAlertSettings)=>Promise<void>}) {
  const [tab,setTab]=useState("today"),[rateTab,setRateTab]=useState("products"),[marketProduct,setMarketProduct]=useState<ProductKey>("variable-5"),[reportId,setReportId]=useState(""),[selectedOfferId,setSelectedOfferId]=useState("");
  const reports=[...(state.reports??[])].filter(r=>r.localDate<=today&&Date.parse(r.generatedAt)<=Date.now()).sort((a,b)=>b.generatedAt.localeCompare(a.generatedAt)), latest=reports[0], report=reports.find(r=>r.id===reportId)??latest, settings=[...(state.settings??[])].sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt))[0]??latest?.settings??defaultMortgageAlertSettings();
  return <section className="mortgage-assistant" aria-label="Mortgage Assistant" lang="en-CA"><header className="ma-heading"><div><h1>Mortgage</h1><p>Review your options at the right time</p></div><button type="button" disabled={busy} onClick={onRefresh}>Refresh</button></header><MortgageTabs id="mortgage-assistant" value={tab} options={[["today","Overview"],["offers","Offers"],["simulations","Compare"],["rates","Market"],["reports","Activity"]]} onChange={setTab}/><div className="ma-status" role="status" aria-live="polite">{busy?"Loading private data…":error}</div><div key={tab} className="ma-main-panel" id="mortgage-assistant-panel" role="tabpanel" aria-labelledby={`mortgage-assistant-${tab}`}>
    {tab==="today"&&<><MortgageOutlook state={state} report={latest} today={today} settings={settings}/><MortgageCurrentCard profile={latestDecisionProfile(state.profiles??[])} today={today}/>{latest && historicalPenalty(latestDecisionProfile(state.profiles??[]),today) ? <details><summary>Previously saved daily assessment</summary><p>The penalty in this assessment needs an updated quote.</p><MortgageReport report={latest}/></details> : <MortgageDailyOverview report={latest} today={today} onNavigate={setTab}/>}</>}
    {tab==="rates"&&<><MortgageTabs id="mortgage-chart" value={rateTab} options={[["products","Mortgage products"],["public","Public rate details"],["indicators","Indicators"]]} onChange={setRateTab}/><div id="mortgage-chart-panel" role="tabpanel" aria-labelledby={`mortgage-chart-${rateTab}`}>{rateTab==="products"?<MortgageRateChart state={state} today={today} events={[...new Map(reports.flatMap(r=>(r.contextSources??[]).filter(s=>s.status==="observed"&&s.date&&s.date<=today).map(s=>({id:s.key+":"+s.date,date:s.date!,label:s.key==="policy-calendar"?"Scheduled decision":mortgageEnglish(s.label),source:s.sourceUrl}))).map(e=>[e.id,e])).values()]}/>:rateTab==="public"?<div className="mortgage mortgage-market-detail"><label>Mortgage product<select value={marketProduct} onChange={e=>setMarketProduct(e.target.value as ProductKey)}>{productKeys.map(product=><option key={product} value={product}>{productLabel(product)}</option>)}</select></label><MortgageMarket state={state} today={today} product={marketProduct} onCompare={()=>{setSelectedOfferId("");setTab("simulations");}}/></div>:<MortgageIndicators indicators={latest?.indicators??[]} contextSources={latest?.contextSources??[]}/>}</div></>}
    {tab==="simulations"&&<MortgageSimulation state={state} today={today} initialOfferId={selectedOfferId}/>}
    {tab==="reports"&&<><MortgageActivity state={state} today={today}/><h2 className="ma-report-title">Reports</h2>{reports.length?<><label className="ma-report-select">Report history<select aria-label="Report to review" value={report?.id} onChange={e=>setReportId(e.target.value)}>{reports.map(r=><option key={r.id} value={r.id}>{r.localDate} · {dateTime(r.generatedAt)}</option>)}</select></label>{report&&<MortgageReport report={report}/>}</>:<p className="ma-empty">No daily report has been saved. Previous days will not be recreated.</p>}<details><summary>Alert thresholds</summary>{onSaveSettings&&<MortgageThresholdEditor settings={settings} onSave={onSaveSettings} readVersion={readVersion}/>}<p>Thresholds used in the latest report:</p>{latest?<dl className="ma-costs"><dt>Significant net gain</dt><dd>{cad(latest.settings.minimumNetGain)}</dd><dt>Material change in net gain</dt><dd>{cad(latest.settings.materialNetGainChange)}</dd><dt>Improvement in a comparable rate</dt><dd>{latest.settings.rateImprovementPoints.toFixed(2)} points</dd><dt>Offer expiry</dt><dd>{latest.settings.expiringWithinDays} days</dd><dt>Quote without a documented expiry date</dt><dd>{latest.settings.maximumQuoteAgeDays} days</dd></dl>:<p>Thresholds will appear with the first report.</p>}<p>Suggested values:</p>{Object.values(mortgageThresholdExplanations).map((s,n)=><p key={n}>{mortgageEnglish(s)}</p>)}<p>The report stays available even without an alert. The same alert is not resent unless there is a material change.</p></details></>}
    {tab==="offers"&&<div className="ma-offers-embedded">{typeof offers==="function"?offers(id=>{setSelectedOfferId(id??"");setTab("simulations");requestAnimationFrame(()=>document.getElementById("mortgage-assistant-simulations")?.focus());}):offers}</div>}
  </div></section>;
}

function MortgageThresholdEditor({settings,onSave,readVersion}:{settings:MortgageAlertSettings;onSave:(settings:MortgageAlertSettings)=>Promise<void>;readVersion:number}) {
  const [draft,setDraft]=useState(settings),[saving,setSaving]=useState(false),[message,setMessage]=useState(""),[uncertain,setUncertain]=useState(false);
  useEffect(()=>{setDraft(settings);if(uncertain)setMessage("Thresholds checked. No automatic retry.");setUncertain(false);},[readVersion]);
  const fields:{key:"minimumNetGain"|"materialNetGainChange"|"rateImprovementPoints"|"expiringWithinDays"|"maximumQuoteAgeDays";label:string;unit:string;min:number;max:number;step:number}[]=[
    {key:"minimumNetGain",label:"Significant net gain",unit:"CAD",min:0,max:1000000,step:100},
    {key:"materialNetGainChange",label:"Material change in net gain",unit:"CAD",min:1,max:1000000,step:1},
    {key:"rateImprovementPoints",label:"Drop in a comparable rate",unit:"point",min:.01,max:5,step:.01},
    {key:"expiringWithinDays",label:"Expiring soon",unit:"days",min:1,max:90,step:1},
    {key:"maximumQuoteAgeDays",label:"Maximum age of a quote without a documented expiry",unit:"days",min:1,max:90,step:1}
  ];
  return <form className="ma-threshold-form" onSubmit={async e=>{e.preventDefault();if(saving||uncertain)return;setSaving(true);setMessage("");try{await onSave({...draft,id:"mortgage-settings-"+crypto.randomUUID(),recordedAt:new Date().toISOString()});setMessage("Thresholds saved. They apply to future reports.");}catch(error){setMessage(error instanceof Error?error.message:"Save not confirmed. Refresh before retrying.");setUncertain(true);}finally{setSaving(false);}}}>{fields.map(f=><label key={f.key}><span>{f.label}<small>{f.unit}</small></span><input type="number" aria-label={f.label} min={f.min} max={f.max} step={f.step} required value={Number.isFinite(draft[f.key])?draft[f.key]:""} onChange={e=>setDraft(s=>({...s,[f.key]:e.target.value===""?Number.NaN:Number(e.target.value)}))}/></label>)}<button type="submit" disabled={saving||uncertain}>{saving?"Saving…":"Save thresholds"}</button><p role="status" aria-live="polite">{message}</p></form>;
}

function MortgageContext({sources}:{sources:import("../../../worker/src/mortgage-sources").MortgageContextSource[]}) {
  return <section className="ma-context" aria-label="Economic context and calendar">{sources.map(source=><article className="ma-indicator" data-status={source.status} key={source.key}><h3>{mortgageEnglish(source.label)}</h3><p>{source.status==="observed"&&source.date?`${source.key==="policy-calendar"?"Scheduled date":"Published"}: ${shortDate(source.date)}`:"Current source unavailable"}</p><details><summary>{source.status==="observed"?"Context and source":"Collection limit"}</summary><p>{mortgageEnglish(source.detail)}</p>{source.lastKnown&&<p>Last known date: {source.lastKnown.date}, collected on {dateTime(source.lastKnown.collectedAt)}. This date has not been reconfirmed.</p>}<p><a href={source.sourceUrl} target="_blank" rel="noreferrer">{mortgageEnglish(source.sourceTitle)}</a></p><p>{source.collectedAt?`Collected: ${dateTime(source.collectedAt)} (Vancouver).`:"No collection recorded."}</p></details></article>)}</section>;
}
