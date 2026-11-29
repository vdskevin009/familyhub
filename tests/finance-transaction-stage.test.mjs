import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openNativeTransactionStage } from "../apps/worker/src/finance-transaction-stage.ts";
import { captureFinancesTransactions, CaptureFailure } from "../apps/worker/src/finances-transaction-capture.ts";
import { normalizeTransactionPages } from "../apps/worker/src/finance-transaction-pages.ts";
import { FinanceLibrary } from "../apps/worker/src/finance-library.ts";
import { runFinanceTransactionOwner } from "../apps/worker/src/finance-transaction-owner.ts";
import { pluginAccountKey, pluginTransactionKey, prepareFinancesPluginImport } from "../apps/worker/src/finances-plugin-import.ts";
import { financeFixture } from "./finance-fixture.mjs";

const at = "2030-07-03T12:00:00.000Z";
const now = () => Date.parse(at);
const coverage = {dataset:"transactions",availability:"ready",state:"full_history",is_complete_for_query:true,warning_codes:[]};
const accounts = [1,2].map(i => ({item_id:"institution",account_id:"account-"+i}));
const linked = {collectedAt:at,rawLinkedAccounts:{content:[{type:"text",text:"synthetic native output"}],isError:false,
    structuredContent:{institutions:[{item_id:"institution",status:"linked",account_coverage:{...coverage,dataset:"accounts"},accounts}],coverage:[coverage]}}};
const query = {query_type:"transactions",date:{op:"between",val:["2030-07-01","2030-07-03"]},include_transfers:true,limit:4};
const row = i => ({...accounts[(i-1)%2],transaction_id:"synthetic-"+i,date:"2030-07-02",amount:i*2,iso_currency_code:"CAD",pending:false,name:"fixture only"});
const native = result => ({content:[{type:"text",text:"Original connector presentation"}],isError:false,
    structuredContent:{results:[{index:0,query_type:"transactions",is_error:false,result}]}});
