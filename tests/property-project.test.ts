import { ProjectRanking } from "../apps/worker/src/project-ranking.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkMaterialDates, checkMaterialEvidence } from './project-listing-dates.mjs';
import { listingDates } from '../apps/worker/src/listing-dates.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PropertyStore, PropertyConflict, validateProperty, propertyCard } from '../apps/worker/src/property-project.ts';
const at='2026-11-16T10:00:00Z';
const fact=(value:any)=>({value,sourceUrl:value===null?null:'https://example.com/listing',checkedAt:value===null?null:at,note:'Synthetic source'});
const fixture=()=>({id:'observation-1',listingId:'synthetic-listing',observedAt:at,address:'Synthetic address',url:'https://example.com/listing',status:'active',statusEvidence:fact('active'),priceCad:fact(1600000),bedrooms:fact(3),lowerLonsdale:fact(true),separateEntrances:fact(true),airbnb:{status:'unknown',evidence:[]}});
test('material timestamps withhold uncertain changes and validate listing publication evidence',()=>checkMaterialEvidence({fixture:fixture(),validate:validateProperty,dates:listingDates}));
test('all four criteria evidenced; opportunity never fabricated',()=>{const c=propertyCard(fixture(),new Date(at));assert.equal(c.matchPercent,100);assert.equal(c.available,true);assert.equal(c.opportunity.score,null);});
test('unknown entrance is not a match or failure',()=>{const p=fixture();p.separateEntrances=fact(null);const c=propertyCard(p,new Date(at));assert.equal(c.matchPercent,null);assert.equal(c.evidenceCoveragePercent,75);assert.equal(c.eligibility,'needs-verification');});
test('hard mismatch remains visible; stale listing is not available',()=>{const p=fixture();p.priceCad=fact(1700001);const c=propertyCard(p,new Date('2026-11-20T10:00:00Z'));assert.equal(c.matchPercent,75);assert.equal(c.eligibility,'does-not-match');assert.equal(c.available,false);});
test('unproven facts, credential links and blanket Airbnb permission rejected',()=>{const p=fixture();p.bedrooms.sourceUrl=null;assert.throws(()=>validateProperty(p));assert.throws(()=>validateProperty({...fixture(),url:'https://user:secret@example.com/'}));assert.throws(()=>validateProperty({...fixture(),airbnb:{status:'permitted',evidence:[]}}));});
test('extra fields stripped and source dates cannot be later than observation',()=>{assert.equal('secret' in validateProperty({...fixture(),secret:'never persist'}),false);const p=fixture();p.priceCad.checkedAt='2026-11-17T00:00:00Z';assert.throws(()=>validateProperty(p));});
test('immutable idempotent history, conflicts, latest per listing and restart',async()=>{const dir=await mkdtemp(join(tmpdir(),'fh-property-test-'));const s=new PropertyStore(dir);assert.deepEqual(await s.read(),{observations:[],cards:[],followingHistory:[],followingRevision:0});assert.deepEqual(await s.ingest(fixture()),{duplicate:false});assert.deepEqual(await s.ingest(fixture()),{duplicate:true});const p=fixture();p.priceCad=fact(1500000);await assert.rejects(s.ingest(p),PropertyConflict);p.id='observation-2';p.observedAt='2026-11-17T10:00:00Z';await s.ingest(p);const r=await new PropertyStore(dir).read(new Date(p.observedAt));assert.equal(r.observations.length,2);assert.equal(r.cards.length,1);assert.equal(r.cards[0].priceCad.value,1500000);});
test('corrupt history fails closed',async()=>{const dir=await mkdtemp(join(tmpdir(),'fh-property-bad-'));await writeFile(join(dir,'observation-'+'a'.repeat(64)+'.json'),'bad');await assert.rejects(new PropertyStore(dir).read());});

test('photo absent is explicit, supplied photo requires safe attributed source',()=>{assert.equal(validateProperty(fixture()).primaryPhoto,null);assert.throws(()=>validateProperty({...fixture(),primaryPhoto:{url:'javascript:bad',sourceUrl:'https://example.com',attribution:'Source',checkedAt:at}}));});

