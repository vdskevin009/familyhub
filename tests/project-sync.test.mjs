import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { parseProjectRun, ProjectSyncRuns } from '../apps/worker/dist/project-sync.js';

const cli = promisify(execFile), key = 'synthetic-project-test';
const at = '2026-01-01T00:00:00.000Z';
const day = n => new Date(Date.parse(at) + n*86_400_000).toISOString();
function fixture(project) {
  const url = 'https://example.test/listing/1';
  const fact = value => ({value,sourceUrl:url,checkedAt:at,note:'Synthetic source'});
  const base = { id:'obs-1', listingId:'listing-1', url, observedAt:at, status:'active', statusEvidence:fact('active'), priceCad:fact(25_000) };
  return project==='property'
    ? {...base,address:'Synthetic address',bedrooms:fact(3),lowerLonsdale:fact(true),separateEntrances:fact(true),airbnb:{status:'unknown',evidence:[]}}
    : {...base,title:'Synthetic vehicle',priceBasis:'before-tax',year:fact(2021),mileageKm:fact(15000),make:fact('Honda'),model:fact('CR-V'),trim:fact('EX'),location:fact('Vancouver'),familySuv:fact(true),used:fact(true),greaterVancouver:fact(true),awd:fact(false),accidentHistory:{value:null,sourceUrl:null,checkedAt:null,note:'Unknown'}};
}
function manifest(project,id,when,status='success',observations=[]) {
  return { schema:1,project,runId:id,attemptedAt:day(when),finishedAt:day(when),status,
    reason:status==='success'?null:status==='skipped'?'not-run':status==='partial'?'incomplete-coverage':'source-unavailable',
    expectedSources:['source-a','source-b'],sourceResults:status==='success'?['source-a','source-b'].map(source=>({
      source,outcome:'complete',checkedAt:day(when),eligibleListingIds:[...new Set(observations.map(row=>row.listingId))]
    })):[],observations };
}
test('source receipts reject incomplete or unbound success, invalid boundaries and future runs',()=>{
  const r=manifest('property','run',1);
  for(const invalid of [{project:'vehicle'},{schema:2},{sourceResults:[]},{expectedSources:[]},{sourceResults:[r.sourceResults[0]]},
    {sourceResults:[r.sourceResults[0],{...r.sourceResults[1],eligibleListingIds:undefined}]},{sourceResults:[r.sourceResults[0],r.sourceResults[0]]},
    {sourceResults:[r.sourceResults[0],{...r.sourceResults[1],outcome:'partial'}]},{finishedAt:at},{attemptedAt:'2026-01-02'},{attemptedAt:'2026-02-31T00:00:00Z'},
    {sourceResults:[r.sourceResults[0],{...r.sourceResults[1],checkedAt:at}]},{finishedAt:'2099-12-01T01:00:00Z'}]){
    assert.throws(()=>parseProjectRun({...r,...invalid},'property'));
  }
});
test('ordinary paired helper retains verified outcomes and counts distinct new listing identities', {timeout:180000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-listing-sync-')), keyFile=join(dir,'pairing-key.txt');
  await writeFile(keyFile,key);
  const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
  const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const endpoint='http://127.0.0.1:'+port;
  const worker=spawn(process.execPath,['--import','tsx','apps/worker/src/index.ts'],{windowsHide:true,env:{...process.env,FAMILYHUB_WORKER_DATA:dir,FAMILYHUB_WORKER_HOST:'127.0.0.1',FAMILYHUB_WORKER_PORT:String(port)},stdio:'ignore'});
  const done=once(worker,'exit');t.after(async()=>{
    worker.kill();
    await done;
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const headers={'x-familyhub-key':key,'content-type':'application/json'};
  for(let i=0;;i++) {try {const r=await fetch(endpoint+'/health',{headers});if(r.ok)break;} catch {} if(i===150)throw Error('Isolated worker not ready');await new Promise(r=>setTimeout(r,100));}
  let seq=0;
  for(const project of ['vehicle','property']){
    const url=endpoint+'/'+project+'-project';
    const get=async()=>{const r=await fetch(url,{headers});assert.equal(r.status,200);return r.json();};
    const apply=async(input,preview=false,extra=[])=>{
      const file=join(dir,'batch-'+(++seq)+'.json');await writeFile(file,JSON.stringify(input));
      const args=['scripts/'+project+'-ingest.mjs','--file',file];
      if(!preview)args.push('--apply','--endpoint',endpoint,'--key-file',keyFile);
      return JSON.parse((await cli(process.execPath,[...args,...extra],{windowsHide:true})).stdout);
    };
    const row=fixture(project);
    const start=manifest(project,'first',1,'success',[row,{...row,id:'obs-2'}]);
    assert.equal((await apply(start,true)).writes,0);
    const invalidAuth=await fetch(url+'/sync-runs',{method:'POST',body:JSON.stringify(start)});assert.equal(invalidAuth.status,401);
    const wrongOrigin=await fetch(url+'/sync-runs',{headers:{...headers,origin:'https://wrong.invalid'},method:'POST',body:JSON.stringify(start)});assert.equal(wrongOrigin.status,403);
    await apply([]);assert.deepEqual((await get()).sync,{latestAttempt:null,lastSuccess:null});
    assert.equal((await apply(start)).attempt.newListings,1);
    assert.equal((await apply(start)).duplicate,true);
    const changed={...start,observations:[]};await assert.rejects(apply(changed));
    const noNew=manifest(project,'source:complete-zero',2,'success',[{...row,id:'new-observation-id',observedAt:day(2)}]);
    assert.equal((await apply(noNew)).attempt.newListings,0);
    const failed=manifest(project,'failed-source',4,'failed');assert.equal((await apply(failed)).attempt.newListings,null);
    await apply(manifest(project,'partial',3,'partial'));
    const result=await get();
    assert.equal(result.sync.latestAttempt.status,'failed');
    assert.equal(result.sync.latestAttempt.finishedAt,day(4));
    assert.deepEqual(result.sync.lastSuccess,{attemptedAt:day(2),finishedAt:day(2),newListings:0});
    const skipped=await apply(manifest(project,'skipped',5,'skipped'));assert.equal(skipped.attempt.reason,'not-run');
    const bad=manifest(project,'bad-observation',6,'success',[{...row,id:'obs-1',listingId:'different'}]);
    await assert.rejects(apply(bad));assert.equal((await get()).sync.latestAttempt.reason,'ingest-failed');
    assert.equal((await get()).observations.length,3);
    const concurrently=await Promise.all(['a','b'].map(id=>apply(manifest(project,'overlap-'+id,7,'success',[{...row,id:'overlap-'+id,listingId:'listing-2',observedAt:day(7)}]))));
    assert.deepEqual(concurrently.map(x=>x.attempt.newListings).sort(),[0,1]);
    const missing = manifest(project,'missing-staged-identity',8,'success',[{...row,listingId:'one-eligible-but-not-staged'}]);
    missing.observations = [];
    await assert.rejects(apply(missing,true));
    const prior = (await get()).sync.lastSuccess;
    await assert.rejects(apply(missing));
    assert.equal((await get()).sync.latestAttempt.status,'failed');
    assert.equal((await get()).sync.latestAttempt.newListings,null);
    assert.deepEqual((await get()).sync.lastSuccess,prior);
    assert.equal((await get()).cards.length,2);
    const audit=[ '--audit-dir',dir,'--helper-revision','a'.repeat(40) ];
    const extra=(id,coverage)=>[...audit,'--run-id',id,...(coverage?['--search-coverage',coverage]:[])];
    const visibleSync=(await get()).sync;
    assert.equal((await apply([],true,extra('preview','complete'))).writes,0);
    const receipt=(await apply([row,{...row,id:'audit-observation',observedAt:day(9)},{...row,id:'audit-new',listingId:'new-listing',observedAt:day(9)}],false,extra('first','complete'))).receipt;
    assert.equal(receipt.status,'success');
    assert.equal(receipt.readback,'verified');
    assert.equal(receipt.addedListings,1);
    assert.equal(receipt.updatedListings,1);
    assert.equal(receipt.duplicateObservations,1);
    assert.equal(receipt.helperRevision,'a'.repeat(40));
    assert.equal((await apply([],false,extra('no-changes','complete'))).receipt.status,'no-changes');
    assert.equal((await apply([],false,extra('unverified'))).receipt.status,'partial');
    await assert.rejects(apply([],false,extra('first','complete')), /no write/);
    await assert.rejects(apply([{...row,listingId:'conflict'}],false,extra('conflict','complete')), /no batch write/);
    const prefix=project+'-'+createHash('sha256').update('first').digest('hex');
    assert.deepEqual(JSON.parse(await readFile(join(dir,prefix+'.finished.json'),'utf8')),receipt);
    const badPrefix=project+'-'+createHash('sha256').update('conflict').digest('hex');
    assert.equal(JSON.parse(await readFile(join(dir,badPrefix+'.finished.json'),'utf8')).status,'failed');
    assert.equal((await readdir(dir)).filter(n=>n.startsWith(project+'-')&&n.endsWith('.finished.json')).length,4);
    assert.deepEqual((await get()).sync,visibleSync);
    assert.equal((await get()).cards.length,3);
  }
});
test('unconfirmed receipt and partially applied batch remain uncounted across restart and retries',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-run-status-'));const rows=[];
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const store={read:async()=>({observations:rows}),ingest:async row=>{if(rows.length)throw Error('synthetic failure');rows.push(row);return {duplicate:false};}};
  const r=manifest('vehicle','resume',1,'success',[{id:'a',listingId:'one',observedAt:at},{id:'b',listingId:'two',observedAt:at}]);
  const sink=()=>new ProjectSyncRuns('vehicle',dir,store,x=>x);
  const applied=await sink().apply(r);
  assert.equal(applied.attempt.status,'partial');assert.equal(applied.attempt.newListings,null);
  assert.equal((await sink().apply(r)).duplicate,true);assert.equal(rows.length,1);
  const name=join(dir,'run-'+createHash('sha256').update('resume').digest('hex')+'.json');
  const record=JSON.parse(await readFile(name,'utf8'));record.attempt={...record.attempt,finishedAt:null,status:'unknown',newListings:null,reason:null};
  await writeFile(name,JSON.stringify(record));
  assert.equal((await sink().apply(r)).attempt.status,'unknown');assert.equal((await sink().status()).lastSuccess,null);
  await writeFile(name,'{"broken":true}');assert.deepEqual(await sink().status(),{latestAttempt:null,lastSuccess:null});
  await assert.rejects(sink().apply(r));assert.equal(rows.length,1);
});