const inline = items => ({items,result_count:items.length,has_more:false,next_cursor:null,coverage});
const fileId = "file-synthetic", fileName = "provider.csv";
const file = {...inline([row(4)]),file_id:fileId,file_name:fileName,result_count:1,has_more:true,next_cursor:"next"};
const source = row(1);
const bytes = Buffer.from(Object.keys(source).join(",")+"\r\n"+Object.values(source).join(",")+"\r\n");
const materialize = async ref => ({...ref,bytes});
const options = {maxPages:10,maxRows:20,timeoutMs:5000};
const json = async path => JSON.parse(await readFile(path,"utf8"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const absent = path => assert.rejects(readFile(path),{code:"ENOENT"});
async function fresh(t) {
    const root = await mkdtemp(join(tmpdir(),"finance-stage-synthetic-"));
    t.after(() => rm(root,{recursive:true,force:true}));
    return join(root,"cycle");
}
const stageError = step => e => e instanceof CaptureFailure && e.step === step && !e.message.includes("fixture only");

test("single owner persists native envelopes, real CSV and inline rows before handing off",async t => {
    const dir = await fresh(t), page1=join(dir,"attempt-1","page-1"), calls=[];
    const pages=[native(file),native(inline([row(2)]))];
    const stage=await openNativeTransactionStage(dir,linked,{now,trace:()=>{throw Error("optional diagnostics offline");},
        queryNative:async(args,signal)=>{
            assert.ok(signal instanceof AbortSignal);
            const page=calls.length+1;
            assert.deepEqual((await json(join(dir,"attempt-1","page-"+page,"request.json"))).arguments,args);
            if(page===2){
                assert.deepEqual(await json(join(page1,"response.json")),pages[0]);
                assert.deepEqual(await readFile(join(page1,"export.csv")),bytes);
                assert.deepEqual(await json(join(page1,"export.json")),{fileId,fileName,byteCount:bytes.length,sha256:hash(bytes)});
            }
            calls.push(args);
            return pages[page-1];
        },materialize});
    const result=await captureFinancesTransactions(query,linked,stage.capture,options);
    assert.deepEqual(calls.map(c=>c.queries[0].cursor),[null,"next"]);
    assert.deepEqual(normalizeTransactionPages(result).rows.map(r=>r.transaction_id),["synthetic-1","synthetic-2"]);
    assert.deepEqual(await json(join(dir,"linked.json")),linked);
    await stage.retainHandoff(result);
    const retained=await readFile(join(dir,"transaction-collection.json"));
    assert.deepEqual(JSON.parse(retained),result);
    assert.deepEqual(await json(join(dir,"selected-attempt.json")),{attempt:1,pages:2,sha256:hash(retained)});
    await assert.rejects(stage.retainHandoff(result),stageError("archive"));
    await assert.rejects(openNativeTransactionStage(dir,linked,{now,materialize,queryNative:async()=>null}),stageError("archive"));
});

test("retry retains separate namespaces; only one whole selected attempt can be published",async t=>{
    const dir=await fresh(t);
    const stage=await openNativeTransactionStage(dir,linked,{now,materialize,queryNative:async({queries:[q]})=>
        native(q.limit===4 ? {result_count:2,has_more:false,next_cursor:null,coverage} : inline([row(2)]))});
    const collection=await captureFinancesTransactions(query,linked,stage.capture,{...options,retryInlineLimit:2});
    assert.equal(collection.query.limit,2);
    assert.equal((await json(join(dir,"attempt-1","page-1","response.json"))).structuredContent.results[0].result.result_count,2);
    await stage.retainHandoff(collection);
    assert.equal((await json(join(dir,"selected-attempt.json"))).attempt,2);
});

test("normal owner reads the sealed handoff, applies to an isolated register and verifies its durable receipt",async t=>{
    const dir=await fresh(t), library=new FinanceLibrary(join(dirname(dir),"fictional-register"));
    const first=await library.import({bundle:financeFixture(),apply:true,expectedRevision:"empty"});
    // Seed an earlier receipt mapping both fixture accounts to their existing register identities.
    const known=[row(1),row(2)];
    const initial=prepareFinancesPluginImport([{requestCursor:null,result:inline(known)}],{
        expectedRevision:first.state.revision,from:query.date.val[0],through:query.date.val[1],retrievedAt:at,
        accounts:Object.fromEntries(accounts.map((a,index)=>[pluginAccountKey(a.item_id,a.account_id),index?"card":"bank"])),
        resolutions:Object.fromEntries(known.map(r=>[pluginTransactionKey(r),{kind:"new"}])),
    },first.state);
    const baseline=await library.import({bundle:initial.bundle,apply:true,expectedRevision:first.state.revision});
    const stage=await openNativeTransactionStage(dir,linked,{
        now,materialize,queryNative:async({queries:[q]})=>q.cursor ? native(inline([row(3)])) : native(file),
    });
    const calls=[];
    const result=await runFinanceTransactionOwner({query,linked,options,...stage,transport:{
        health:async()=>({capabilities:["finance-transaction-refresh-v1"]}),
        read:()=>library.read(),
        post:async body=>{
            const immutable=await readFile(join(dir,"transaction-collection.json"));
            assert.equal((await json(join(dir,"selected-attempt.json"))).sha256,hash(immutable));
            assert.deepEqual(JSON.parse(immutable),body.collection);
            calls.push(body.apply);
            return library.import(body);
        },
    }});
    const after=await library.read(), seal=await json(join(dir,"selected-attempt.json"));
    assert.deepEqual(calls,[false,true]);
    assert.equal(result.stage,"verified");
    assert.equal(result.status,"complete");
    assert.equal(result.added,1);
    assert.equal(result.alreadyRecorded,1);
    assert.equal(after.data.transactions.length,baseline.state.data.transactions.length+1);
    assert.equal(after.transactionRefreshes.at(-1).evidenceHash,seal.sha256);
    assert.equal(after.revision,result.revision);
});

for(const [name,raw] of Object.entries({
    "result projection":inline([row(1)]),
    "native tool error":{...native(inline([row(1)])),isError:true},
    "opaque text containing JSON":{content:[{type:"text",text:JSON.stringify(native(inline([row(1)])))}]},
    "multiple results":{content:[],structuredContent:{results:[...native(inline([row(1)])).structuredContent.results,...native(inline([])).structuredContent.results]}},
    "nested error":{content:[],structuredContent:{results:[{index:0,query_type:"transactions",is_error:true,result:inline([row(1)])}]}},
    "wrong query/index":{content:[],structuredContent:{results:[{index:1,query_type:"accounts",is_error:false,result:inline([row(1)])}]}},
})) test("preserves and refuses "+name,async t=>{
    const dir=await fresh(t);
    const stage=await openNativeTransactionStage(dir,linked,{now,materialize,queryNative:async()=>raw});
    await assert.rejects(captureFinancesTransactions(query,linked,stage.capture,options),stageError("source"));
    assert.deepEqual(await json(join(dir,"attempt-1","page-1","response.json")),raw);
    assert.equal((await json(join(dir,"attempt-1","page-1","response-receipt.json"))).receivedAt,at);
    await absent(join(dir,"transaction-collection.json"));
});

test("an archive failure cannot overwrite a file or issue a retry",async t=>{
    const dir=await fresh(t); let calls=0;
    const path=join(dir,"attempt-1","page-1","response.json");
    const stage=await openNativeTransactionStage(dir,linked,{now,materialize,queryNative:async()=>{
        calls++; await writeFile(path,"original sentinel",{flag:"wx"}); return native(inline([row(1)]));
    }});
    await assert.rejects(captureFinancesTransactions(query,linked,stage.capture,{...options,retryInlineLimit:2}),stageError("archive"));
    assert.equal(calls,1);
    assert.equal(await readFile(path,"utf8"),"original sentinel");
    await absent(join(dir,"transaction-collection.json"));
});

test("a linked MCP error is retained and stops before any query",async t=>{
    const dir=await fresh(t), failed=structuredClone(linked);
    failed.rawLinkedAccounts.isError=true;
    let calls=0;
    await assert.rejects(openNativeTransactionStage(dir,failed,{now,materialize,queryNative:async()=>{calls++;}}),stageError("invalid-evidence"));
    assert.deepEqual(await json(join(dir,"linked.json")),failed);
    assert.equal(calls,0);
    await absent(join(dir,"transaction-collection.json"));
});

for(const step of ["query","materialization"]) test("archive failure from the "+step+" transport stops the whole cycle",async t=>{
    const dir=await fresh(t), traces=[]; let calls=0;
    const stage=await openNativeTransactionStage(dir,linked,{now,trace:event=>traces.push(event),
        queryNative:async()=>{calls++; if(step==="query") throw new CaptureFailure("archive"); return native(file);},
        materialize:async()=>{throw new CaptureFailure("archive");},
    });
    await assert.rejects(captureFinancesTransactions(query,linked,stage.capture,{...options,retryInlineLimit:2}),stageError("archive"));
    assert.equal(calls,1);
    assert.equal(traces.at(-1).errorClass,"archive");
    await absent(join(dir,"transaction-collection.json"));
});

for(const tamper of ["source","handoff"]) test("rejects "+tamper+" drift on the selected attempt",async t=>{
    const dir=await fresh(t);
    const stage=await openNativeTransactionStage(dir,linked,{now,materialize,queryNative:async()=>native(inline([row(1)]))});
    const collection=await captureFinancesTransactions(query,linked,stage.capture,options);
    if(tamper==="source") await writeFile(join(dir,"attempt-1","page-1","response.json"),JSON.stringify(native(inline([row(2)]))));
    else collection.pages[0].result.items[0].amount=777;
    await assert.rejects(stage.retainHandoff(collection),stageError("archive"));
    await absent(join(dir,"transaction-collection.json"));
});
