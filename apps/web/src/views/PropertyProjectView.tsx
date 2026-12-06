import { ProjectCardSkeletons, ProjectSearchDetails } from "../ui/ProjectBrowse";
import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ExternalLink,Home,RefreshCw} from 'lucide-react';
import type {WorkerConfig} from '../types';
import {fetchProperties,followProperty,compareProperties,savePropertyCover,type PropertyCard,type PropertySnapshot} from '../property-api';
import { ListingDates, ProjectSyncNote } from '../ui/ProjectActivity';
import { ProjectDialog as Dialog } from '../ui/ProjectDialog';
import { PropertyCoverEditor, PropertyCoverPhoto } from '../ui/PropertyCoverPhoto';
import { OpportunityDossier } from '../ui/OpportunityDossier';
import { criteriaLabel, currentFact, listingStatus, priceQualification } from '../opportunity-analysis';
import { useOfferTime } from '../ui/useOfferTime';
import { ratedProjectCards, type PropertyWorksheet } from '../project-rating';
import { RatingBreakdown, ScoreButton } from '../ui/ProjectRating';
import type { PropertyFollowStatus } from '../../../worker/src/property-model';
import { PropertyFacts } from "../ui/PropertyFacts";
import { useProjectOrder } from "../ui/ProjectOrder";
import '../property-project.css';

