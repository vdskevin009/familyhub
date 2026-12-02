import test from 'node:test';
import { projectRating, ratedProjectCards } from '../src/project-rating';
import assert from 'node:assert/strict';
import { evaluateSales, projectDecision, vehicleAsks, localDay, newSale, priceQualification, listingStatus, criteriaLabel, rankProjectCards } from '../src/opportunity-analysis';
import type { PropertyCard } from '../src/property-api';
import type { VehicleCard } from '../src/vehicle-api';

const at=Date.parse('2026-11-27T20:00:00Z');
const date=(n:number)=>new Date(at+n).toISOString();
const fact=<T>(value:T,t=at)=>({value,checkedAt:new Date(t).toISOString(),sourceUrl:'https://listing.invalid/a',note:''});
const property={address:'Lot A',listingId:'A',url:'https://listing.invalid/a',observedAt:date(0),status:'active',statusEvidence:fact('active'),priceCad:fact(530000),criteria:[{id:'budget',pass:true}]} as PropertyCard;
const rows=[500000,530000,550000].map((value,i)=>({...newSale(),address:'Distinct '+i,kind:'sold' as const,amount:String(value),area:'1000',source:'https://sales.invalid/'+i,eventDate:'2026-11-01',checkedDate:'2026-11-25',rationale:'Appartement similaire, même état.',comparable:true}));
const evaluate=(rs=rows,subject=property,t=at)=>evaluateSales(subject,rs,t,'1000','https://subject.invalid/area');

test('price and availability use each fact date independently at the 48-hour boundary',()=>{
  const boundary=at-48*3_600_000;
  assert.equal(priceQualification(fact(530000,boundary),at),null);
  assert.equal(priceQualification(fact(530000,boundary-1),at),'Price observed 2026-11-25');
  assert.equal(priceQualification(fact(530000,at+1),at),'Price date unconfirmed');
  assert.equal(priceQualification({...fact(530000),value:null},at),null);
  const prior={...property,statusEvidence:fact('active',boundary-1)};
  assert.equal(listingStatus(prior,at),'Recheck availability');
  assert.equal(listingStatus({...prior,status:'sold'},at),'Sold');
  assert.equal(listingStatus({...property,statusEvidence:fact('active',boundary)},at),'For sale');
  assert.deepEqual(criteriaLabel({...property,priceCad:fact(530000,boundary-1)},at),{text:'Criteria 0/1 · 1 to verify',complete:false});
});

test('project shortlist ranks fresh active evidence ahead of unavailable cards without converting unknowns into facts',()=>{
  const matches={...property,listingId:'match'};
  const unknown={...property,listingId:'unknown',priceCad:fact(530000,at-48*3_600_000-1)};
  const mismatch={...property,listingId:'mismatch',criteria:property.criteria.map(row=>({...row,pass:false}))};
  const stale={...property,listingId:'stale',statusEvidence:fact('active',at-48*3_600_000-1)};
  const sold={...property,listingId:'sold',status:'sold' as const};
  const input=[sold,stale,mismatch,unknown,matches];
  assert.deepEqual(rankProjectCards(input,at).map(card=>card.listingId),['match','unknown','mismatch','stale','sold']);
  assert.deepEqual(input.map(card=>card.listingId),['sold','stale','mismatch','unknown','match']);
});

test('verified AWD only breaks a tie between equivalently ranked vehicles',()=>{
  const front={...property,listingId:'a',awd:fact(false)} as unknown as VehicleCard;
  const awd={...front,listingId:'b',awd:fact(true)};
  const staleAwd={...awd,listingId:'c',awd:fact(true,at-49*3_600_000)};
  assert.deepEqual(rankProjectCards([front,staleAwd,awd],at).map(card=>card.listingId),['b','a','c']);
});

