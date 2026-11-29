import assert from "node:assert/strict";
import test from "node:test";
import { makePlaidLabelAccountProof, verifyPlaidLabelAccountProof } from "../apps/worker/src/finance-plaid-label-account-proof.ts";

test("private account review binds the original capture and account identities across a label-only revision", () => {
    const register={revision:"fictional-revision",data:{accounts:[
        {id:"ledger-a",identity:"verified-a",type:"deposit",currency:"CAD"},
        {id:"ledger-b",identity:"verified-b",type:"deposit",currency:"CAD"},
    ]}};
    const capture={itemId:"example-item",accounts:[
        {sourceAccountId:"example-source-a",accountId:"ledger-a",identityFingerprint:"verified-a"},
    ],pages:[{response:{request_id:"example-receipt"}}]};
    const proof=makePlaidLabelAccountProof(register,capture,{linkedSourceSha256:"a".repeat(64),archivedResponseSha256:"b".repeat(64)});
    assert.doesNotThrow(()=>verifyPlaidLabelAccountProof({...register,revision:"after-label-change"},capture,proof));
    assert.throws(()=>verifyPlaidLabelAccountProof(register,{...capture,pages:[]},proof));
    assert.throws(()=>verifyPlaidLabelAccountProof(register,{...capture,accounts:[
        {sourceAccountId:"example-source-a",accountId:"ledger-b",identityFingerprint:"verified-b"}]},proof));
    assert.throws(()=>verifyPlaidLabelAccountProof({...register,data:{accounts:register.data.accounts.map(a=>({...a,currency:"USD"}))}},capture,proof));
    assert.throws(()=>verifyPlaidLabelAccountProof(register,capture,{...proof,archivedResponseSha256:"unverified"}));
    assert.doesNotMatch(JSON.stringify(proof),/example-source-a|ledger-a|verified-a/);
});