const decisions = [
 ['none','None'],
 ['following','Following'],
 ['not-following','Not following'],
] as const satisfies ReadonlyArray<readonly [PropertyFollowStatus,string]>;
const filters = [['following','Following'], ['none','New'], ['not-following','Not following']] as const;
const money=(v:number|null|undefined)=>v==null?'Needs review':new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD',maximumFractionDigits:0}).format(v);
const statuses:Record<string,string>={active:'For sale',sold:'Sold',withdrawn:'Removed',unavailable:'Unavailable',unknown:'Status unconfirmed'};
export default function PropertyProjectView({config,onBack,initialListingId}:{config:WorkerConfig;onBack:()=>void;initialListingId?:string}){
 const at = useOfferTime();
 const [snapshot,setSnapshot]=useState<PropertySnapshot|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[filter,setFilter]=useState<PropertyFollowStatus>('following'),[detail,setDetail]=useState<string|null>(null),[selected,setSelected]=useState<string[]>([]),[comparison,setComparison]=useState<Awaited<ReturnType<typeof compareProperties>>|null>(null);
 const filterNav = useRef<HTMLElement>(null);
 const [coverRefresh,setCoverRefresh]=useState(0);
 const [worksheets,setWorksheets]=useState<Record<string,PropertyWorksheet>>({});
 useEffect(()=>{setWorksheets({});},[config.Endpoint,config.ApiKey]);
 const active=useRef(true);useEffect(()=>{active.current=true;const controller=new AbortController();fetchProperties(config,controller.signal).then(s=>{if(active.current){setSnapshot(s);setDetail(s.cards.some(c=>c.listingId===initialListingId) ? initialListingId! : null);}}).catch(e=>{if(!controller.signal.aborted&&active.current)setError(e.message);});return()=>{active.current=false;controller.abort();};},[config.Endpoint,config.ApiKey,initialListingId]);
 async function reload(){
   setBusy(true);
   setError('');
   try {
     const next = await fetchProperties(config);
     if (active.current) {
       setSnapshot(next);
       setCoverRefresh(previous=>previous+1);
     }
   } catch (e) {
     if (active.current) setError((e as Error).message);
   } finally {
     if (active.current) setBusy(false);
   }
 }
 async function follow(card:PropertyCard, next:PropertyFollowStatus) {
   if (!snapshot || busy || next === card.followStatus) return;
   setBusy(true);
   setError('');
   try {
     await followProperty(config,card,next,snapshot.followingRevision,crypto.randomUUID());
     const confirmed = await fetchProperties(config);
     if (!active.current) return;
     setSnapshot(confirmed);
     const updated = confirmed.cards.find(item=>item.listingId===card.listingId);
     const focus = document.activeElement;
     if (updated?.followStatus !== filter &&
         (focus === document.body || focus?.id === `decision-${card.listingId}`)) {
       filterNav.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
     }
   } catch (e) {
     if (active.current) setError((e as Error).message);
     try {
       const confirmed = await fetchProperties(config);
       if (active.current) setSnapshot(confirmed);
     } catch { /* Keep the last confirmed state. Never replay an uncertain write. */ }
   } finally {
     if (active.current) setBusy(false);
   }
 }
 async function compare(){if(busy||selected.length<2)return;setBusy(true);setError('');try{const c=await compareProperties(config,selected);if(active.current)setComparison(c);}catch(e){if(active.current)setError((e as Error).message);}finally{if(active.current)setBusy(false);}}
 async function changeCover(listingId: string, photo: string | null) {
   if (!snapshot?.coverPhotos || busy) throw Error('Cover photo editing is temporarily unavailable.');
   setBusy(true);
   try {
     const version = await savePropertyCover(config, listingId, snapshot.coverPhotos.get(listingId) ?? null, photo);
     if (active.current) setSnapshot(previous => {
       if (!previous?.coverPhotos) return previous;
       const coverPhotos = new Map(previous.coverPhotos);
       if (version === null) coverPhotos.delete(listingId);
       else coverPhotos.set(listingId, version);
       return { ...previous, coverPhotos };
     });
   } finally {
     if (active.current) setBusy(false);
   }
 }
 const [ratingId,setRatingId]=useState<string|null>(null);
 const pool=snapshot?.cards??[];
 const order=useProjectOrder(config,"property",pool,filter,snapshot?.followingRevision);
 const cards=order.sort(ratedProjectCards(pool.filter(c=>c.followStatus===filter),pool,at,worksheets)),current=snapshot?.cards.find(c=>c.listingId===detail);
 const selectedRating=cards.find(({card})=>card.listingId===ratingId);
 return <section className="property-project property-search"><button className="property-back" onClick={onBack}><ArrowLeft size={16}/> Projects</button><header className="property-heading"><div><h1>Property search</h1></div>{snapshot && <ProjectSyncNote sync={snapshot.sync} compact/>}<button aria-label="Refresh properties" disabled={busy} onClick={()=>void reload()}><RefreshCw size={19}/></button></header><ProjectSearchDetails><span>Lower Lonsdale</span><span>3+ bedrooms</span><span>2 entrances</span><span>Up to $1.7M CAD</span></ProjectSearchDetails>
 <nav ref={filterNav} className="property-filters property-decision-filters" aria-label="Followed properties">
   {filters.map(([id,label])=><button key={id} type="button" aria-pressed={filter===id} aria-label={label} aria-describedby={snapshot?'property-count-'+id:undefined} onClick={()=>setFilter(id)}>{label}{snapshot && <small id={'property-count-'+id}> {pool.filter(card=>card.followStatus===id).length}<span className="sr-only"> listings</span></small>}</button>)}
 </nav>
 {snapshot&&initialListingId&&!snapshot.cards.some(c=>c.listingId===initialListingId)&&<p role="status">This listing is no longer in the selection.</p>}
 {error&&<p role="alert" className="property-error">{error}</p>}{!snapshot&&!error&&<ProjectCardSkeletons label="Loading properties" />}{snapshot&&<><div className="property-list-heading"><strong>{cards.length} {cards.length===1?'property':'properties'}</strong>{order.controls}{selected.length>0 && <button disabled={selected.length<2||busy} onClick={()=>void compare()}>Compare ({selected.length}/3)</button>}</div>{!cards.length&&<div className="property-empty"><Home/><p>{filter==='following'?'No followed properties.':'No properties in this selection.'}</p></div>}<div className="property-grid">{cards.map(({card,rating})=>{const fit=criteriaLabel(card,at);return <article className="property-card" key={card.listingId}><PropertyCoverPhoto card={card} config={config} version={snapshot.coverPhotos?.get(card.listingId)} refresh={coverRefresh}/><div className="property-card-content"><div className="property-price-row"><div><strong className="property-price">{money(card.priceCad.value)}</strong>{priceQualification(card.priceCad,at) && <small className="project-price-as-of">{priceQualification(card.priceCad,at)}</small>}</div><label className="property-decision">
 <span>Follow status</span>
 <select id={`decision-${card.listingId}`} aria-label={`Follow status for ${card.address}`} value={card.followStatus} disabled={busy}
   onChange={e=>void follow(card,e.currentTarget.value as PropertyFollowStatus)}>
   {decisions.map(([value,label])=><option key={value} value={value} disabled={value==='none' && !card.canClearDecision && card.followStatus!=='none'}>{label}</option>)}
 </select>
 </label></div><h2><button id={`project-listing-${card.listingId}`} onClick={()=>setDetail(card.listingId)}>{card.address}</button></h2><PropertyFacts card={card}/><p className="property-meta">{listingStatus(card,at)}</p><ListingDates listedOn={card.listedOn?.value} updatedAt={card.materialUpdatedAt}/><div className="property-badges"><ScoreButton rating={rating} title={card.address} onClick={()=>setRatingId(card.listingId)}/><button className={fit.complete?'confirmed':'incomplete'} onClick={()=>setDetail(card.listingId)}>{fit.text}</button></div><div className="property-card-actions"><span className="property-airbnb">Airbnb: {card.airbnb.status==='prohibited'?'Not permitted':card.airbnb.status==='conditional'?'conditions':'unconfirmed'}</span><a href={card.url} target="_blank" rel="noopener noreferrer">View listing <ExternalLink size={13}/></a></div><label className="property-select"><input type="checkbox" checked={selected.includes(card.listingId)} disabled={!selected.includes(card.listingId)&&selected.length>=3} onChange={e=>setSelected(ids=>e.target.checked?[...ids,card.listingId]:ids.filter(id=>id!==card.listingId))}/>Select<span className="sr-only"> {card.address} for comparison</span></label></div></article>;})}</div></>}
 {selectedRating&&<Dialog title={"Rating: "+selectedRating.card.address} onClose={()=>setRatingId(null)}><RatingBreakdown rating={selectedRating.rating}/></Dialog>}
 {current&&<Dialog title={current.address} fallbackFocusId={`project-listing-${current.listingId}`} onClose={()=>setDetail(null)}>{snapshot?.coverPhotos && <PropertyCoverEditor key={current.listingId} version={snapshot.coverPhotos.get(current.listingId)} save={photo=>changeCover(current.listingId,photo)}/>}<OpportunityDossier key={current.listingId} kind="property" card={current} worksheet={worksheets[current.listingId]} onWorksheet={value=>setWorksheets(previous=>({...previous,[current.listingId]:value}))}/><details className="property-airbnb-detail"><summary>Rental rules and sources</summary><p>{current.airbnb.status==='prohibited'?'Not permitted according to collected evidence':current.airbnb.status==='conditional'?'Conditions to review':'Needs review'}</p><small>City, province and strata. No rental income assumed.</small>{current.airbnb.evidence.map((e,i)=><p key={i}><a href={e.url} target="_blank" rel="noopener noreferrer">{e.note}</a><small>{new Date(e.checkedAt).toLocaleDateString('en-CA')}</small></p>)}</details><details><summary>Listing history</summary>{current.changes.length?current.changes.map((c,i)=><p key={i}>{c.field==='priceCad'?`${money(c.before as number|null)} → ${money(c.after as number|null)}`:`${statuses[String(c.before)]??'?'} → ${statuses[String(c.after)]??'?'}`} <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer">{new Date(c.observedAt).toLocaleDateString('en-CA')}</a></p>):<p>No change observed.</p>}</details></Dialog>}
 {comparison&&<Dialog title="Compare properties" onClose={()=>setComparison(null)}><div className="property-compare-scroll"><table><thead><tr><th>Property</th>{comparison.map(c=><th key={c.listingId}><a href={c.url} target="_blank" rel="noopener noreferrer">{c.address}</a></th>)}</tr></thead><tbody>{([['Asking price',c=>[money(c.priceCad.value),priceQualification(c.priceCad,at)].filter(Boolean).join(' · ')],['Monthly strata fees',c=>money(c.monthlyStrataFeeCad?.value)],['Below budget',c=>currentFact(c.priceCad,at)?money(c.budgetHeadroomCad):'Needs review'],['Observed price drop',c=>currentFact(c.priceCad,at)?money(c.askingPriceReductionCad):'Needs review'],['Status',c=>listingStatus(c,at)],['Airbnb',c=>c.airbnb.status==='prohibited'?'Not permitted':c.airbnb.status==='conditional'?'Conditions':'Needs review']] as Array<[string,(c:NonNullable<typeof comparison>[number])=>string]>).map(([label,render])=><tr key={label as string}><th>{label as string}</th>{comparison.map(c=><td key={c.listingId}>{(render as (c:NonNullable<typeof comparison>[number])=>string)(c)}</td>)}</tr>)}</tbody></table></div><p>An asking price drop or room in the budget is not realized savings. Taxes, financing, insurance and purchase costs are excluded.</p></Dialog>}
 </section>;
}