test('isolated worker HTTP respects pairing, origin, payload limits and idempotence', async()=>{
 const {spawn}=await import('node:child_process');const {createServer}=await import('node:net');const {once}=await import('node:events');
 const dir=await mkdtemp(join(tmpdir(),'fh-property-http-'));await writeFile(join(dir,'pairing-key.txt'),'synthetic-property-key');
 const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=(reserve.address() as any).port;await new Promise<void>(r=>reserve.close(()=>r()));
 const child=spawn(process.execPath,['--import','tsx','apps/worker/src/index.ts'],{windowsHide:true,env:{...process.env,FAMILYHUB_WORKER_DATA:dir,FAMILYHUB_WORKER_HOST:'127.0.0.1',FAMILYHUB_WORKER_PORT:String(port)},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const endpoint=`http://127.0.0.1:${port}/property-project`;const headers={'x-familyhub-key':'synthetic-property-key',origin:'https://vdskevin009.github.io','content-type':'application/json'};
 const post=(p:any)=>fetch(endpoint+'/observations',{method:'POST',headers,body:JSON.stringify(p)});
 try {
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(endpoint,{headers})).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,'isolated worker startup: '+logs);
  assert.equal((await fetch(endpoint)).status,401);assert.equal((await fetch(endpoint,{headers:{...headers,origin:'https://evil.example'}})).status,403);
  assert.equal((await fetch(endpoint,{headers})).headers.get('cache-control'),'no-store');
  assert.equal((await post(fixture())).status,200);assert.deepEqual(await (await post(fixture())).json(),{duplicate:true});
  assert.equal((await post({...fixture(),address:'Conflicting address'})).status,409);
  assert.equal((await post({...fixture(),extra:'x'.repeat(33000)})).status,400);
  const state=await (await fetch(endpoint,{headers})).json();assert.equal(state.cards.length,1);assert.equal(state.observations.length,1);
  assert.deepEqual(state.coverPhotoVersions,{});
  const covers=endpoint+'/cover-photos', cover=covers+'?listingId=synthetic-listing';
  assert.equal((await fetch(cover)).status,401);
  assert.equal((await fetch(cover,{headers:{...headers,origin:'https://evil.example'}})).status,403);
  const saveCover=(body:unknown)=>fetch(covers,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await saveCover({listingId:'synthetic-listing',expectedVersion:null,photo:'YWJj'})).status,400);
  assert.equal((await saveCover({listingId:'unknown-listing',expectedVersion:null,photo:null})).status,400);
  assert.equal((await saveCover({listingId:'synthetic-listing',expectedVersion:'stale',photo:null})).status,409);
  assert.equal((await fetch(cover,{headers})).status,404);
  const {promisify}=await import('node:util');const {execFile}=await import('node:child_process');const cli=promisify(execFile);
  const input=join(dir,'input.json');await writeFile(input,JSON.stringify([fixture()]));
  const preview=await cli(process.execPath,['scripts/property-ingest.mjs','--file',input],{windowsHide:true});assert.equal(JSON.parse(preview.stdout).writes,0);
  const applied=await cli(process.execPath,['scripts/property-ingest.mjs','--file',input,'--apply','--endpoint',`http://127.0.0.1:${port}`,'--key-file',join(dir,'pairing-key.txt')],{windowsHide:true});assert.equal(JSON.parse(applied.stdout).duplicates,1);assert.equal(JSON.parse(applied.stdout).verified,true);
  const following={requestId:'http-follow',listingId:'synthetic-listing',followed:true,expectedRevision:0};
  await checkMaterialDates({kind:'property',fixture:fixture(),endpoint,headers,input,keyFile:join(dir,'pairing-key.txt')});
  assert.equal((await fetch(endpoint+'/following',{method:'POST',body:JSON.stringify(following)})).status,401);
  const rankPath=endpoint+'/personal-ranking';
  const legacy=await fetch(rankPath,{method:'POST',headers,body:JSON.stringify({expectedRevision:0,ids:['synthetic-listing']})});
  assert.equal(legacy.status,200);
  const beforeDecision=await (await fetch(rankPath+'/sections',{headers})).json();
  assert.deepEqual(beforeDecision.sections.none.ids,['synthetic-listing']);
  assert.equal((await fetch(endpoint+'/following',{method:'POST',headers,body:JSON.stringify(following)})).status,200);
  const afterDecision=await (await fetch(rankPath+'/sections',{headers})).json();
  assert.deepEqual(afterDecision.sections.following.ids,[]);
  assert.ok(afterDecision.sections.following.members.includes('synthetic-listing'));
  assert.deepEqual((await (await fetch(rankPath,{headers})).json()).ids,[]);
  const stale=await fetch(rankPath+'/sections',{method:'POST',headers,body:JSON.stringify({section:'none',ids:['synthetic-listing'],token:beforeDecision.sections.none.token})});
  assert.equal(stale.status,409);
  assert.equal((await (await fetch(endpoint,{headers})).json()).cards[0].followed,true);
  assert.equal((await fetch(endpoint+'/following',{method:'POST',headers,body:JSON.stringify({...following,requestId:'stale',followed:false})})).status,409);
 }finally {if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}}
});

