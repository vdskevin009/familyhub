import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {mkdir,mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readPlaidSyncScope} from "../apps/worker/src/finance-plaid-sync-scope.ts";
import {makePlaidLabelAccountProof} from "../apps/worker/src/finance-plaid-label-account-proof.ts";
import {plaidAccountKey} from "../apps/worker/src/finance-plaid-provider.ts";

const sha = value => createHash("sha256").update(value).digest("hex");
const from = "2026-02-01", through = "2026-02-28", now = new Date("2026-03-06T12:00:00Z");

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(),"familyhub-fictional-sync-"));
    t.after(() => rm(root,{recursive:true,force:true}));
    for (const path of ["finance","finances/plaid-sync-history","contributions"]) await mkdir(join(root,path),{recursive:true});
    const save = (path,obj) => writeFile(join(root,path),JSON.stringify(obj));
    const issuer = sha("fictional bank review"), mapping = sha("fictional stable bank crosswalk");
    const conn = {itemId:"fiction-item",accountIds:["fiction-a","fiction-empty"]};
    const accounts = conn.accountIds.map((id,i) => ({id:"ledger-"+i,identity:"immutable-"+i,name:"Same name",type:"bank",currency:i ? "USD" : "CAD"}));
    const requests = [0,1].map(offset => ({start_date:from,end_date:through,
        options:{account_ids:[...conn.accountIds],offset,count:1,include_original_description:true}}));
    const pages = requests.map((_,i) => ({
        accounts:conn.accountIds.map((account_id,k) => ({account_id,balances:{iso_currency_code:accounts[k].currency}})),
        item:{item_id:conn.itemId,error:null},total_transactions:2,request_id:"fictional-page-"+i,
        transactions:[{transaction_id:"case-sensitive-"+i,account_id:conn.accountIds[0],pending:i===1,
            amount:i ? 2.11 : 3.21,date:"2026-02-12",iso_currency_code:"CAD",original_description:"Synthetic original",name:"Synthetic display"}],
    }));
    const hashes = pages.map(p=>sha(JSON.stringify(p)));
    for (const [i,p] of pages.entries()) await save("finances/plaid-sync-history/"+hashes[i]+".json",p);
    const fingerprint=sha(JSON.stringify(["plaid","transactions",conn.itemId,pages[0].transactions[0].transaction_id]));
    const row={id:"plaid:"+fingerprint,fingerprint,accountId:accounts[0].id,date:"2026-02-12",description:"Synthetic original",
        currency:"CAD",outflowCents:321,status:"posted",occurrence:1,hints:[],sources:[{name:"Plaid Transactions",sha256:hashes[0],page:1,record:1}]};
    const state={revision:"fictional-committed",data:{accounts,transactions:[row]},decisions:{},imports:[],decisionHistory:[]};
    const proof={schema:"familyhub.plaid-owner-goals.v1",institution:"Fictional Bank",issuerEvidenceSha256:issuer,mappingEvidenceSha256:mapping,
        capturedAt:"2026-03-01T08:30:00Z",from,through,accounts:accounts.map(a=>({accountId:a.id,identitySha256:sha(a.identity),currency:a.currency})),
        pages:hashes,rows:[{id:row.id,accountId:row.accountId,date:row.date,currency:row.currency,outflowCents:321,labelSha256:sha(row.description),page:1,record:1}],
        pagination:{total:2,pages:[{offset:0,returned:1,pending:0},{offset:1,returned:1,pending:1}]}};
    const rules={version:1,institution:"Fictional Bank",rules:[
        {source:"owner-confirmed",plan:"REER",labelEquals:"SYNTHETIC RETIREMENT"},
        {source:"owner-confirmed",plan:"CELI",labelEquals:"SYNTHETIC SAVINGS"},
        {source:"owner-confirmed",plan:"REEE",labelSuffix:"XY42"},
        {source:"owner-confirmed",plan:"REER",labelSuffix:"XY43"}]};
    await save("finance/plaid-td-transfer-rules.json",rules);
    const review={schema:"familyhub.plaid-sync-scope.v1",mode:"operator-reviewed",issuerEvidenceSha256:issuer,mappingEvidenceSha256:mapping,
        accounts:accounts.map((a,i)=>({sourceKey:plaidAccountKey(conn.itemId,conn.accountIds[i]),accountId:a.id,
            identitySha256:sha(a.identity),type:a.type,currency:a.currency})),
        bootstrap:{sealSha256:"",requests}};
    const reseal=async()=>{
        review.bootstrap.sealSha256=sha(JSON.stringify(proof));
        await save("contributions/plaid-owner-proof.json",proof);
        await writeFile(join(root,"contributions/plaid-owner-proof.sha256"),review.bootstrap.sealSha256);
        await save("finances/plaid-sync-scope.json",review);
    };
    await reseal();
    const read=(bootstrap=true)=>readPlaidSyncScope(root,state,conn,now,bootstrap);
    return {root,state,conn,pages,requests,hashes,accounts,proof,review,save,reseal,read};
}

test("complete original GET pages bind the selected Item, both currencies, and an account with zero activity",async t=>{
    const f=await fixture(t),scope=await f.read();
    assert.deepEqual(scope.baseline,{from,through,pending:[["case-sensitive-1","ledger-0"]]});
    assert.deepEqual(scope.accounts.map(a=>[a.sourceAccountId,a.accountId,a.currency]),[["fiction-a","ledger-0","CAD"],["fiction-empty","ledger-1","USD"]]);
    assert.equal(scope.aliases.size,0);
    f.conn.accountIds.reverse();
    assert.equal((await f.read(false)).scopeHash,scope.scopeHash);
    await rm(join(f.root,"finances/plaid-sync-history",f.hashes[0]+".json"));
    assert.equal((await f.read(false)).baseline,null);
    await assert.rejects(f.read(),/private Plaid transaction scope/);
});

