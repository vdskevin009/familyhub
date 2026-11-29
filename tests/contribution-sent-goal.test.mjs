import assert from "node:assert/strict";
import test from "node:test";
import { contributionsView } from "../apps/worker/src/contributions-view.ts";
import { respSentFixture } from "./resp-sent-goal-fixture.mjs";

const view = (f, requested=true) => contributionsView(f.state, f.config, f.today, requested, f.goalEvidence);
const goals = f => view(f).plans.map(p => p.sourcePersonalGoal);
const evidence = "e".repeat(64);
const grant = (id, outcome="sent") => ({id, outcome, evidenceSha256:evidence});

test("two source-only plans use separately evidenced references without a receiving account, ID or beneficiary confirmation at destination", () => {
    const f=respSentFixture(), snapshot=structuredClone(f);
    assert.ok(f.config.plans.every(p=>p.targetAccountId===undefined && p.attribution==="unconfirmed"));
    const accountView=view(f);
    assert.deepEqual(accountView.plans.map(p=>p.identifiedCents), [9000,4500]);
    assert.ok(accountView.plans.every(p=>!p.warnings.includes("destination-unverified")));
    const [resp,rrsp]=goals(f);
    assert.deepEqual([resp.status,resp.sentCents,resp.remainingCents,resp.payments.map(p=>p.id)],["complete",9000,16000,["sent-one"]]);
    assert.deepEqual([rrsp.status,rrsp.sentCents,rrsp.remainingCents,rrsp.payments.map(p=>p.id)],["complete",4500,5500,["retirement-one"]]);
    assert.deepEqual(f,snapshot);
    assert.ok(!JSON.stringify(accountView).includes(f.config.sourcePersonalGoals[0].beneficiaryEvidenceSha256));
    assert.ok(!JSON.stringify(accountView).includes(f.config.sourcePersonalGoals[0].references[0].reference));
});

test("complete empty is zero; a gap and unresolved ownership do not turn missing evidence into zero", () => {
    const empty=respSentFixture("empty");
    assert.deepEqual(goals(empty).map(r=>[r.status,r.sentCents,r.remainingCents]),[["complete",0,25000],["complete",0,10000]]);
    empty.goalEvidence.archives=[];
    assert.deepEqual(goals(empty).map(r=>[r.status,r.sentCents,r.remainingCents]),[["partial",null,null],["partial",null,null]]);
    const unavailable=respSentFixture("unavailable");
    assert.ok(goals(unavailable).every(r=>r.status==="unavailable" && r.sentCents===null && r.remainingCents===null && !r.payments.length));
    const partial=goals(respSentFixture("partial"));
    assert.deepEqual(partial.map(r=>[r.status,r.sentCents,r.remainingCents]),[["partial",9000,null],["partial",4500,null]]);
    assert.ok(partial[0].warnings.includes("duplicate-ambiguous"));
    assert.ok(partial.every(r=>r.warnings.includes("attribution-incomplete")));
});

test("explicit reversed or cancelled debits stay excluded despite matching an exact rule; destination credit and brokerage activity never count", () => {
    const f=respSentFixture();
    const r=f.state.data.transactions[0];
    f.state.data.activities.push({id:"synthetic-buy",accountId:r.accountId,netCashCents:r.outflowCents});
    const sent=goals(f);
    assert.deepEqual(sent.flatMap(g=>g.payments.map(x=>x.id)), ["sent-one","retirement-one"]);
    for(const p of f.config.sourcePersonalGoals) p.transfers.push(grant(p.kind==="resp"?"sent-one":"retirement-one","reversed"));
    assert.deepEqual(goals(f).map(g=>g.sentCents),[0,0]);
});

test("an unresolved native import gap withholds remaining and zero until the period is covered", () => {
    const gap = {from:"2026-04-15", through:"2026-04-18", expected:null, received:0,
        added:0, alreadyRecorded:0, pending:0, excluded:0, reasons:["pagination"]};
    const known = respSentFixture(), empty = respSentFixture("empty");
    known.state.transactionGaps = [gap];
    empty.state.transactionGaps = [gap];
    const amounts = f => goals(f).map(g => [g.status, g.sentCents, g.remainingCents]);
    assert.deepEqual(amounts(known), [["partial",9000,null], ["partial",4500,null]]);
    assert.deepEqual(amounts(empty), [["partial",null,null], ["partial",null,null]]);
    assert.ok(view(known,false).plans.every(p => !Object.hasOwn(p,"sourcePersonalGoal") && p.from));
    empty.state.transactionGaps = [{...gap,from:"2025-01-01", through:"2025-01-07"}];
    assert.deepEqual(amounts(empty), [["complete",0,25000], ["complete",0,10000]]);
    empty.state.transactionGaps = [gap];
    const accountKey = Object.values(empty.goalEvidence.archives[0].refreshAccountKeys)[0];
    const receipt = {sourceKey:"a".repeat(64), evidenceHash:"b".repeat(64),
        retrievedAt:"2026-04-20T18:00:00Z", accountKeys:["c".repeat(64)], run:gap};
    empty.state.transactionRefreshes = [receipt];
    assert.deepEqual(amounts(empty), [["complete",0,25000], ["complete",0,10000]]);
    receipt.accountKeys = [accountKey];
    assert.deepEqual(amounts(empty), [["partial",null,null], ["partial",null,null]]);
});