test('following survives sold/unknown transitions and restarts; vanished listing not erased',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'fh-property-follow-'));const s=new PropertyStore(dir);await s.ingest(fixture());
 assert.deepEqual(await s.setFollowing({requestId:'follow-1',listingId:'synthetic-listing',followed:true,expectedRevision:0}),{duplicate:false,revision:1});
 const sold={...fixture(),id:'sold-1',observedAt:'2026-11-17T10:00:00Z',status:'sold',statusEvidence:fact('sold')};await s.ingest(sold);
 let state=await new PropertyStore(dir).read(new Date(sold.observedAt));assert.equal(state.cards[0].followed,true);assert.equal(state.cards[0].status,'sold');assert.equal(state.cards[0].available,false);assert.equal(state.cards[0].changes[0].after,'sold');
 const unknown={...fixture(),id:'unknown-1',observedAt:'2026-11-18T10:00:00Z',status:'unknown',statusEvidence:fact(null)};await s.ingest(unknown);
 state=await s.read();assert.equal(state.cards[0].status,'unknown');assert.equal(state.cards[0].followed,true);assert.equal(state.observations.length,3);
 await s.setFollowing({requestId:'follow-2',listingId:'synthetic-listing',followed:false,expectedRevision:1});state=await s.read();assert.equal(state.cards[0].followed,false);assert.equal(state.followingHistory.length,2);
});
test('following optimistic concurrency and request replay prevent lost manual choices',async()=>{
 const s=new PropertyStore(await mkdtemp(join(tmpdir(),'fh-property-concurrent-')));await s.ingest(fixture());const decision={requestId:'request-1',listingId:'synthetic-listing',followed:true,expectedRevision:0};
 await s.setFollowing(decision);assert.equal((await s.setFollowing(decision)).duplicate,true);
 await assert.rejects(s.setFollowing({...decision,followed:false}),PropertyConflict);
 await assert.rejects(s.setFollowing({...decision,requestId:'request-2',followed:false}),PropertyConflict);
 await assert.rejects(s.setFollowing({...decision,requestId:'request-3',listingId:'not-found',expectedRevision:1}));
 assert.equal((await s.read()).cards[0].followed,true);
});
test('sold cannot be inferred from missing status evidence',()=>{assert.throws(()=>validateProperty({...fixture(),status:'sold',statusEvidence:fact(null)}));});
test('late older observations do not reset current listing or follow state',async()=>{const s=new PropertyStore(await mkdtemp(join(tmpdir(),'fh-property-old-')));await s.ingest({...fixture(),id:'new',observedAt:'2026-11-18T10:00:00Z',status:'unavailable',statusEvidence:fact('unavailable')});await s.ingest(fixture());const state=await s.read();assert.equal(state.cards[0].status,'unavailable');assert.equal(state.cards[0].followed,false);});

