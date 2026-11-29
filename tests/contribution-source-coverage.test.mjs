import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { archiveGoalCoverage, contradictedSourceTransactions, readContributionSourceEvidence,
    sourceGoalCoverage, sourceReversals } from "../apps/worker/src/contribution-source-coverage.ts";
import { FinanceLibrary } from "../apps/worker/src/finance-library.ts";
import { financeFeedQueries, prepareFinanceFeed } from "../apps/worker/src/finances-full-feed.ts";
import { pluginAccountKey, pluginTransactionKey } from "../apps/worker/src/finances-plugin-import.ts";
import { sourceExpenseKey } from "../apps/worker/src/finance-source-expenses-store.ts";
import { financeFixture } from "./finance-fixture.mjs";
import { respSentFixture } from "./resp-sent-goal-fixture.mjs";
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const scopes = f => [{accountId:"bank",sourceKey:Object.keys(f.goalEvidence.bindings.accounts)[0]}];
const complete = f => sourceGoalCoverage(f.state,scopes(f),f.config.plans[0].from,f.today,f.goalEvidence);

test("only counted unfiltered originals certify complete or zero, and every included identity and fact must reconcile", () => {
    for (const mutate of [
        f=>{f.archiveBundle.pluginFeedEvidence.evidence.transactions.query.name="filtered";},
        f=>{delete f.archiveBundle.pluginEvidence.pages[0].result.result_count;},
        f=>{f.archiveBundle.pluginEvidence.pages[0].result.result_count++;},
        f=>{f.archiveBundle.pluginEvidence.pages[0].result.file_id="export-with-preview";},
        f=>{f.archiveBundle.pluginEvidence.pages[0].result.coverage.warning_codes=["late"];},
    ]) {
        const f=respSentFixture("empty");
        assert.equal(complete(f),true);
        mutate(f);
        f.archiveBundle.pluginEvidence.rawSha256=hash(f.archiveBundle.pluginEvidence.pages);
        f.archiveBundle.pluginFeedEvidence.rawSha256=hash(f.archiveBundle.pluginFeedEvidence.evidence);
        const archive=archiveGoalCoverage(f.archiveBundle,new Date(f.today+"T21:00:00Z"));
        assert.equal(complete({...f,goalEvidence:{...f.goalEvidence,archives:[archive]}}),false);
    }
    for(const mutate of [
        f=>{f.goalEvidence.bindings.transactions={};},
        f=>{f.state.data.transactions[0].outflowCents++;},
        f=>{f.state.data.transactions[0].status="pending";},
        f=>{f.goalEvidence.source.snapshots.push({...f.goalEvidence.source.snapshots[0],collectedAt:f.today+"T19:00:00Z"});},
        f=>{f.goalEvidence.source.snapshots.push({...f.goalEvidence.source.snapshots[0],collectedAt:f.today+"T18:00:00.500Z"});},
        f=>{f.goalEvidence.archives=[];},
        f=>{f.goalEvidence.archives[0].collectedAt="2026-04-02T18:00:00Z";},
        f=>{f.goalEvidence.unavailableArchiveCount=1;},
        f=>{const concurrent=structuredClone(f.goalEvidence.archives[0]);concurrent.snapshot.rows=[];f.goalEvidence.archives.push(concurrent);},
    ]) {
        const f=respSentFixture();
        assert.equal(complete(f),true);
        mutate(f);
        assert.equal(complete(f),false);
    }
});

