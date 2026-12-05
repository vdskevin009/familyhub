import assert from "node:assert/strict";
import test from "node:test";
import {estimateTransfers,goalRemaining} from "../apps/web/src/contribution-estimate";
import {expenseGroup,reviewRows,savingsComposition,savingsForPeriod} from "../apps/web/src/finance-review";
import type {ContributionCard} from "../apps/web/src/contributions";
import type {FinanceState} from "../apps/worker/src/finance-model";

const days = ["2026-01-02","2026-01-09","2026-01-16","2026-01-23","2026-01-30"];
function plan(dates = days): ContributionCard {
  const payments = dates.map((date,i) => ({date,id:"fixture-"+i,amountCents:875}));
  return {kind:"rrsp",currency:"CAD",goalCents:10000,deadline:"2026-02-18",beneficiary:null,weeklyForecast:null,
    sourcePersonalGoal:{basis:"verified-outgoing-transfers",status:"partial",payments,sentCents:payments.length*875,remainingCents:null,warnings:["coverage-incomplete"]}};
}
test("only active regular posted history projects to the deadline", () => {
  const p = plan();
  for (const kind of ["tfsa","rrsp"] as const) {
    const f = estimateTransfers({...p,kind},"2026-01-31","2026-01-31");
    assert.deepEqual(f?.future,["2026-02-06","2026-02-13"]);
    assert.equal(f.additional,1750);
  }
  assert.equal(goalRemaining(p.sourcePersonalGoal,p.goalCents),5625);
  assert.equal(goalRemaining({...p.sourcePersonalGoal,sentCents:null},10000),null);
  assert.equal(estimateTransfers({...p,kind:"resp"},"2026-01-31","2026-01-31"),null);
  assert.equal(estimateTransfers(plan(days.slice(1)),"2026-01-31","2026-01-31"),null);
  assert.equal(estimateTransfers(plan([...days.slice(0,4),"2026-01-27"]),"2026-01-31","2026-01-31"),null);
  assert.equal(estimateTransfers(p,"2026-01-31","2026-02-08"),null);
  assert.equal(estimateTransfers(p,"2026-01-23","2026-01-23"),null);
  const pending = plan();
  pending.sourcePersonalGoal.warnings.push("transfer-status-unverified");
  assert.equal(estimateTransfers(pending,"2026-01-31","2026-01-31"),null);
  p.sourcePersonalGoal.payments[4].id=p.sourcePersonalGoal.payments[3].id;
  assert.equal(estimateTransfers(p,"2026-01-31","2026-01-31"),null);
});
test("join verified outgoing payments once by ID and money facts in the selected period", () => {
  const tx = {id:"fixture-0",date:days[0],accountId:"fixture-bank",currency:"CAD",outflowCents:875,status:"posted",description:"Transfer",hints:[],sources:[]};
  const state = {data:{transactions:[tx,{...tx,id:"card",description:"Card payment"},{...tx,id:"income",outflowCents:-875},{...tx,id:"fixture-1",date:days[1],status:"pending"}],accounts:[{id:"fixture-bank",type:"bank"}]},decisions:{}} as unknown as FinanceState;
  const rows=reviewRows(state,{evaluatedOn:"2026-01-31",plans:[plan()]});
  assert.equal(savingsForPeriod([...rows,rows[0]],days[0],days[4],"","CAD"),875);
  assert.equal(savingsForPeriod(rows,days[1],days[4],"","CAD"),null);
  assert.equal(savingsForPeriod(rows,days[0],days[4],"different","CAD"),null);
  assert.equal(savingsForPeriod(rows,days[0],days[4],"","USD"),null);
  assert.equal(expenseGroup({...rows[1],category:"other",reviewed:false}),"Needs review");
});

