import { useEffect, useRef, useState } from "react";
import { ProjectDialog } from "./ProjectDialog";
import { workerRequestHeaders } from "../worker-transport";
import type { WorkerConfig } from "../types";
import type { PropertyCard } from "../property-api";
import type { VehicleCard } from "../vehicle-api";

type Card = PropertyCard | VehicleCard;
type Kind = "property" | "vehicle";
const labels = {rank:"Personal rank",price:"Price",area:"Sq. ft.",beds:"Beds",entrances:"Entrances",mileage:"Mileage",year:"Model year",added:"Recently added"};
type Field = keyof typeof labels;
type Ranking = {ids:string[]; revision:number};
const title = (card:Card) => "address" in card ? card.address : card.title;
function metric(card:Card, field:Field, ranks:Map<string,number>) {
  switch (field) {
    case "rank": return ranks.get(card.listingId);
    case "price": return card.priceCad.value;
    case "added": return card.firstObservedAt ? Date.parse(card.firstObservedAt) : null;
    case "area": return "address" in card ? card.livingAreaSqFt?.value : null;
    case "beds": return "address" in card ? card.bedrooms.value : null;
    case "entrances": return "address" in card ? card.entranceCount?.value : null;
    case "mileage": return "title" in card ? card.mileageKm.value : null;
    case "year": return "title" in card ? card.year.value : null;
  }
}
async function readRank(config:WorkerConfig,kind:Kind,change?:{ids:string[];expectedRevision:number}):Promise<Ranking> {
  const res = await fetch(config.Endpoint.replace(/\/$/,"")+"/"+kind+"-project/personal-ranking",{
    method:change?"POST":"GET",headers:workerRequestHeaders(config,!!change),body:change?JSON.stringify(change):undefined,
    signal:AbortSignal.timeout(12000),cache:"no-store"});
  if (!res.ok) throw Error(res.status===409?"Personal ranking changed. Reopen it before saving.":"Personal ranking unavailable. Check the paired PC.");
  const result = await res.json();
  if (!result || !Number.isSafeInteger(result.revision) || result.revision<0 || !Array.isArray(result.ids) ||
      !result.ids.every((id:unknown)=>typeof id==="string") || new Set(result.ids).size!==result.ids.length) throw Error("Personal ranking could not be verified.");
  return result;
}
export function useProjectOrder(config:WorkerConfig,kind:Kind,pool:Card[]) {
  const [field,setField]=useState<Field>("rank"), [descending,setDescending]=useState(false);
  const [ranking,setRanking]=useState<Ranking|null>(null), [editing,setEditing]=useState(false);
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false);
  const generation=useRef(0);
  useEffect(()=>{
    const id=++generation.current;
    setRanking(null);setEditing(false);setBusy(false);setMessage("");
    if(config.Endpoint && config.ApiKey) readRank(config,kind).then(result=>{if(id===generation.current)setRanking(result);}).catch(()=>{});
    return ()=>{generation.current++;};
  },[config.Endpoint,config.ApiKey,kind]);
  async function open() {
    const id=++generation.current; setBusy(true); setMessage("");
    try {const current=await readRank(config,kind);if(id===generation.current){setRanking(current);setEditing(true);}}
    catch(e){if(id===generation.current)setMessage((e as Error).message);}
    finally{if(id===generation.current)setBusy(false);}
  }
  async function save(ids:string[]) {
    if (!ranking || busy) return;
    const id=generation.current; setBusy(true);setMessage("");
    try {
      const stored=await readRank(config,kind,{ids,expectedRevision:ranking.revision});
      const current=await readRank(config,kind);
      if(id!==generation.current)return;
      setRanking(current);setEditing(false);
      if(stored.revision!==current.revision || JSON.stringify(current.ids)!==JSON.stringify(ids)) throw Error("Personal ranking changed. Reopen it to review.");
    } catch(e){if(id===generation.current){setEditing(false);setMessage((e as Error).message);}}
    finally{if(id===generation.current)setBusy(false);}
  }
  const ranks=new Map((ranking?.ids??[]).map((id,i)=>[id,i]));
  function sort<T extends {card:Card}>(rows:T[]) {
    return [...rows].sort((a,b)=>{
      const x=metric(a.card,field,ranks),y=metric(b.card,field,ranks);
      const tie=a.card.listingId.localeCompare(b.card.listingId,"en");
      if(x==null && y==null)return field==="rank"?0:tie; // Unranked listings keep the existing deal order.
      if(x==null)return 1;if(y==null)return -1;
      return (descending?y-x:x-y)||tie;
    });
  }
  const fields:Field[]=kind==="property"?["rank","price","area","beds","entrances","added"]:["rank","price","mileage","year","added"];
  const orderFields=<div className="project-order">
    <label>Order by <select value={field} onChange={e=>{const next=e.target.value as Field;setField(next);setDescending(next==="added"||next==="year");}}>{fields.map(f=><option key={f} value={f}>{labels[f]}</option>)}</select></label>
    <button type="button" onClick={()=>setDescending(!descending)} aria-label={"Sort direction: "+(descending?"descending":"ascending")}>{descending?"Descending":"Ascending"}</button>
    <button type="button" disabled={busy} onClick={()=>void open()}>{kind==="property" ? "Edit personal ranking" : "Personal ranking"}</button></div>;
  const controls=<>{kind==="property" ? <details className="property-sort"><summary>Sort</summary>{orderFields}</details> : orderFields}
    {message&&<p role="alert">{message}</p>}
    {editing && ranking && <RankEditor pool={pool} initial={ranking.ids} busy={busy} close={()=>{if(!busy)setEditing(false);}} save={ids=>void save(ids)}/>}</>;
  return {sort,controls};
}
function RankEditor({pool,initial,busy,close,save}:{pool:Card[];initial:string[];busy:boolean;close:()=>void;save:(ids:string[])=>void}) {
  const [ids,setIds]=useState(initial);
  const drag=useRef<string|null>(null);
  const names=new Map(pool.map(c=>[c.listingId,title(c)]));
  function move(id:string,before:string) {
    setIds(previous=>{const next=[...previous],source=next.indexOf(id),target=next.indexOf(before);if(source<0||target<0)return previous;next.splice(source,1);next.splice(target,0,id);return next;});
  }
  return <ProjectDialog title="Personal ranking" onClose={close}>
    <fieldset disabled={busy} className="rank-editor"><legend>Preferred listings</legend>
    <ol>{ids.map((id,i)=><li key={id} data-rank-id={id}><strong>{names.get(id)??"Unavailable listing"}</strong>
      <span className="rank-handle" aria-hidden="true" onPointerDown={e=>{drag.current=id;e.currentTarget.setPointerCapture(e.pointerId);}}
       onPointerCancel={()=>{drag.current=null;}} onPointerUp={e=>{const target=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>("[data-rank-id]")?.dataset.rankId;if(drag.current===id&&target)move(id,target);drag.current=null;}}>⠿</span>
      <button type="button" disabled={i===0} onClick={()=>move(id,ids[i-1])} aria-label={"Move up "+names.get(id)}>↑</button>
      <button type="button" disabled={i===ids.length-1} onClick={()=>move(id,ids[i+1])} aria-label={"Move down "+names.get(id)}>↓</button>
      <button type="button" onClick={()=>setIds(ids.filter(v=>v!==id))} aria-label={"Remove "+names.get(id)}>Remove</button></li>)}</ol>
    <label>Add a listing <select value="" onChange={e=>{const id=e.target.value;if(id)setIds([...ids,id]);}}><option value="">Choose a listing</option>{pool.filter(c=>!ids.includes(c.listingId)).map(c=><option key={c.listingId} value={c.listingId}>{title(c)}</option>)}</select></label>
    <button type="button" disabled={JSON.stringify(initial)===JSON.stringify(ids)} onClick={()=>save(ids)}>{busy?"Saving…":"Save personal ranking"}</button></fieldset>
  </ProjectDialog>;
}
