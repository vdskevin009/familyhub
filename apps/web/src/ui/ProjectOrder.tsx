import { useEffect, useRef, useState } from "react";
import { RankEditor } from "./RankEditor";
import type {RankSection, RankingView} from "../../../worker/src/project-ranking";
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
async function readRank(config:WorkerConfig,kind:Kind,change?:{ids:string[]; token:string; section:RankSection}, legacy=false):Promise<Ranking & {sections?:RankingView["sections"]}> {
  const root=config.Endpoint.replace(/\/$/,"")+"/"+kind+"-project/personal-ranking";
  const res=await fetch(root+(legacy?"":"/sections"),{
    method:change?"POST":"GET",headers:workerRequestHeaders(config,!!change),body:change?JSON.stringify(change):undefined,
    signal:AbortSignal.timeout(12000),cache:"no-store"});
  if (res.status===404 && !change && !legacy) return readRank(config,kind,undefined,true);
  if (!res.ok) throw Error(res.status===409?"Listings or ranking changed. Reopen the ranking to review.":"Personal ranking unavailable. Check the paired PC.");
  const result=await res.json();
  const ids=(v:unknown):v is string[]=>Array.isArray(v) && v.every(id=>typeof id==="string") && new Set(v).size===v.length;
  if (!result || !Number.isSafeInteger(result.revision) || result.revision<0 || !ids(result.ids) ||
    (!legacy && !["following","none","not-following"].every(key=>{
      const group=result.sections?.[key];
      return group && ids(group.ids) && ids(group.members) && group.ids.every((id:string)=>group.members.includes(id)) &&
        typeof group.token==="string" && /^[a-f0-9]{64}$/.test(group.token);
    }))) throw Error("Personal ranking could not be verified.");
  return result;
}
export function useProjectOrder(config:WorkerConfig,kind:Kind,pool:Card[],initialSection:RankSection,followingRevision:number|undefined) {
  const [field,setField]=useState<Field>("rank"), [descending,setDescending]=useState(false);
  const [ranking,setRanking]=useState<Awaited<ReturnType<typeof readRank>>|null>(null), [editing,setEditing]=useState(false);
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false);
  const generation=useRef(0), pending=useRef(false);
  useEffect(()=>{
    const id=++generation.current;
    pending.current=false;setRanking(null);setEditing(false);setBusy(false);setMessage("");
    if(config.Endpoint && config.ApiKey && followingRevision!==undefined) readRank(config,kind).then(result=>{if(id===generation.current)setRanking(result);}).catch(()=>{});
    return ()=>{generation.current++;};
  },[config.Endpoint,config.ApiKey,kind,followingRevision]);
  async function open() {
    if(pending.current)return;
    const id=++generation.current; pending.current=true;setBusy(true); setMessage("");
    try {const current=await readRank(config,kind);if(id===generation.current){
      setRanking(current);
      if(!current.sections)throw Error("Update the paired PC to edit section rankings.");
      const byId=new Map(pool.map(card=>[card.listingId,card.followStatus??(card.followed?"following":"none")]));
      if(Object.entries(current.sections).some(([section,group])=>group.members.some(id=>byId.get(id)!==section)) ||
        Object.values(current.sections).reduce((n,group)=>n+group.members.length,0)!==byId.size)
        throw Error("Listings changed. Refresh the catalogue before editing.");
      setEditing(true);
    }}
    catch(e){if(id===generation.current)setMessage((e as Error).message);}
    finally{if(id===generation.current){pending.current=false;setBusy(false);}}
  }
  async function save(section:RankSection,ids:string[]) {
    if (!ranking?.sections || pending.current) return;
    const id=generation.current;pending.current=true;setBusy(true);setMessage("");
    try {
      const stored=await readRank(config,kind,{ids,token:ranking.sections[section].token,section});
      const current=await readRank(config,kind);
      if(id!==generation.current)return;
      setRanking(current);
      if(!current.sections || current.sections[section].token!==stored.sections?.[section].token ||
          JSON.stringify(current.sections[section].ids)!==JSON.stringify(ids)) throw Error("Ranking changed. Reopen it to review.");
      setEditing(false);
    } catch(e){if(id===generation.current){setEditing(false);setMessage((e as Error).message);}}
    finally{if(id===generation.current){pending.current=false;setBusy(false);}}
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
    <button type="button" id={"rank-opener-"+kind} aria-disabled={busy} onClick={()=>void open()}>{kind==="property" ? "Edit personal ranking" : "Personal ranking"}</button></div>;
  const controls=<>{kind==="property" ? <details className="property-sort"><summary>Sort</summary>{orderFields}</details> : orderFields}
    {message&&<p role="alert">{message}</p>}
    {editing && ranking?.sections && <RankEditor openerId={"rank-opener-"+kind} names={new Map(pool.map(c=>[c.listingId,title(c)]))} groups={ranking.sections} initialSection={initialSection} busy={busy} close={()=>{if(!pending.current)setEditing(false);}} save={(section,ids)=>void save(section,ids)}/>}</>;
  return {sort,controls};
}