test("display groups preserve reviewed detail and keep unsupported source categories uncertain", () => {
  const row={category:"other",nature:"expense",reviewed:false} as Parameters<typeof expenseGroup>[0];
  for(const [group, codes] of Object.entries({
    "Home & Bills":["housing","bills_utilities"], Food:["groceries","dining_drinks"],
    Transport:["transportation"], "Family & Health":["family_kids","education","health_wellness","pets"],
    "Shopping & Leisure":["shopping","entertainment","gifts_donations"], Travel:["travel"],
    "Services & Other":["services","financial_fees","other_category"],
  })) for (const primary of codes) assert.equal(expenseGroup(row,{primary,confidence:"HIGH"}),group);
  assert.equal(expenseGroup(row,{primary:"housing",confidence:"LOW"}),"Needs review");
  assert.equal(expenseGroup(row,{primary:"unknown",confidence:"HIGH"}),"Needs review");
  assert.equal(expenseGroup({...row,reviewed:true,category:"childcare"},{primary:"shopping",confidence:"HIGH"}),"Family & Health");
});

test("month-end and fortnightly estimates keep their own calendar and stop at the deadline", () => {
  const monthly=plan(["2025-10-31","2025-11-30","2025-12-31","2026-01-31","2026-02-28"]);
  monthly.deadline="2026-04-29";
  assert.deepEqual(estimateTransfers(monthly,"2026-03-01","2026-03-01")?.future,["2026-03-31"]);
  const fortnight=plan(["2025-12-05","2025-12-19","2026-01-02","2026-01-16","2026-01-30"]);
  fortnight.deadline="2026-02-13";
  assert.deepEqual(estimateTransfers(fortnight,"2026-02-01","2026-02-01")?.future,["2026-02-13"]);
});

test("a suggested refund stays out of expenses until confirmed", () => {
  const refund={id:"refund-example",date:days[0],accountId:"bank",currency:"CAD",outflowCents:-875,status:"posted",description:"REFUND GROCERIES",hints:[],sources:[]};
  const state={data:{transactions:[refund],accounts:[{id:"bank",type:"bank"}]},decisions:{}} as unknown as FinanceState;
  const pending=reviewRows(state,null)[0];
  assert.notEqual(pending.nature,"refund");
  state.decisions[refund.id]={nature:"refund",category:"groceries",note:"",updatedAt:"2026-01-31T00:00:00Z"};
  assert.equal(reviewRows(state,null)[0].nature,"refund");
  assert.equal(reviewRows(state,null)[0].outflowCents,-875);
});

test("two independent rhythms with equal amounts, jitter, and overlapping evidence", () => {
  const base=plan(["2026-01-02","2026-01-09","2026-01-16","2026-01-23","2026-01-30","2026-02-06","2026-02-13","2026-02-20","2026-02-27","2026-03-06",
                   "2026-01-06","2026-01-21","2026-02-03","2026-02-17","2026-03-04"]);
  base.deadline="2026-03-17";
  const result=estimateTransfers({...base,kind:"tfsa"},"2026-03-12","2026-03-13");
  assert.deepEqual(result?.future,["2026-03-13","2026-03-17"]);
  assert.equal(result?.series.length,2);
  const ids=result!.series.flatMap(s=>s.ids);
  assert.equal(new Set(ids).size,ids.length);
  assert.equal(result?.additional,1750);
  assert.equal(estimateTransfers(base,"2026-03-18","2026-03-18"),null);
});

test("savings composition counts a tagged contribution once and preserves other savings",()=>{
  const base={accountId:"funding",date:days[0],currency:"CAD",outflowCents:325,status:"posted",description:"Funding transfer",hints:[],sources:[]};
  const ids=["rrsp","tfsa","resp","other"];
  const data={transactions:ids.map(id=>({...base,id})),accounts:[{id:"funding",type:"bank"}]};
  const decisions={other:{nature:"transfer",category:"savings-investments",note:"",updatedAt:""}};
  const card=(kind:"rrsp"|"tfsa"|"resp")=>({...plan(),kind,sourcePersonalGoal:{...plan().sourcePersonalGoal,payments:[{id:kind,date:days[0],amountCents:325}],sentCents:325}});
  const rows=reviewRows({data,decisions} as unknown as FinanceState,{evaluatedOn:days[4],plans:[card("rrsp"),card("resp")],tfsaGoal:card("tfsa")});
  assert.deepEqual(savingsComposition([...rows,rows[0]],days[0],days[0],"funding","CAD"),{total:1300,parts:{tfsa:325,rrsp:325,resp:325,other:325}});
  assert.equal(savingsComposition(rows,days[1],days[4],"funding","CAD").total,null);
});