test('comparison separates budget room, listing price reduction, fees and realized savings',async()=>{
 const s=new PropertyStore(await mkdtemp(join(tmpdir(),'fh-property-compare-')));await s.ingest(fixture());
 await s.ingest({...fixture(),id:'price-drop',observedAt:'2026-11-17T10:00:00Z',priceCad:fact(1500000),monthlyStrataFeeCad:fact(500)});
 await s.ingest({...fixture(),id:'second',listingId:'other',priceCad:fact(null)});
 const c=await s.compare({listingIds:['synthetic-listing','other']},new Date('2026-11-17T10:00:00Z'));
 assert.equal(c.items[0].budgetHeadroomCad,200000);assert.equal(c.items[0].askingPriceReductionCad,100000);assert.equal(c.items[0].monthlyStrataFeeCad.value,500);assert.equal(c.items[0].realizedSavingsCad,null);
 assert.equal(c.items[1].budgetHeadroomCad,null);assert.equal(c.items[1].monthlyStrataFeeCad.value,null);
 await assert.rejects(s.compare({listingIds:['synthetic-listing','synthetic-listing']}));await assert.rejects(s.compare({listingIds:['synthetic-listing','missing']}));
});

test('property decisions retain historical choices and clear without losing history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fh-property-decisions-'));
  const store = new PropertyStore(dir);
  const listingId = fixture().listingId;
  await store.ingest(fixture());
  const readCard = async () => (await new PropertyStore(dir).read()).cards[0];
  assert.equal((await readCard()).followStatus, 'none');
  for (const [i, followed] of [true, false].entries()) {
    const historical = {requestId:'old-'+i, listingId, followed, revision:i+1, recordedAt:at};
    await writeFile(join(dir,'following-'+String(i).repeat(64)+'.json'), JSON.stringify(historical));
    assert.equal((await readCard()).followStatus, followed ? 'following' : 'not-following');
  }
  let revision = 2;
  for (const followStatus of ['none', 'not-following', 'following', 'none']) {
    const input = {listingId, followStatus, expectedRevision:revision, requestId:'new-'+revision};
    await store.setFollowing(input);
    assert.equal((await store.setFollowing(input)).duplicate, true);
    const card = await readCard();
    assert.equal(card.followStatus, followStatus);
    assert.equal(card.followed, followStatus === 'following');
    await assert.rejects(store.setFollowing({...input, followStatus:followStatus === 'none' ? 'not-following' : 'none'}), PropertyConflict);
    revision++;
  }
  const invalid = {listingId, expectedRevision:revision, requestId:'invalid'};
  await assert.rejects(store.setFollowing({...invalid, followStatus:'all'}));
  await assert.rejects(store.setFollowing({...invalid, followStatus:'none', followed:true}));
  const state = await store.read();
  assert.equal(state.followingHistory.length, revision);
  assert.equal(state.observations.length, 1);
});

test("manual order is explicit, revision-guarded and independent of listing evidence", async()=>{
  const dir=await mkdtemp(join(tmpdir(),"fh-ranking-"));
  const ranking=new ProjectRanking(dir), known=new Set(["a","b"]);
  assert.deepEqual(await ranking.read(),{revision:0,ids:[]});
  await ranking.save({expectedRevision:0,ids:["b","a"]},known);
  assert.deepEqual(await new ProjectRanking(dir).read(),{revision:1,ids:["b","a"]});
  await assert.rejects(ranking.save({expectedRevision:0,ids:["a"]},known));
  await assert.rejects(ranking.save({expectedRevision:1,ids:["c"]},known));
  await assert.rejects(ranking.save({expectedRevision:1,ids:["a","a"]},known));
  assert.deepEqual(await ranking.read(),{revision:1,ids:["b","a"]});
});
test("a separate entrance is not evidence of an entrance count",()=>{
  assert.equal(propertyCard(fixture()).entranceCount,undefined);
  assert.equal(propertyCard({...fixture(),entranceCount:fact(2)}).entranceCount?.value,2);
  assert.throws(()=>validateProperty({...fixture(),entranceCount:fact(1.5)}));
});

