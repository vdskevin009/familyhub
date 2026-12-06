import test from "node:test";
import assert from "node:assert/strict";
import { type FinanceState, type FinanceTransaction } from "../apps/worker/src/finance-model";
import { reconcileFinanceRegister } from "../apps/web/src/finance-register";
import { weeklySpending, weeklyToday } from "../apps/web/src/finance-weekly-spending";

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

function postedPlaid(state:FinanceState, suffix:string, date:string, cents:number, other:Partial<FinanceTransaction>={}) {
  const fingerprint=suffix.padStart(64,"0");
  entry(state,"plaid:"+fingerprint,date,cents,"expense",{fingerprint,
    sources:[{name:"Plaid Transactions",sha256:"a".repeat(64),page:1,record:1}],...other});
}

test("dated native postings extend the chart without certifying uncovered days or admitting another stream",()=>{
  const s=fixture();
  s.data!.scope={from:"2026-11-01",to:"2026-11-19"};
  s.data!.collectedOn="2026-11-20";
  s.data!.coverage.forEach(c=>{c.earliest="2026-11-01";c.latest="2027-01-02";});
  postedPlaid(s,"1","2026-12-03",541);
  postedPlaid(s,"2","2026-12-04",800,{accountId:"usd",currency:"USD"});
  postedPlaid(s,"3","2026-12-18",1700,{status:"pending"});
  postedPlaid(s,"4","2027-01-11",600);
  entry(s,"unsupported-scope","2026-12-03",9900);
  const model=weeklySpending(s,{today:"2026-12-15"});
  assert.equal(model.through,"2026-12-03");
  assert.deepEqual(model.weeks.map(w=>w.cents),[null,null,null,541]);
  assert.equal(model.weeks.at(-1)?.limited,true);
  assert.equal(model.weeks.at(-1)?.delta,null);
  assert.equal(weeklySpending(s,{currency:"USD",accountId:"usd",today:"2026-12-15"}).weeks.at(-1)?.cents,800);
  assert.equal(weeklySpending(s,{accountId:"usd",currency:"CAD",today:"2026-12-15"}).through,"2026-11-19");
  assert.equal(weeklySpending(s,{today:"2026-11-30"}).through,"2026-11-19");
});

test("only the same account, currency and transaction stream can establish a whole week",()=>{
  const s=fixture();
  s.data!.scope={from:"2026-11-01",to:"2026-11-19"}; s.data!.collectedOn="2026-11-20";
  postedPlaid(s,"1","2026-12-01",137);
  s.weeklyPlaidWindows=[{accountId:"cad",currency:"CAD",from:"2026-11-02",through:"2026-12-05"}];
  const last=()=>weeklySpending(s,{accountId:"cad",today:"2026-12-09"}).weeks.at(-1)!;
  assert.deepEqual([last().to,last().bounded,last().cents],["2026-12-05",true,137]);
  s.weeklyPlaidWindows[0].currency="USD";
  assert.equal(last().bounded,false);
  s.weeklyPlaidWindows[0].currency="CAD";
  s.weeklyPlaidWindows[0].accountId="usd";
  assert.equal(last().bounded,false);
  s.weeklyPlaidWindows[0].accountId="cad";
  s.weeklyPlaidWindows[0].from="2026-12-04";
  assert.equal(last().bounded,false);
  s.weeklyPlaidWindows[0].from="2026-11-02";
  entry(s,"archive","2026-11-15",19);
  assert.equal(last().bounded,false,"A Plaid window does not establish legacy stream coverage");
  postedPlaid(s,"2","2026-12-03",137);
  s.decisions["plaid:"+"2".padStart(64,"0")].nature="duplicate";
  postedPlaid(s,"3","2026-12-04",5500);
  s.decisions["plaid:"+"3".padStart(64,"0")].nature="transfer";
  assert.equal(last().cents,137);
});

test("Weekly uses Vancouver civil dates across the permanent 2026 time change",()=>{
  for (const [utc,expected] of [
    ["2025-12-01T07:59:59Z","2025-11-30"], ["2025-12-01T08:00:00Z","2025-12-01"],
    ["2025-07-01T07:00:00Z","2025-07-01"], ["2026-03-08T07:59:59Z","2026-03-07"],
    ["2026-03-08T10:00:00Z","2026-03-08"], ["2026-12-01T06:59:59Z","2026-11-30"],
    ["2026-12-01T07:00:00Z","2026-12-01"], ["2026-12-01T07:59:59Z","2026-12-01"],
  ]) assert.equal(weeklyToday(new Date(utc)),expected,utc);
});

test("invalid optional proof cannot hide posted activity or advance the display horizon",()=>{
  const s=fixture();
  s.data!.scope.to=s.data!.collectedOn="2026-11-20";
  postedPlaid(s,"1","2026-12-01",124);
  postedPlaid(s,"2","2026-12-04",124);
  s.decisions["plaid:"+"2".padStart(64,"0")].nature="duplicate";
  postedPlaid(s,"3","2026-12-05",981,{sources:[{name:"Plaid Transactions"}]});
  s.weeklyPlaidWindows=[null,{accountId:"cad",currency:"CAD",from:12,through:"2026-12-15"}] as unknown as FinanceState["weeklyPlaidWindows"];
  const result=weeklySpending(s,{today:"2026-12-06"});
  assert.equal(result.through,"2026-12-01");
  assert.equal(result.weeks.at(-1)?.cents,124);
  assert.equal(result.weeks.at(-1)?.bounded,false);
});

test("an empty month between a legacy and a recent Plaid period retains its dates and unknown totals",()=>{
  const s=fixture();
  s.data!.scope={from:"2026-10-01",to:"2026-10-19"};
  s.data!.collectedOn="2026-10-20";
  postedPlaid(s,"1","2026-12-01",124);
  const november=weeklySpending(s,{today:"2026-11-30",throughMonth:"2026-11"});
  assert.equal(november.through,"2026-11-30");
  assert.ok(november.weeks.every(w=>w.cents===null && !w.bounded && w.delta===null));
});
