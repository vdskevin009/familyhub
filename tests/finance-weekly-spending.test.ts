import test from "node:test";
import assert from "node:assert/strict";
import { type FinanceState, type FinanceTransaction } from "../apps/worker/src/finance-model";
import { reconcileFinanceRegister } from "../apps/web/src/finance-register";
import { weeklySpending } from "../apps/web/src/finance-weekly-spending";

function fixture(): FinanceState {
  return {schema:1, revision:"test", importedAt:"2027-01-02", decisions:{}, decisionHistory:[], imports:[], data:{
    scope:{from:"2026-12-01",to:"2027-01-02"}, collectedOn:"2027-01-02",
    accounts:["cad","usd"].map(id => ({id,identity:id,name:id,type:"bank",currency:id.toUpperCase(),balanceCents:null,asOf:"2027-01-02",source:{name:"Fictional ledger"}})),
    coverage:["cad","usd"].map(accountId => ({accountId, earliest:"2026-12-01",latest:"2027-01-02",warning:null})),
    transactions:[],activities:[],pendingCount:0,holdings:[],performance:[],gics:[],feeReports:[],limits:[]
  }};
}
function entry(s: FinanceState, id: string, date: string, outflowCents: number, nature: "expense" | "refund" | "transfer" = "expense", other: Partial<FinanceTransaction> = {}) {
  s.data!.transactions.push({id,accountId:"cad",date,description:id,currency:"CAD",outflowCents,status:"posted",occurrence:1,fingerprint:id,hints:[],sources:[],...other});
  s.decisions[id] = {nature,category:"groceries",note:"Synthetic",updatedAt:"2027-01-02"};
}
const options = {today:"2027-01-04"};
test("a dated import gap limits only the overlapping week and suppresses its comparison", () => {
  const state = fixture();
  entry(state, "earlier", "2026-12-24", 1200);
  entry(state, "later", "2027-01-01", 1500);
  state.transactionGaps = [{ from: "2026-12-31", through: "2027-01-01", expected: null,
    received: 1, added: 1, alreadyRecorded: 0, pending: 0, excluded: 0, reasons: ["pagination"] }];
  const weeks = weeklySpending(state, options).weeks;
  assert.deepEqual(weeks.map(week => week.limited), [false, false, false, true]);
  assert.equal(weeks[3].cents, 1500);
  assert.equal(weeks[3].delta, null);
});
test("four adjacent seven-day periods cross the calendar year and keep currencies separate", () => {
  const s=fixture();
  for (const [index,date] of ["2026-12-12","2026-12-19","2026-12-26","2027-01-02"].entries()) entry(s,String(index),date,(index+1)*1000);
  entry(s,"usd","2027-01-01",9999,"expense",{accountId:"usd",currency:"USD"});
  entry(s,"moved","2026-12-29",5000,"transfer");
  entry(s,"refund","2026-12-30",-1600,"refund");
  const before=JSON.stringify(s), report=weeklySpending(s,options);
  assert.deepEqual(report.weeks.map(w=>[w.from,w.to,w.cents]),[
    ["2026-12-06","2026-12-12",1000],["2026-12-13","2026-12-19",2000],
    ["2026-12-20","2026-12-26",3000],["2026-12-27","2027-01-02",2400]]);
  assert.equal(report.weeks[3].delta,-600);
  assert.equal(weeklySpending(s,{...options,accountId:"usd",currency:"USD"}).weeks[3].cents,9999);
  assert.equal(JSON.stringify(s),before);
});
test("absent coverage, an offsetting posted refund, and a net refund remain distinguishable", () => {
  const s=fixture();
  entry(s,"buy","2026-12-18",500);entry(s,"offset","2026-12-19",-500,"refund");
  entry(s,"netrefund","2026-12-26",-700,"refund");
  entry(s,"pending","2027-01-01",50200,"expense",{status:"pending"});
  assert.deepEqual(weeklySpending(s,options).weeks.map(w=>w.cents),[null,0,-700,null]);
  assert.equal(weeklySpending(s,options).weeks[3].hasPending,true);
  assert.equal(weeklySpending(s,{...options,accountId:"missing"}).weeks[3].cents,null);
  assert.deepEqual(weeklySpending({...s,data:null},options).weeks,[]);
});
test("unknown supplemental data and unresolved observations suppress the change without changing either subtotal", () => {
  const s=fixture();entry(s,"last","2026-12-24",1200);entry(s,"now","2027-01-01",1500);
  const raw=weeklySpending(s,options), preview=weeklySpending(s,{...options,sourcesUnavailable:true});
  assert.equal(raw.weeks[3].delta,300);assert.equal(preview.weeks[3].delta,null);
  assert.deepEqual(raw.weeks.map(w=>w.cents),preview.weeks.map(w=>w.cents));
  const register=reconcileFinanceRegister(s,[]);
  register.unresolved.push({sourceKey:"unmapped",accountId:null,reason:"unmapped-account",observations:[{collectedAt:"2027-01-02",sourceAsOf:"2027-01-01",evidenceSha256:"",
    row:{sourceKey:"unmapped",accountSourceKey:"src",pendingSourceKey:null,date:"2027-01-01",description:"Synthetic",outflowCents:700,currency:"CAD",pending:false,category:{primary:null,detailed:null,confidence:null},linkedTransfer:null}}]});
  const unresolved=weeklySpending(s,{...options,register}).weeks[3];
  assert.equal(unresolved.cents,1500);assert.equal(unresolved.delta,null);assert.equal(unresolved.unresolved,1);
  s.data!.coverage[0].latest="2026-12-30";
  assert.equal(weeklySpending(s,options).weeks[3].delta,null);
});
test("as-of date caps future data and disconnected coverage ranges never bridge a gap", () => {
  const s=fixture();entry(s,"old","2026-12-22",200);entry(s,"recent","2026-12-31",300);entry(s,"future","2027-01-02",15000);
  const full=weeklySpending(s,{today:"2026-12-31"});assert.equal(full.through,"2026-12-31");assert.equal(full.weeks[3].cents,300);
  s.data!.coverage=[{accountId:"cad",earliest:"2026-12-01",latest:"2026-12-29",warning:null},{accountId:"cad",earliest:"2026-12-31",latest:"2027-01-02",warning:null}];
  assert.equal(weeklySpending(s,{today:"2026-12-31"}).weeks[3].delta,null);
  s.data!.collectedOn="2026-12-22";assert.equal(weeklySpending(s,options).through,"2026-12-22");
  s.data!.collectedOn="2026-13-77";assert.deepEqual(weeklySpending(s,options).weeks,[]);
});
