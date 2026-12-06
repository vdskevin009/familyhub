import { observedChangeAt, parseProjectSync, type ProjectSync } from './project-sync';
import type {WorkerConfig} from './types';
import {workerRequestHeaders} from './worker-transport';
import {validateProperty,propertyCard,isPropertyFollowStatus,type PropertyFollowStatus} from '../../worker/src/property-model';
export type PropertyCard=ReturnType<typeof propertyCard>&{firstObservedAt?:string|null;materialUpdatedAt:string|null;followed:boolean;followStatus:PropertyFollowStatus;canClearDecision:boolean;changes:{field:string;before:unknown;after:unknown;observedAt:string;sourceUrl:string}[]};
export type PropertySnapshot={
 cards:PropertyCard[];followingRevision:number;sync:ProjectSync;
 coverPhotos?: Map<string, string>;
};
type CoverConnection = Pick<WorkerConfig, 'Endpoint' | 'ApiKey'>;
function endpoint(config:CoverConnection){if(!config.Endpoint||!config.ApiKey)throw Error('Pair your PC in Settings to load property listings.');return config.Endpoint.replace(/\/$/,'')+'/property-project';}
export function parsePropertySnapshot(value:unknown):PropertySnapshot {
 const s=value as {cards?:unknown;followingRevision?:unknown;followingHistory?:unknown;sync?:unknown;coverPhotoVersions?:unknown};
 if(!s||!Array.isArray(s.cards)||!Number.isSafeInteger(s.followingRevision)||Number(s.followingRevision)<0)throw Error('Invalid property response.');
 // Older workers expose explicit decisions in the journal, but default every untouched card to false.
 const legacy = new Map<string, boolean>();
 if (Array.isArray(s.followingHistory)) {
   for (const decision of s.followingHistory) {
     if (decision && typeof decision.listingId === 'string' && typeof decision.followed === 'boolean') {
       legacy.set(decision.listingId, decision.followed);
     }
   }
 }
 const cards=s.cards.map(raw=>{
  const p=validateProperty(raw);if(typeof raw.followed!=='boolean'||!Array.isArray(raw.changes))throw Error('Invalid tracking response.');
  const canClearDecision = raw.followStatus !== undefined;
  const followStatus: PropertyFollowStatus = canClearDecision ? raw.followStatus : raw.followed ? 'following' : legacy.get(p.listingId) === false ? 'not-following' : 'none';
  if (!isPropertyFollowStatus(followStatus) || raw.followed !== (followStatus === 'following')) throw Error('Invalid property decision.');
  const changes=raw.changes.filter((c:unknown):c is PropertyCard['changes'][number]=>{if(!c||typeof c!=='object')return false;const x=c as PropertyCard['changes'][number];try{return ['priceCad','status'].includes(x.field)&&Number.isFinite(Date.parse(x.observedAt))&&new URL(x.sourceUrl).protocol==='https:';}catch{return false;}});
  return {...propertyCard(p),firstObservedAt:observedChangeAt(raw.firstObservedAt,p.observedAt),materialUpdatedAt:observedChangeAt(raw.materialUpdatedAt,p.observedAt),followed:raw.followed,followStatus,canClearDecision,changes};
 });
 if(new Set(cards.map(c=>c.listingId)).size!==cards.length)throw Error('Duplicate entries in property response.');
 const versions = s.coverPhotoVersions;
 const coverPhotos = versions && typeof versions === 'object' && !Array.isArray(versions)
   ? new Map(Object.entries(versions).filter((entry): entry is [string, string] =>
     typeof entry[1] === 'string' && /^[a-f0-9]+-[a-f0-9]+$/.test(entry[1])))
   : undefined;
 return {cards,followingRevision:Number(s.followingRevision),sync:parseProjectSync(s.sync),coverPhotos};
}
export async function fetchProperties(config:WorkerConfig,signal?:AbortSignal){const r=await fetch(endpoint(config),{headers:workerRequestHeaders(config,false),cache:'no-store',signal:signal??AbortSignal.timeout(12000)});if(!r.ok)throw Error(r.status===404?'Update the PC service to load properties.':'Properties unavailable. Check the PC and try again.');return parsePropertySnapshot(await r.json());}
export async function fetchPropertyCover(config: CoverConnection, listingId: string, signal: AbortSignal) {
 const url = new URL(endpoint(config) + '/cover-photos');
 url.searchParams.set('listingId', listingId);
 const response = await fetch(url, {
   headers: workerRequestHeaders(config, false), cache: 'no-store', redirect: 'error',
   signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
 });
 if (!response.ok || response.headers.get('content-type') !== 'image/jpeg') throw Error('Cover photo unavailable.');
 return response.blob();
}