test("donor/beneficiary/kind or source ownership drift fails closed; display name alone cannot activate another goal", () => {
    for (const mutate of [
        f=>{f.config.plans[0].beneficiaryName="Changed";}, f=>{f.config.plans[0].beneficiaryId="changed-student";},
        f=>{f.config.plans[0].sourceOwnerId="changed-owner";}, f=>{f.config.plans[0].kind="rrsp";},
        f=>{f.config.sourcePersonalGoals[0].beneficiaryEvidenceSha256="";},
    ]) {
        const f=respSentFixture();mutate(f);
        assert.equal(goals(f)[0].status,"unavailable"); assert.equal(goals(f)[0].sentCents,null);
    }
    const f=respSentFixture();f.config.plans[1].beneficiaryId="other-owner";
    assert.equal(goals(f)[1].status,"unavailable");
});

test("a conflicting legacy or source-side claim on another plan prevents competing allocation", () => {
    for(const makeConflict of [
        (f,t)=>{f.config.sourcePersonalGoals[1].transfers.push(grant(t.id));},
        (f,t)=>{const other=f.config.plans[1];other.attribution="confirmed";other.verifiedTransferTransactionIds=[t.id];},
        (f,t)=>{const other=f.config.plans[1];other.attribution="confirmed";other.exactTransferDescriptions=[t.description];},
    ]){
        const f=respSentFixture(), t=f.state.data.transactions[0];makeConflict(f,t);
        const [first,second]=goals(f);
        assert.equal(first.sentCents,null);assert.ok(first.warnings.includes("attribution-incomplete"));
        assert.ok(!second.payments.some(x=>x.id===t.id));
    }
});

test("confirmed legacy IDs can support the source goal; stale or merely described legacy payments remain unresolved", () => {
    const f=respSentFixture(), plan=f.config.plans[0], policy=f.config.sourcePersonalGoals[0], t=f.state.data.transactions[0];
    policy.references=[];plan.verifiedTransferTransactionIds=[t.id];
    assert.equal(goals(f)[0].sentCents,null);
    assert.ok(goals(f)[0].warnings.includes("attribution-incomplete"));
    plan.attribution="confirmed";
    assert.equal(goals(f)[0].sentCents,9000);
    plan.verifiedTransferTransactionIds=[];plan.exactTransferDescriptions=[t.description];
    assert.equal(goals(f)[0].sentCents,null);
    assert.ok(goals(f)[0].warnings.includes("attribution-incomplete"));
    policy.transfers.push(grant("absent-evidenced-payment"));
    assert.ok(goals(f)[0].warnings.includes("coverage-incomplete"));
});

test("an asserted outgoing payment contradicting stored sign, posted status, account or currency cannot certify zero", () => {
    for(const mismatch of [{status:"pending"},{status:"cancelled"},{outflowCents:-9000},{accountId:"another-account"},{currency:"USD"}]) {
        const f=respSentFixture();
        f.config.sourcePersonalGoals[0].transfers.push(grant("sent-one"));
        Object.assign(f.state.data.transactions[0],mismatch);
        const goal=goals(f)[0];
        assert.deepEqual([goal.status,goal.sentCents,goal.remainingCents],["partial",null,null]);
        assert.ok(goal.warnings.includes("transfer-status-unverified"));
    }
});

test("unlinked source reversal with the same facts withholds the uncertain debit; an ordinary equal credit does not undo it", () => {
    const f=respSentFixture(), t=f.state.data.transactions[0];
    const credit={...t,id:"other-credit",fingerprint:"other-credit",date:"2026-04-18",outflowCents:-t.outflowCents,description:"OTHER CREDIT"};
    f.state.data.transactions.push(credit);
    assert.equal(goals(f)[0].sentCents,9000);
    credit.description="TRANSFER REVERSAL";
    assert.equal(goals(f)[0].sentCents,null);
    assert.ok(goals(f)[0].warnings.includes("transfer-status-unverified"));
    assert.equal(goals(f)[1].sentCents,4500);
});

test("coverage is per source account and period, and every configured debit source must be verified", () => {
    const f=respSentFixture("empty"), receipt=f.goalEvidence.archives[0];
    const later={...receipt,collectedAt:"2026-04-20T19:00:00Z",keys:["fsi_"+"b".repeat(64)],snapshot:undefined};
    f.goalEvidence.archives.push(later);
    assert.equal(goals(f)[0].status,"complete"); // An independently scoped gap on account B.
    later.keys=receipt.keys;
    assert.equal(goals(f)[0].sentCents,null);
    f.goalEvidence.archives.pop();
    f.goalEvidence.unavailableArchiveCount=1;
    assert.equal(goals(f)[0].sentCents,null); // Unresolved gap with no usable account scope.
    f.goalEvidence.unavailableArchiveCount=0;
    f.config.plans[0].debitAccounts.push("another-account");
    assert.ok(goals(f)[0].warnings.includes("source-account-unverified"));
    assert.equal(goals(f)[0].sentCents,null);
});

test("legacy projection remains byte equivalent on adoption; ordinary user view explains missing source evidence", () => {
    const f=respSentFixture();
    for(const p of f.config.plans){p.targetAccountId="synthetic-legacy-target";p.exactTransferDescriptions=["LEGACY OBSERVATION"];}
    const original=structuredClone(f.config);delete original.sourcePersonalGoals;
    const legacy=contributionsView(f.state,original,f.today);
    assert.deepEqual(contributionsView(f.state,f.config,f.today),legacy);
    assert.ok(legacy.plans.every(p=>!("sourcePersonalGoal" in p)));
    delete f.config.sourcePersonalGoals;
    for(const p of f.config.plans){delete p.targetAccountId;p.exactTransferDescriptions=[];}
    assert.ok(goals(f).every(g=>g.status==="unavailable" && g.sentCents===null && g.warnings.includes("beneficiary-unverified")));
});
