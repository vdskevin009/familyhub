import type { Candidate, NotificationEvidence } from './notification-model.js';
import { propertyCard, type Evidence, type PropertyObservation } from './property-model.js';
import { vehicleCard, type VehicleObservation } from './vehicle-model.js';
export type ProjectActionEvidence = { observations: (PropertyObservation | VehicleObservation)[] };

const day=86_400_000;
export const actionCategories=['open-claim','new-property','new-vehicle'] as const;
export const isActionCategory=(value:string)=>actionCategories.some(kind=>kind===value);
type Domain='property'|'vehicle';
type Observation=PropertyObservation|VehicleObservation;
const normalized=(value:unknown)=>String(value??'').trim().toLowerCase();
const vehicleMatchFields = ['make', 'model', 'year', 'trim', 'awd'] as const;
function listingURL(input:string) {
  const url=new URL(input);
  url.hash='';
  for(const key of Array.from(url.searchParams.keys())) if(/^(utm_|gclid$|fbclid$)/i.test(key))url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}
function latest(evidence:ProjectActionEvidence) {
  const groups=new Map<string,Observation[]>();
  for(const row of evidence.observations) {
    const rows=groups.get(row.listingId)??[];
    rows.push(row);groups.set(row.listingId,rows);
  }
  return [...groups.values()].flatMap(rows=>{
    const sorted=rows.slice().sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt));
    const row=sorted[0];
    if (conflictingAmounts(rows.map(obs => obs.priceCad), 'priceBasis' in row ? row.priceCad : undefined) ||
        ('priceBasis' in row && conflictingAmounts(rows.map(obs => 'mandatoryFeesCad' in obs ? obs.mandatoryFeesCad : undefined), row.mandatoryFeesCad))) return [];
    if(sorted[1] && Date.parse(sorted[1].observedAt)===Date.parse(row.observedAt))return [];
    return [{row,first:Date.parse(sorted[sorted.length-1].observedAt)}];
  });
}

function conflictingAmounts(facts: (Evidence<number> | undefined)[], selected?: Evidence<number>) {
  const values = new Map<number, number>();
  for (const fact of facts) {
    if (fact?.value == null || !fact.checkedAt) continue;
    const time = Date.parse(fact.checkedAt);
    if (values.has(time) && values.get(time) !== fact.value) return true;
    // A re-fetched observation may carry an older fact than the one already on file.
    if (selected?.checkedAt && time > Date.parse(selected.checkedAt) && fact.value !== selected.value) return true;
    values.set(time, fact.value);
  }
  return false;
}

function cents(amount: number | null) {
  if (amount === null || amount < 0) return null;
  const value = Math.round(amount * 100);
  return Number.isSafeInteger(value) && Math.abs(amount * 100 - value) <= 0.000001 ? value : null;
}

function vehicleQuote(row: VehicleObservation, fresh: (time: string | null) => boolean) {
  const fee = row.mandatoryFeesCad;
  if (!fee || row.priceBasis !== 'before-tax' || row.awd.value !== true || row.used.value !== true ||
      row.greaterVancouver.value !== true || row.mileageKm.value === null) return null;
  const facts = [row.statusEvidence, row.priceCad, fee, row.mileageKm, row.used, row.greaterVancouver,
    ...vehicleMatchFields.map(field => row[field])];
  if (!facts.every(fact => fact.sourceUrl && fresh(fact.checkedAt) && normalized(fact.value))) return null;
  const price = cents(row.priceCad.value), fees = cents(fee.value);
  if (price === null || price <= 0 || fees === null || !Number.isSafeInteger(price + fees)) return null;
  // The stored fee is the additional amount only. Documented inclusive prices carry a sourced zero.
  return { row, totalCents: price + fees, oldest: Math.min(Date.parse(row.observedAt), ...facts.map(fact => Date.parse(fact.checkedAt!))) };
}

