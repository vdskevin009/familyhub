import test from "node:test";
import assert from "node:assert/strict";
import { isFinanceImportGap, updateTransactionReceipts } from "../apps/worker/src/finance-transaction-gaps.ts";

function receipt(id, hour, reasons, keys = ["a","b"], from = "2026-01-01") {
    return {sourceKey:id, evidenceHash:id, retrievedAt:`2026-07-01T${hour}:00:00Z`, accountKeys:keys,
        run:{from, through:"2026-06-30",expected:10,received:reasons.includes("missing-rows")?8:10,
            added:0,pending:0,excluded:reasons.includes("ambiguous-identity")?1:0,
            alreadyRecorded:reasons.includes("missing-rows")?8:reasons.includes("ambiguous-identity")?9:10,reasons}};
}
test("an incomplete attempt keeps earlier unresolved stages until full scope is confirmed", () => {
    const gap=receipt("gap","08",["missing-rows"]), ambiguity=receipt("uncertain","09",["ambiguous-identity"]);
    let history=updateTransactionReceipts([gap],ambiguity);
    assert.deepEqual(history.map(r=>r.run.reasons),[["missing-rows"],["ambiguous-identity"]]);
    assert.strictEqual(updateTransactionReceipts(history,ambiguity),history);
    for(const insufficient of [receipt("narrow","10",[],["a"]),receipt("late-start","10",[],["a","b"],"2026-06-01"),receipt("older","07",[])]) {
        const next=updateTransactionReceipts(history,insufficient);
        assert.equal(next.filter(r=>r.run.reasons.length).length,2);
    }
    const complete=receipt("complete","11",[],["a","b","c"]);
    const sameTime = receipt("concurrent","11",["missing-rows"]);
    assert.equal(updateTransactionReceipts([sameTime],complete).filter(r=>r.run.reasons.length).length,1);
    assert.equal(updateTransactionReceipts([complete],sameTime).filter(r=>r.run.reasons.length).length,1);
    history=updateTransactionReceipts(history,complete);
    assert.deepEqual(history,[complete]);
    assert.strictEqual(updateTransactionReceipts(history,gap),history);
    const newGap=receipt("later","12",["missing-rows"]);
    assert.deepEqual(updateTransactionReceipts(history,newGap),[complete,newGap]);
});
test("an unknown denominator and zero observed rows cannot certify an empty history", () => {
    const run=receipt("test","08",[]).run;
    assert.equal(isFinanceImportGap({...run,received:0,alreadyRecorded:0,expected:null}),false);
    assert.equal(isFinanceImportGap({...run,received:0,alreadyRecorded:0,expected:null,reasons:["missing-rows"]}),true);
    assert.equal(isFinanceImportGap({...run,received:0,alreadyRecorded:0,expected:0}),true);
    assert.equal(isFinanceImportGap({...run,excluded:1}),false);
});
