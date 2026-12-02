import type { Evidence } from "../../worker/src/property-model";
import type { PropertyCard } from "./property-api";
import type { VehicleCard } from "./vehicle-api";
import { activeOffer, currentFact, evaluateSales, rankProjectCards, vehicleAsks, type Sale } from "./opportunity-analysis";

type Card = PropertyCard | VehicleCard;
type EvidenceState = "strength" | "drawback" | "unknown" | "context";
type Component = { label: string; detail: string; state: EvidenceState; points: number | null; weight: number; source?: Evidence<unknown> };
export type PropertyWorksheet = { rows: Sale[]; area: string; source: string };
export const emptyPropertyWorksheet = (): PropertyWorksheet => ({rows: [], area: "", source: ""});
export type ProjectRating = { score: number | null; coverage: number; hardMismatch: boolean; components: Component[] };

const title: Record<string, string> = {budget:"Asking price vs. budget", bedrooms:"Bedrooms", neighbourhood:"Location", entrances:"Separate entrances", suv:"Family SUV", used:"Used", area:"Metro Vancouver"};
const money = (value:number) => new Intl.NumberFormat("en-CA", {style:"currency",currency:"CAD",maximumFractionDigits:2}).format(value);
const midpoint = (values: number[]) => { const s = [...values].sort((a,b) => a-b); const i = Math.floor(s.length/2); return s.length % 2 ? s[i] : (s[i-1]+s[i])/2; };
const clamp = (n:number) => Math.max(0, Math.min(100, n));
const relativeValue = (price:number, reference:number) => clamp(50 + 200 * (reference-price) / reference);
const publicSource = (input: string) => { try { const u=new URL(input); return u.protocol==="https:" && !u.username && !u.password; } catch { return false; } };
const criterionWeight: Record<string, number> = {budget:15, bedrooms:12, neighbourhood:15, entrances:16, suv:14, used:8, area:10};