/** Only existing, validated observations enter this projection; it never requests a listing. */
export function newProjectActions(domain:Domain,evidence:ProjectActionEvidence,now:Date):Candidate[] {
  const at=now.getTime(), horizon=2*day;
  const fresh=(value:string|null)=>value!==null && at-Date.parse(value)>=0 && at-Date.parse(value)<horizon;
  const entries=latest(evidence);
  const counts=new Map<string,number>();
  for (const {row} of entries) {
    const url=listingURL(row.url);
    counts.set(url,(counts.get(url)??0)+1);
  }
  const unique=entries.filter(entry=>counts.get(listingURL(entry.row.url))===1 && fresh(entry.row.observedAt) &&
    fresh(entry.row.statusEvidence.checkedAt) && fresh(entry.row.priceCad.checkedAt) && entry.row.status==='active' && entry.row.priceCad.value!==null);
  const quotes = new Map<string, NonNullable<ReturnType<typeof vehicleQuote>>>();
  const sourceCounts = new Map<string, number>();
  if (domain === 'vehicle') for (const {row} of unique) {
    if (!('priceBasis' in row) || !row.priceCad.sourceUrl) continue;
    // Cross-posts may use another listing's URL as the source of their price.
    for (const source of new Set([listingURL(row.url), listingURL(row.priceCad.sourceUrl)])) {
      sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);
    }
    const quote = vehicleQuote(row, fresh);
    if (quote) quotes.set(row.listingId, quote);
  }
  for (const [id, {row}] of quotes) {
    if (sourceCounts.get(listingURL(row.url)) !== 1 || sourceCounts.get(listingURL(row.priceCad.sourceUrl!)) !== 1) quotes.delete(id);
  }
  const results: Candidate[]=[];
  for(const {row,first} of unique) {
    if(at-first<0 || at-first>=horizon)continue;
    const quote = quotes.get(row.listingId);
    if (domain === 'vehicle' && !quote) continue;
    const card=domain==='property'?propertyCard(row,now):vehicleCard(row,now);
    if(!card.criteria.every(c=>c.pass===true && fresh(c.evidence.checkedAt)))continue;
    const dates=[first,Date.parse(row.priceCad.checkedAt!),Date.parse(row.statusEvidence.checkedAt!),...card.criteria.map(c=>Date.parse(c.evidence.checkedAt!))];
    let detail:string;
    let links=[{label:'Listing and observed price',url:row.priceCad.sourceUrl!}];
    if('awd' in card) {
      if (!quote || quote.totalCents > card.preferences.budgetTargetCad[1] * 100) continue;
      const references = [...quotes.values()].filter(({row: peer}) => peer.listingId !== card.listingId &&
        vehicleMatchFields.every(field => normalized(peer[field].value) === normalized(card[field].value)) &&
        Math.abs(peer.mileageKm.value! - card.mileageKm.value!) <= 10_000)
        .sort((a,b) => a.totalCents - b.totalCents).slice(0,3);
      if (references.length < 3 || quote.totalCents * 10 > references[0].totalCents * 9) continue;
      dates.push(quote.oldest, ...references.map(peer => peer.oldest));
      links = references.map(({row: peer, totalCents}) => {
        const fee = peer.mandatoryFeesCad!;
        const separate = listingURL(fee.sourceUrl!) !== listingURL(peer.priceCad.sourceUrl!);
        return {url: peer.priceCad.sourceUrl!, label: `Price source · ${totalCents / 100} CAD incl. fees · Price ${peer.priceCad.checkedAt!.slice(0,10)} · Fees ${fee.checkedAt!.slice(0,10)}${separate ? ' (separate source)' : ''}`};
      });
      detail='Used AWD SUV within budget including mandatory fees. Its pre-tax total is at least 10% below each of three local comparable listings of the same model year and trim, within 10,000 km. Verify the VIN and arrange an inspection.';
    } else detail='Asking price within budget, at least three bedrooms, in the target area, with two documented entrances. Check the floor plan and costs before viewing.';
    results.push({key:'new-project:'+domain+':'+row.listingId,source:domain==='vehicle'?'new-vehicle':'new-property',kind:domain==='vehicle'?'new-vehicle':'new-property',
      actionable:true,pushEligible:true,priority:1,expiresAt:new Date(Math.min(...dates)+horizon).toISOString(),title:domain==='vehicle'?'New vehicle listing to review':'New property matching your search',
      detail,target:{view:domain,recordId:row.listingId},sourceDate:row.priceCad.checkedAt!,links});
  }
  return results;
}

export function openClaimActions(snapshot:NotificationEvidence['invoices'],now:Date):Candidate[]|undefined {
  const until=Date.parse(snapshot?.lastSuccess??'')+7*day;
  if(!snapshot || snapshot.setupRequired || snapshot.busy || snapshot.error || snapshot.coverage?.complete!==true || snapshot.coverage.heldMessages!==0 || !(until>now.getTime() && until<=now.getTime()+7*day))return undefined;
  return snapshot.reconciliations.flatMap(claim=>{
    const since=claim.WorkflowChangedAt,age=now.getTime()-Date.parse(since??'');
    if(!since || !Number.isFinite(age) || age<14*day || claim.WorkflowStatus!=='open' || !['waiting-primary','waiting-secondary'].includes(claim.Status) ||
      claim.HasUnresolvedReimbursementEvidence || claim.OriginalInvoiceMissing || !(Number(claim.PotentialRemaining)>0) ||
      !snapshot.items.some(item=>item.Id===claim.ExpenseDocumentId && !item.IgnoredAt && !item.NeedsReview))return [];
    return [{key:'open-claim:'+claim.Id+':'+since,kind:'open-claim',source:'open-claim',actionable:true,pushEligible:true,priority:2,expiresAt:new Date(until).toISOString(),
      title:'Reimbursement claim to review',detail:'This claim has been open for at least 14 days and has a potential balance. Check whether it was submitted and whether a response is missing. The opening date does not establish submission to the insurer.',
      sourceDate:since,target:{view:'reimbursements',recordId:claim.Id}}];
  });
}
