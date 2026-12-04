import assert from "node:assert/strict";
import test from "node:test";
import {estimateTransfers,goalRemaining} from "../apps/web/src/contribution-estimate";
import {expenseGroup,reviewRows,savingsForPeriod} from "../apps/web/src/finance-review";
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
  assert.equal(estimateTransfers(plan([...days.slice(0,4),"2026-01-29"]),"2026-01-31","2026-01-31"),null);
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