test("section edits migrate legacy slots and stay independent across decisions and catalogues",async t=>{
 const directory=await mkdtemp(join(tmpdir(),"fh-sections-"));
 const properties=new ProjectRanking(join(directory,"property")),vehicles=new ProjectRanking(join(directory,"vehicle"));
 const ids=["a","b","c","d","e","f"];
 const groups=["following","none","not-following"] as const;
 const catalogue={cards:ids.map((listingId,i)=>({listingId,followStatus:groups[i%3] as typeof groups[number]})),
   followingHistory:[] as {listingId:string;revision:number;followed:boolean;followStatus:typeof groups[number]}[]};
 async function save(group:typeof groups[number],order:string[],token:string) {
   return properties.saveSection({section:group,ids:order,token},async()=>catalogue);
 }
 await properties.save({expectedRevision:0,ids},new Set(ids));
 const old=await properties.view(catalogue);
 assert.deepEqual(old.sections.following.ids,["a","d"]);
 assert.deepEqual(old.sections.none.ids,["b","e"]);
 assert.deepEqual(old.sections["not-following"].ids,["c","f"]);
 const changed=await save("following",["d","a"],old.sections.following.token);
 assert.deepEqual(changed.ids,["d","b","c","a","e","f"]);
 await assert.rejects(save("following",["a","d"],old.sections.following.token),/changed/);
 await assert.rejects(save("none",["b","c"],old.sections.none.token),/changed/);
 const after=await save("none",["e","b"],old.sections.none.token);
 assert.deepEqual(after.sections.following.ids,["d","a"]);
 assert.deepEqual(after.sections["not-following"],old.sections["not-following"]);
 const reopened=await new ProjectRanking(join(directory,"property")).view(catalogue);
 assert.deepEqual(reopened,after);
 assert.deepEqual((await vehicles.view(catalogue)).ids,[]);
 await assert.rejects(properties.save({expectedRevision:after.revision,ids:["a"]},new Set(ids)),/changed/);
 catalogue.cards[0].followStatus="not-following";
 catalogue.followingHistory.push({listingId:"a",revision:1,followed:false,followStatus:"not-following"});
 const moved=await properties.view(catalogue);
 assert.deepEqual(moved.sections["not-following"].ids,["c","f"]);
 assert.ok(moved.sections["not-following"].members.includes("a"));
 assert.deepEqual(moved.sections.following.ids,["d"]);
 await assert.rejects(save("not-following",["a","c","f"],after.sections["not-following"].token),/changed/);
 catalogue.cards[0].followStatus="following";
 catalogue.followingHistory.push({listingId:"a",revision:2,followed:true,followStatus:"following"});
 assert.deepEqual((await properties.view(catalogue)).sections.following.ids,["d"]);
 assert.deepEqual((await properties.view(catalogue)).sections.none.ids,["e","b"]);
});

test("a section token expires when its order changes and returns, and cannot be used in the other catalogue",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"fh-section-version-"));
 const catalogue=async()=>({cards:["a","b"].map(listingId=>({listingId,followStatus:"none" as const})),followingHistory:[]});
 const properties=new ProjectRanking(join(directory,"property")),vehicles=new ProjectRanking(join(directory,"vehicle"));
 const first=(await properties.view(await catalogue())).sections.none;
 await assert.rejects(vehicles.saveSection({section:"none",token:first.token,ids:["a"]},catalogue),/changed/);
 const next=await properties.saveSection({section:"none",token:first.token,ids:["a","b"]},catalogue);
 const restored=await properties.saveSection({section:"none",token:next.sections.none.token,ids:[]},catalogue);
 assert.deepEqual(restored.sections.none.ids,first.ids);
 await assert.rejects(properties.saveSection({section:"none",token:first.token,ids:["b","a"]},catalogue),/changed/);
});