test('dated concluded sales place the ask relative to the actual interval',()=>{
  const result=evaluate();assert.deepEqual(result.range,{low:500000,high:550000});
  assert.match(result.verdict,/within the selected sales range/);
  assert.match(evaluate(rows,{...property,priceCad:fact(450000)}).verdict,/below the selected sales/);
  assert.match(evaluate(rows,{...property,priceCad:fact(560000)}).verdict,/above the selected sales/);
  assert.equal(localDay(Date.parse('2026-11-27T02:00:00Z')),'2026-11-26');
});
test('listed, duplicate, subject, stale, future, noncomparable and dispersed references cannot establish a price',()=>{
  for(const patch of [{kind:'asking'},{address:property.address},{source:rows[1].source+'?utm_source=test'},{checkedDate:'2026-11-28'},{eventDate:'2026-04-01'},{checkedDate:'2026-10-01'},{eventDate:'2026-02-30'},{area:'1100.1'},{comparable:false},{rationale:''},{source:'file:///x'},{amount:'700000'},{amount:'0'}]){
    const changed=rows.map((row,i)=>i===0?{...row,...patch}:row);
    assert.equal(evaluateSales(property,changed as typeof rows,at,'1000','https://source.invalid/area').range,null,JSON.stringify(patch));
  }
  assert.equal(evaluate(rows.slice(0,2)).range,null);
  assert.equal(evaluateSales(property,rows,at,'1000','').range,null);
});
test('48-hour ask window, 180-day sale window, 10% size and 20% spread have inclusive boundaries',()=>{
  const changes=rows.map((r,i)=>i===0?{...r,eventDate:'2026-05-31',area:'1100'}:{...r,amount:'600000'});
  assert.ok(evaluate(changes,{...property,priceCad:fact(530000,at-48*3600000)}).range);
  assert.equal(evaluate(changes.map(r=>({...r,eventDate:'2026-05-30'}))).range,null);
  for(const delta of [-48*3600000-1,1]){
    const s={...property,priceCad:fact(530000,at+delta)};
    assert.match(projectDecision(s,at),/Recheck/);assert.equal(evaluate(rows,s).range,null);
  }
  for(const status of ['sold','withdrawn','unknown'] as const) assert.equal(evaluate(rows,{...property,status}).range,null);
});
test('vehicle asking references require distinct current used local examples with matching configuration and kilometres',()=>{
  const car={...property,make:fact('Make'),model:fact('Model'),year:fact(2022),trim:fact('EX'),awd:fact(false),greaterVancouver:fact(true),used:fact(true),mileageKm:fact(60000)} as unknown as VehicleCard;
  const peer={...car,url:'https://listing.invalid/b',listingId:'B',mileageKm:fact(70000)};
  assert.equal(vehicleAsks(car,[car,peer],at).length,1);
  for(const patch of [{trim:fact(null)},{used:fact(false)},{awd:fact(true)},{greaterVancouver:fact(false)},{mileageKm:fact(70001)},{priceCad:fact(1000,at-48*3600000-1)},{url:car.url+'#copy'}]){
    assert.equal(vehicleAsks(car,[{...peer,...patch} as VehicleCard],at).length,0);
  }
  assert.equal(vehicleAsks(car,[peer,{...peer,listingId:'copy'}],at).length,0);
});


test('value-and-fit score separates unknown coverage from hard mismatches and ranks current offers first',()=>{
  const check=(id:string,pass:boolean|null)=>({id,pass,evidence:fact(pass)});
  const good={...property,criteria:[check('budget',true),check('bedrooms',true),check('entrances',true),check('neighbourhood',null)]} as PropertyCard;
  const bad={...good,listingId:'nonmatch',criteria:[check('budget',true),check('bedrooms',false),check('entrances',true),check('neighbourhood',true)]} as PropertyCard;
  const stale={...good,listingId:'stale',priceCad:fact(530000,at-49*3_600_000)};
  const score=projectRating(good,[good,bad,stale],at);
  assert.ok(score.score!==null && score.score>50);
  assert.ok(score.coverage<100);
  assert.equal(score.components.find(c=>c.label==='Location')?.state,'unknown');
  assert.ok(projectRating(bad,[],at).score!<=49);
  assert.equal(projectRating(stale,[],at).score,null);
  assert.deepEqual(ratedProjectCards([bad,stale,good],[bad,stale,good],at).map(x=>x.card.listingId),[good.listingId,'stale','nonmatch']);
});

test('property rating only compares current ask against accepted sold comparables',()=>{
  const subject={...property,priceCad:fact(470000),criteria:property.criteria.map(c=>({...c,evidence:fact(470000)}))};
  const worksheet={rows,area:'1000',source:'https://subject.invalid/area'};
  const evaluated=projectRating(subject,[],at,worksheet);
  assert.equal(evaluated.components.find(c=>c.label==='Comparable sales')?.state,'strength');
  assert.ok(evaluated.score!>projectRating(subject,[],at).score!);
  const incomplete=projectRating(subject,[],at,{...worksheet,rows:rows.slice(0,2)});
  assert.equal(incomplete.components.find(c=>c.label==='Comparable sales')?.state,'unknown');
  assert.ok(evaluated.coverage>incomplete.coverage);
});

test('vehicle rating never treats missing mandatory fees as zero; documented zero is valid',()=>{
  const subject={...property,make:fact('Make'),model:fact('Model'),year:fact(2022),trim:fact('EX'),awd:fact(false),greaterVancouver:fact(true),used:fact(true),mileageKm:fact(60000),accidentHistory:fact('Damage-free per advert'),priceCad:fact(27000),mandatoryFeesCad:fact(0),preferences:{budgetTargetCad:[23000,30000]}} as unknown as VehicleCard;
  const withEvidence={...subject,criteria:[{id:'budget',pass:true,evidence:fact(27000)}]} as VehicleCard;
  const pool=[0,1,2].map(i=>({...withEvidence,url:'https://listing.invalid/peer'+i,listingId:'peer'+i,priceCad:fact(29000),mandatoryFeesCad:fact(500+i*100),mileageKm:fact(64000+i*1000)}));
  const scored=projectRating(withEvidence,pool,at);
  assert.equal(scored.components.find(c=>c.label==='Comparable asking prices')?.state,'strength');
  assert.equal(scored.components.find(c=>c.label==='Accident history')?.state,'unknown');
  const missing=projectRating({...withEvidence,mandatoryFeesCad:undefined},pool,at);
  assert.equal(missing.components.find(c=>c.label==='All-in price vs. budget')?.state,'unknown');
  assert.equal(missing.components.find(c=>c.label==='Comparable asking prices')?.state,'unknown');
  assert.ok(scored.coverage>missing.coverage);
  const aboveBudget=projectRating({...withEvidence,mandatoryFeesCad:fact(4000)},pool,at);
  assert.equal(aboveBudget.components.find(c=>c.label==='All-in price vs. budget')?.state,'drawback');
  assert.ok(aboveBudget.score!<=49);
});