export function projectRating(card: Card, pool: readonly Card[], at: number, worksheet?: PropertyWorksheet): ProjectRating {
  const vehicle = "awd" in card;
  const components: Component[] = [];
  const add = (label:string, detail:string, weight:number, points:number|null, source?:Evidence<unknown>, neutral=false) => {
    const state: EvidenceState = points === null ? "unknown" : neutral || points === 50 ? "context" : points > 50 ? "strength" : "drawback";
    components.push({label, detail, state, points, weight, source});
  };
  const priceCurrent = currentFact(card.priceCad, at);
  const availability = activeOffer(card,at);
  const priced = (value: number | null, label: string) => value === null ? label : money(value);
  const vehicleTotal = (sample: VehicleCard) => {
    const fee=sample.mandatoryFeesCad;
    return currentFact(sample.priceCad,at) && fee && currentFact(fee,at) ?
      sample.priceCad.value! + fee.value! : null;
  };
  const total = vehicle ? vehicleTotal(card) : null;
  for (const check of card.criteria) {
    const pass = check.id === "budget" ? (vehicle ? total === null ? (priceCurrent && card.priceCad.value! > card.preferences.budgetTargetCad[1] ? false : null) : total <= card.preferences.budgetTargetCad[1] : priceCurrent ? check.pass : null) : check.pass;
    const label = vehicle && check.id === "budget" ? "All-in price vs. budget" : title[check.id] ?? check.id;
    let detail = pass === null ? "Needs evidence." : pass ? "Matches your search." : "Does not match your search.";
    if (check.id === "budget" && vehicle) detail = total === null ? (pass === false ? "The asking price alone is above budget; additional fees are unconfirmed." : "A current asking price and all mandatory fees are needed to compare with your budget.") : money(total) + " before taxes, including documented mandatory fees. " + detail;
    if (check.id === "budget" && !vehicle) detail = !priceCurrent ? "Reconfirm the dated asking price." : priced(card.priceCad.value, detail) + ". " + detail;
    if (check.id === "bedrooms" && check.evidence.value !== null) detail = String(check.evidence.value) + " bedrooms. " + detail;
    add(label, detail, criterionWeight[check.id] ?? 8, pass === null ? null : pass ? 100 : 0, check.evidence);
  }
  const condition = card.condition;
  const conditionValue = condition?.value;
  if (conditionValue === "good" || conditionValue === "needs-work") add("Condition",conditionValue === "good" ? "Good condition reported by the source; not an inspection." : "Work reported by the source; confirm the scope.",8,conditionValue === "good" ? 75 : 25,condition);
  else add("Condition","No condition assessment with enough evidence to score.",8,null,condition);
  if (vehicle) {
    add("AWD preference",card.awd.value == null ? "Drivetrain unconfirmed." : card.awd.value ? "Matches AWD preference." : "Not AWD; this is a preference, not a requirement.",6,card.awd.value == null ? null : card.awd.value ? 100 : 0,card.awd);
    add("Mandatory fees",total === null ? "The all-in price before tax is unconfirmed." : money(card.mandatoryFeesCad!.value!) + " documented fees; " + money(total) + " including fees, before taxes.",5,total === null ? null : 50,card.mandatoryFeesCad);
    const peers = vehicleAsks(card,pool.filter((x): x is VehicleCard => "awd" in x),at);
    const peerTotals = peers.map(vehicleTotal).filter((n): n is number => n !== null);
    const peerMedian = peerTotals.length >= 3 ? midpoint(peerTotals) : null;
    add("Comparable asking prices",total !== null && peerMedian !== null ? "Compared with the " + money(peerMedian) + " median of " + peerTotals.length + " qualifying local asking prices with documented fees. Not sale prices." : "Need this offer and at least 3 similar local listings with fresh prices and documented mandatory fees.",25,total === null || peerMedian === null ? null : relativeValue(total,peerMedian));
    const mileage = card.mileageKm;
    const verifiedMileage = currentFact(mileage,at);
    const peerMileage = peers.length >= 3 ? midpoint(peers.map(p=>p.mileageKm.value!)) : null;
    add("Mileage",!verifiedMileage ? "Mileage unavailable or needs a fresh source." : mileage.value!.toLocaleString("en-CA") + " km reported." + (peerMileage != null ? " Peer median: " + peerMileage.toLocaleString("en-CA") + " km." : " Not enough matching listings to score; no mileage cutoff assumed."),8,!verifiedMileage || peerMileage == null || peerMileage <= 0 ? null : relativeValue(mileage.value!,peerMileage),mileage);
    const history=card.accidentHistory;
    const statement=history.value?.trim();
    const adverse=statement && /^(?:(?:accident|collision|damage)(?:\s+(?:reported|recorded|confirmed)|\s*:)|(?:rebuilt|salvage)\s+(?:title|status))/i.test(statement) && !/\b(?:none|unknown|unconfirmed|not reported|no record|none reported)\b/i.test(statement);
    add("Accident history", statement ? (adverse ? "Adverse history reported; verify independently. " : "Source statement, not independent confirmation: ") + statement : "Request the vehicle history report.",10,adverse ? 15 : null,history);
  } else {
    const fee = card.monthlyStrataFeeCad;
    add("Ownership fees",fee?.value == null ? "Strata fees and tenure need confirmation." : money(fee.value) + "/month documented; this is not the total ownership cost.",6,fee?.value == null ? null : 50,fee);
    const livingArea=card.livingAreaSqFt;
    const area=worksheet?.area || (livingArea?.value != null ? String(livingArea.value) : "");
    const source=worksheet?.source || livingArea?.sourceUrl || "";
    const areaKnown=Number.isFinite(Number(area)) && Number(area)>0 && publicSource(source);
    add("Living area",areaKnown ? Number(area).toLocaleString("en-CA") + " sq. ft. documented; no separate size target assumed." : "Living area needs a dated source; bedroom count is assessed separately.",5,areaKnown ? 50 : null,livingArea);
    const sales=worksheet ? evaluateSales(card,worksheet.rows,at,area,source) : null;
    add("Comparable sales",sales?.range ? sales.verdict + " (" + sales.count + " user-reviewed sales; " + money(sales.range.low) + "–" + money(sales.range.high) + ")." : sales?.verdict ?? "No verified closed sale comparison. Use the documented comparable sales worksheet.",23,sales?.range ? relativeValue(card.priceCad.value!,(sales.range.low+sales.range.high)/2) : null);
  }
  const max = components.reduce((sum,c)=>sum+c.weight,0);
  const known = components.filter(c=>c.points!==null).reduce((sum,c)=>sum+c.weight,0);
  // A neutral prior means missing signals cannot contribute a positive or a negative claim.
  // Hard, documented mismatches cannot outrank eligible listings on value alone.
  const provisional = Math.round(components.reduce((sum,c)=>sum+c.weight*(c.points??50),0)/max);
  const hardMismatch = components.some(c=>c.points===0 && (c.label.includes("budget") || ["Bedrooms","Location","Separate entrances","Family SUV","Used","Metro Vancouver"].includes(c.label)));
  return {score: availability && priceCurrent && known > 0 ? Math.min(provisional,hardMismatch ? 49 : 100) : null, coverage:Math.round(100*known/max),hardMismatch,components};
}

export function ratedProjectCards<T extends Card>(cards: readonly T[], pool: readonly T[], at: number, worksheets: Readonly<Record<string, PropertyWorksheet>> = {}) {
  const tier = (card:Card) => activeOffer(card,at) ? 0 : card.status === "active" || card.status === "unknown" ? 1 : 2;
  return rankProjectCards(cards,at).map(card=>({card,rating:projectRating(card,pool,at,worksheets[card.listingId])})).sort((a,b)=>
    tier(a.card)-tier(b.card) || Number(a.rating.hardMismatch)-Number(b.rating.hardMismatch) || (b.rating.score ?? -1) - (a.rating.score ?? -1) || (a.rating.score !== null && b.rating.score !== null ? b.rating.coverage-a.rating.coverage : 0));
}