test("refuse account substitution, missing selected empty account, changed identity or reused mappings",async t=>{
    for(const change of [
        f=>{f.conn.itemId="different-item";}, f=>{f.conn.accountIds.pop();}, f=>{f.review.accounts.pop();},
        f=>{f.accounts[0].identity="same-name-new-account";}, f=>{f.review.accounts[0].currency="USD";},
        f=>{f.review.accounts[1].sourceKey=f.review.accounts[0].sourceKey;}, f=>{f.review.accounts[0].accountId=f.accounts[1].id;},
        f=>{f.review.mappingEvidenceSha256=sha("unrelated reviewed source");}
    ]) {
        const f=await fixture(t);change(f);await f.reseal();
        await assert.rejects(f.read(),/private Plaid transaction scope/);
    }
});

test("refuse date guesses, incomplete pages, duplicate offsets, tampering and unsealed or incomplete prior evidence",async t=>{
    for(const change of [
        async f=>{f.review.bootstrap.requests[0].start_date="2026-02-12";await f.reseal();},
        async f=>{f.review.bootstrap.requests.pop();await f.reseal();},
        async f=>{f.review.bootstrap.requests[1].options.offset=0;await f.reseal();},
        async f=>{f.review.bootstrap.requests[1].options.account_ids.pop();await f.reseal();},
        async f=>{delete f.proof.pagination;await f.reseal();},
        async f=>{await f.save("finances/plaid-sync-history/"+f.hashes[1]+".json",{total_transactions:2});},
        async f=>{await writeFile(join(f.root,"contributions/plaid-owner-proof.sha256"),sha("different seal"));},
    ]) {
        const f=await fixture(t);await change(f);
        await assert.rejects(f.read(),/private Plaid transaction scope/);
    }
});

test("sealed row counts cannot establish which actual provider ID was booked",async t=>{
    const f=await fixture(t);
    const wrong="a".repeat(64);
    f.state.data.transactions[0].id="plaid:"+wrong;
    f.state.data.transactions[0].fingerprint=wrong;
    f.proof.rows[0].id="plaid:"+wrong;
    await f.reseal();
    await assert.rejects(f.read(),/private Plaid transaction scope/);
});

test("reuse a prior label proof only with its exact original crosswalk and capture",async t=>{
    const f=await fixture(t);
    const capture={schema:"familyhub.plaid-transaction-labels.v1",itemId:f.conn.itemId,from,through,retrievedAt:"2026-03-01T08:30:00Z",
        accounts:f.accounts.map((a,i)=>({sourceAccountId:f.conn.accountIds[i],accountId:a.id,identityFingerprint:a.identity})),
        pages:f.pages.map((response,i)=>({request:f.requests[i],response}))};
    await f.save("finances/plaid-label-account-proof.json",makePlaidLabelAccountProof(f.state,capture,{
        linkedSourceSha256:sha("fictional original bank"),archivedResponseSha256:sha("fictional provider archive")}));
    await f.save("finances/plaid-sync-label-capture.json",capture);
    f.review.mode="label-proof";delete f.review.accounts;
    await f.reseal();
    assert.deepEqual((await f.read()).baseline,{from,through,pending:[["case-sensitive-1","ledger-0"]]});
    capture.accounts[1].accountId=f.accounts[0].id;
    await f.save("finances/plaid-sync-label-capture.json",capture);
    await assert.rejects(f.read(false),/private Plaid transaction scope/);
});

test("committed earlier aliases retain case and can only resolve in the proven Item and account",async t=>{
    const f=await fixture(t);
    const base=f.state.data.transactions[0];
    const legacy={...base,id:"legacy-row",fingerprint:"legacy-fingerprint"};
    f.state.data.transactions.push(legacy);
    const archiveDir=join(f.root,"finances","plaid-label-evidence");await mkdir(archiveDir);
    const cap={itemId:f.conn.itemId,retrievedAt:"2026-03-01T08:30:00Z",pages:[{response:{
        item:{item_id:f.conn.itemId},transactions:[{transaction_id:"Fiction-Alias",account_id:f.conn.accountIds[0],pending:false,iso_currency_code:"CAD"}]}}]};
    const fields=["received","pending","matched","relabelled","unchanged","added","missing","collisions","insufficient",
        "conflicts","aliasesAdded","aliasesAlreadyPresent","aliasesSkipped"];
    const counts={...Object.fromEntries(fields.map(k=>[k,0])),received:1,matched:1,unchanged:1,aliasesAdded:1};
    const addReceipt=async()=>{
        const archive={schema:"familyhub.plaid-label-review.v1",collection:cap,reviewed:[{transactionId:"Fiction-Alias",ledgerId:legacy.id}],counts};
        const bytes=JSON.stringify(archive),archiveHash=sha(bytes);
        await writeFile(join(archiveDir,archiveHash+".json"),bytes);
        f.state.plaidLabelReviews=[{archiveHash,evidenceHash:sha(JSON.stringify(cap)),at:cap.retrievedAt}];
    };
    await addReceipt();
    const valid=await f.read(false);
    assert.equal(valid.aliases.get("Fiction-Alias"),"legacy-row");assert.equal(valid.aliases.has("fiction-alias"),false);
    cap.pages[0].response.transactions[0].account_id=f.conn.accountIds[1];await addReceipt();
    await assert.rejects(f.read(false),/private Plaid transaction scope/);
    cap.itemId="different-item";cap.pages[0].response.item.item_id=cap.itemId;await addReceipt();
    assert.equal((await f.read(false)).aliases.size,0);
});