test("a source-side reversal and a changed posted identity qualify a partial observation without guessing a counterpart",()=>{
    const f=respSentFixture(), snap=structuredClone(f.goalEvidence.source.snapshots[0]);
    const payment=snap.rows.find(r=>r.description.includes("ABEDU") && r.outflowCents===9000);
    const id=f.goalEvidence.bindings.transactions[payment.sourceKey];
    f.state.data.transactions.find(t=>t.id===id).description="Older, generic ledger description";
    assert.equal(complete(f),true);
    snap.collectedAt=f.today+"T19:00:00Z";payment.pending=true;
    snap.rows.push({...payment,date:f.today,sourceKey:"fsi_"+"f".repeat(64),description:"Transfer reversal",outflowCents:-9000});
    f.goalEvidence.source.snapshots.push(snap);
    assert.equal(contradictedSourceTransactions(f.state,scopes(f),f.today,f.goalEvidence).has(id),true);
    assert.equal(sourceReversals(scopes(f),f.today,f.goalEvidence).get(JSON.stringify(["bank","CAD",9000])),f.today);
    const corrected=structuredClone(snap);corrected.collectedAt=f.today+"T20:00:00Z";
    corrected.rows.find(r=>r.sourceKey===payment.sourceKey).pending=false;
    f.goalEvidence.source.snapshots.push(corrected);
    assert.equal(contradictedSourceTransactions(f.state,scopes(f),f.today,f.goalEvidence).has(id),false);
    for (const label of ["B1234 TFR-TO OTHER","Bank Transfer"]) {
        corrected.rows.find(r=>r.sourceKey===payment.sourceKey).description=label;
        assert.equal(contradictedSourceTransactions(f.state,scopes(f),f.today,f.goalEvidence).has(id),true);
    }
    f.state.data.transactions.find(t=>t.id===id).description="Legacy generic description";
    assert.equal(contradictedSourceTransactions(f.state,scopes(f),f.today,f.goalEvidence).has(id),true);
});

test("a normal full-feed archive in a temporary ledger actually supplies the counted scope and bindings",async()=>{
    const dir=await mkdtemp(join(tmpdir(),"familyhub-synthetic-sent-coverage-"));
    try{
        const storeDir=join(dir,"finances");await mkdir(storeDir);
        const library=new FinanceLibrary(storeDir);
        await library.import({bundle:financeFixture(),expectedRevision:"empty",apply:true});
        const before=await library.read(), from="2030-03-01",through="2030-03-31",retrievedAt="2030-04-01T12:00:00Z";
        const row={item_id:"fiction",account_id:"fiction-account",transaction_id:"fiction-tx",date:"2030-03-02",
            amount:3.25,pending:false,iso_currency_code:"CAD",name:"Synthetic transfer",merchant_name:"A1234 TFR-TO PLN123"};
        const plan={expectedRevision:before.revision,from,through,retrievedAt,accounts:{[pluginAccountKey(row.item_id,row.account_id)]:"bank"},
            resolutions:{[pluginTransactionKey(row)]:{kind:"new"}}};
        const queries=financeFeedQueries(plan);
        const batch=(kind,items)=>({query:queries[kind],pages:[{requestCursor:null,result:{items,result_count:items.length,has_more:false,next_cursor:null,
            coverage:{dataset:kind,availability:"ready",state:"full_history",is_complete_for_query:true,warning_codes:[]}}}]});
        const evidence={linkedAccounts:{institutions:[{accounts:[{item_id:row.item_id,account_id:row.account_id,balances:{iso_currency_code:"CAD"}}]}]},
            transactions:batch("transactions",[row]),holdings:batch("investment_holdings",[]),activity:batch("investment_transactions",[])};
        const {bundle}=prepareFinanceFeed(evidence,plan,before);
        await library.import({bundle,expectedRevision:before.revision,apply:true});
        const state=await library.read();
        const proof=await readContributionSourceEvidence(dir,state,new Date(retrievedAt));
        assert.equal(proof.unavailableArchiveCount,0);
        const source={accountId:"bank",sourceKey:sourceExpenseKey("account",row.item_id,row.account_id)};
        assert.equal(sourceGoalCoverage(state,[source],from,through,proof),true);
        const canonical="finances:"+pluginTransactionKey(row);
        assert.deepEqual(proof.canonicalReviewedReferences[canonical],{sourceAccountKey:source.sourceKey,reference:"PLN123"});
        const second={...row,transaction_id:"distinct-native-identity"};
        const secondPlan={...plan,expectedRevision:state.revision,retrievedAt:"2030-04-01T12:01:00Z",
            resolutions:{[pluginTransactionKey(second)]:{kind:"existing",ledgerId:canonical}}};
        const reassigned=prepareFinanceFeed({...evidence,transactions:batch("transactions",[second])},secondPlan,state).bundle;
        await library.import({bundle:reassigned,expectedRevision:state.revision,apply:true});
        const revised=await library.read(), conflict=await readContributionSourceEvidence(dir,revised,new Date(secondPlan.retrievedAt));
        assert.equal(conflict.canonicalReviewedReferences[canonical].reference,null);
    }finally{await rm(dir,{recursive:true,force:true});}
});