export async function savePropertyCover(config: CoverConnection, listingId: string, expectedVersion: string | null, photo: string | null) {
 const response = await fetch(endpoint(config) + '/cover-photos', {
   method: 'POST', headers: workerRequestHeaders(config), redirect: 'error',
   body: JSON.stringify({ listingId, expectedVersion, photo }), signal: AbortSignal.timeout(15_000),
 }).catch(() => { throw Error('Cover photo change could not be confirmed. Refresh before trying again.'); });
 if (!response.ok) {
   if (response.status === 409) throw Error('Cover photo changed. Refresh before trying again.');
   throw Error('Cover photo change could not be confirmed. Refresh before trying again.');
 }
 const { version } = await response.json();
 if (photo === null ? version !== null : typeof version !== 'string' || !/^[a-f0-9]+-[a-f0-9]+$/.test(version)) {
   throw Error('Cover photo change could not be confirmed. Refresh before trying again.');
 }
 return version as string | null;
}

export async function followProperty(config:WorkerConfig,card:PropertyCard,followStatus:PropertyFollowStatus,expectedRevision:number,requestId:string){
 if (!card.canClearDecision && followStatus === 'none') throw Error('Update the PC service to clear a property decision.');
 const decision = card.canClearDecision ? {followStatus} : {followed: followStatus === 'following'};
 const r=await fetch(endpoint(config)+'/following',{method:'POST',headers:workerRequestHeaders(config),body:JSON.stringify({listingId:card.listingId,...decision,expectedRevision,requestId}),signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error(r.status===409?'Following status changed. Refresh before retrying.':'Following status not confirmed. Refresh before retrying.');
 // Never optimistically report a stored change: the caller independently reloads.
}
export async function compareProperties(config:WorkerConfig,listingIds:string[]):Promise<Array<ReturnType<typeof propertyCard>&{budgetHeadroomCad:number|null;askingPriceReductionCad:number|null}>>{
 const r=await fetch(endpoint(config)+'/comparison',{method:'POST',headers:workerRequestHeaders(config),body:JSON.stringify({listingIds}),signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('Comparison unavailable. Refresh properties.');
 const body=await r.json();if(!Array.isArray(body.items)||body.items.length<2||body.items.length>3)throw Error('Invalid comparison response.');
 const requested = new Set(listingIds);
 const returned = body.items.map((item: {listingId?: unknown} | null) => item?.listingId);
 if (requested.size !== listingIds.length || returned.length !== requested.size ||
     new Set(returned).size !== requested.size || returned.some((id: unknown) => typeof id !== 'string' || !requested.has(id))) {
   throw Error('The comparison did not return the selected properties. Refresh and try again.');
 }
 return body.items.map((raw:unknown)=>{
  const p=validateProperty(raw),v=raw as Record<string,unknown>;
  for(const key of ['budgetHeadroomCad','askingPriceReductionCad'])if(v[key]!==null&&(typeof v[key]!=='number'||!Number.isFinite(v[key])))throw Error('Invalid comparison amount.');
  return {...propertyCard(p),budgetHeadroomCad:v.budgetHeadroomCad as number|null,askingPriceReductionCad:v.askingPriceReductionCad as number|null};
 });
}
