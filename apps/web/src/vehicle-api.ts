import { observedChangeAt, parseProjectSync, type ProjectSync } from './project-sync';
import {isPropertyFollowStatus,type PropertyFollowStatus} from '../../worker/src/property-model';
import type {WorkerConfig} from './types';
import {workerRequestHeaders} from './worker-transport';
import {validateVehicle,vehicleCard} from '../../worker/src/vehicle-model';
export type VehicleCard=ReturnType<typeof vehicleCard>&{firstObservedAt?:string|null;materialUpdatedAt:string|null;followed:boolean;followStatus?:PropertyFollowStatus;changes:{field:string;before:unknown;after:unknown;observedAt:string;sourceUrl:string}[]};
export type VehicleSnapshot={cards:VehicleCard[];followingRevision:number;sync:ProjectSync};
function endpoint(config:WorkerConfig){if(!config.Endpoint||!config.ApiKey)throw Error('Pair your PC in Settings to load vehicles.');return config.Endpoint.replace(/\/$/,'')+'/vehicle-project';}
export function parseVehicleSnapshot(value:unknown):VehicleSnapshot {
 const s=value as {cards?:unknown;followingRevision?:unknown;followingHistory?:unknown;sync?:unknown};
 if(!s||!Array.isArray(s.cards)||!Number.isSafeInteger(s.followingRevision)||Number(s.followingRevision)<0)throw Error('Invalid vehicle response.');
 const decisions=new Map<string,boolean>();
 if(Array.isArray(s.followingHistory)) for(const d of s.followingHistory) {
   if(d && typeof d.listingId==="string" && typeof d.followed==="boolean") decisions.set(d.listingId,d.followed);
 }
 const cards=s.cards.map(raw=>{
  const p=validateVehicle(raw);if(typeof raw.followed!=='boolean'||!Array.isArray(raw.changes))throw Error('Invalid tracking response.');
  const followStatus=raw.followStatus ?? (raw.followed?'following':decisions.get(p.listingId)===false?'not-following':'none');
  if(!isPropertyFollowStatus(followStatus) || raw.followed!==(followStatus==='following')) throw Error('Invalid vehicle decision.');
  const changes=raw.changes.filter((c:unknown):c is VehicleCard['changes'][number]=>{if(!c||typeof c!=='object')return false;const x=c as VehicleCard['changes'][number];try{return ['priceCad','status'].includes(x.field)&&Number.isFinite(Date.parse(x.observedAt))&&new URL(x.sourceUrl).protocol==='https:';}catch{return false;}});
  return {...vehicleCard(p),followStatus,firstObservedAt:observedChangeAt(raw.firstObservedAt,p.observedAt),materialUpdatedAt:observedChangeAt(raw.materialUpdatedAt,p.observedAt),followed:raw.followed,changes};
 });
 if(new Set(cards.map(c=>c.listingId)).size!==cards.length)throw Error('Duplicate entries in vehicle response.');
 return {cards,followingRevision:Number(s.followingRevision),sync:parseProjectSync(s.sync)};
}
export async function fetchVehicles(config:WorkerConfig,signal?:AbortSignal){const r=await fetch(endpoint(config),{headers:workerRequestHeaders(config,false),cache:'no-store',signal:signal??AbortSignal.timeout(12000)});if(!r.ok)throw Error(r.status===404?'Update the PC service to load vehicles.':'Vehicles unavailable. Check the PC and try again.');return parseVehicleSnapshot(await r.json());}
export async function followVehicle(config:WorkerConfig,listingId:string,followed:boolean,expectedRevision:number,requestId:string){
 const r=await fetch(endpoint(config)+'/following',{method:'POST',headers:workerRequestHeaders(config),body:JSON.stringify({listingId,followed,expectedRevision,requestId}),signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error(r.status===409?'Following status changed. Refresh before retrying.':'Following status not confirmed. Refresh before retrying.');
 // Never optimistically report a stored change: the caller independently reloads.
}
export async function compareVehicles(config:WorkerConfig,listingIds:string[]):Promise<Array<ReturnType<typeof vehicleCard>&{budgetHeadroomCad:number|null;askingPriceReductionCad:number|null}>>{
 const r=await fetch(endpoint(config)+'/comparison',{method:'POST',headers:workerRequestHeaders(config),body:JSON.stringify({listingIds}),signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('Comparison unavailable. Refresh vehicles.');
 const body=await r.json();if(!Array.isArray(body.items)||body.items.length<2||body.items.length>3)throw Error('Invalid comparison response.');
 if(body.items.length!==listingIds.length || new Set(body.items.map((v:{listingId?:unknown})=>v.listingId)).size!==listingIds.length || body.items.some((v:{listingId?:unknown})=>!listingIds.includes(String(v.listingId))))throw Error('Inconsistent comparison response.'); return body.items.map((raw:unknown)=>{
  const p=validateVehicle(raw),v=raw as Record<string,unknown>;
  for(const key of ['budgetHeadroomCad','askingPriceReductionCad'])if(v[key]!==null&&(typeof v[key]!=='number'||!Number.isFinite(v[key])))throw Error('Invalid comparison amount.');
  return {...vehicleCard(p),budgetHeadroomCad:v.budgetHeadroomCad as number|null,askingPriceReductionCad:v.askingPriceReductionCad as number|null};
 });
}


