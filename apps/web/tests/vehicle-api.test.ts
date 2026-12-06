import test from 'node:test';
import assert from 'node:assert/strict';
import {parseVehicleSnapshot} from '../src/vehicle-api';
import {parsePropertySnapshot} from '../src/property-api';
const at='2026-11-16T03:00:00Z';
const fact=(value:unknown)=>({value,sourceUrl:value===null?null:'https://example.com/car',checkedAt:value===null?null:at,note:'Test'});
const card={id:'observation',listingId:'listing',observedAt:at,title:'Synthetic SUV',url:'https://example.com/car',status:'active',statusEvidence:fact('active'),priceBasis:'before-tax',priceCad:fact(27000),year:fact(2021),mileageKm:fact(50000),make:fact('Test'),model:fact('SUV'),trim:fact(null),location:fact('Vancouver'),familySuv:fact(true),used:fact(true),greaterVancouver:fact(true),awd:fact(null),accidentHistory:fact(null),followed:false,changes:[]};
test('client recomputes criteria, keeps unknown accident and AWD facts',()=>{
 const result=parseVehicleSnapshot({cards:[{...card,matchPercent:100}],followingRevision:0});
 assert.equal(result.cards[0].awd.value,null);
 assert.equal(result.cards[0].accidentHistory.value,null);
 assert.equal(result.cards[0].opportunity.score,null);
});
test('client refuses duplicate listings and invalid revisions',()=>{
 assert.throws(()=>parseVehicleSnapshot({cards:[card,card],followingRevision:0}));
 assert.throws(()=>parseVehicleSnapshot({cards:[card],followingRevision:-1}));
});
test('client never converts missing price to zero',()=>{
 const result=parseVehicleSnapshot({cards:[{...card,priceCad:fact(null)}],followingRevision:0});
 assert.equal(result.cards[0].priceCad.value,null);
 assert.equal(result.cards[0].matchPercent,null);
});

test('verified listing updates retain a source offset and cannot exceed the latest observation', () => {
  const parsed = (at: string) => parseVehicleSnapshot({cards:[{...card,materialUpdatedAt:at}],followingRevision:0}).cards[0];
  assert.equal(parsed('2026-11-15T18:00:00-08:00').materialUpdatedAt,'2026-11-15T18:00:00-08:00');
  assert.equal(parsed('2026-11-16T03:01:00Z').materialUpdatedAt,null);
});

test('both project clients keep verified success separate from a missing, invalid or unfinished attempt', () => {
  const lastSuccess = {attemptedAt:at, finishedAt:at, newListings:0};
  for (const parse of [parsePropertySnapshot, parseVehicleSnapshot]) {
    const snapshot = (sync?: unknown) => parse({cards:[],followingRevision:0,sync}).sync;
    assert.deepEqual(snapshot(), {latestAttempt:null,lastSuccess:null});
    const pending = {attemptedAt:'2026-11-17T04:05:00Z',finishedAt:null,status:'unknown',newListings:null,reason:null};
    assert.deepEqual(snapshot({latestAttempt:pending,lastSuccess}), {latestAttempt:pending,lastSuccess});
    const complete = {...lastSuccess,status:'success',reason:null};
    assert.deepEqual(snapshot({latestAttempt:complete,lastSuccess:null}), {latestAttempt:null,lastSuccess:null});
    assert.deepEqual(snapshot({latestAttempt:complete,lastSuccess:{...lastSuccess,newListings:1}}), {latestAttempt:null,lastSuccess:null});
    const future = {...lastSuccess,attemptedAt:'2999-12-20T09:00:00Z',finishedAt:'2999-12-20T09:02:00Z'};
    assert.deepEqual(snapshot({latestAttempt:{...future,status:'success',reason:null},lastSuccess:future}), {latestAttempt:null,lastSuccess:null});
    for (const invalid of [
      {...lastSuccess, newListings:null}, {...lastSuccess, newListings:-1},
      {...lastSuccess, attemptedAt:'2026-02-30T03:00:00Z'}, {...lastSuccess, finishedAt:'2026-11-15T03:00:00Z'}
    ]) {
      const latestAttempt = {...invalid, status:'success',reason:null};
      assert.deepEqual(snapshot({latestAttempt,lastSuccess}), {latestAttempt:null,lastSuccess});
    }
  }
});

test("vehicle ranking distinguishes an undecided vehicle from a recorded rejection on current and legacy snapshots",()=>{
 const read=(raw:object,history?:object[])=>parseVehicleSnapshot({cards:[{...card,...raw}],followingRevision:2,followingHistory:history}).cards[0];
 assert.equal(read({}).followStatus,"none");
 assert.equal(read({followed:true}).followStatus,"following");
 assert.equal(read({},[{listingId:"listing",followed:false}]).followStatus,"not-following");
 assert.equal(read({followStatus:"not-following"}).followStatus,"not-following");
 assert.throws(()=>read({followStatus:"following",followed:false}));
});
