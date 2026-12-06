import {createHash} from "node:crypto";
import {open, realpath} from "node:fs/promises";
import {join, resolve} from "node:path";
import type {FinanceState, FinanceTransaction, PlaidSpendingWindow} from "./finance-model.js";
import {readPlaidSyncManifest} from "./finance-plaid-sync-store.js";
import {reconcileSyncContributionRows, verifySyncContributionProof, type AuthenticatedPlaidChanges,
    type PlaidSyncContributionProof} from "./finance-plaid-sync-proof.js";
import {readOwnerTransferRules, normalizeInstitutionName, type OwnerTransferRules} from "./contribution-owner-rules.js";

type Account = {accountId:string; identitySha256:string; currency:string; ownerId?:string|null};
type NativeRow = {id:string; accountId:string; date:string; currency:string; outflowCents:number;
    labelSha256:string; page:number; record:number};
type OwnerProof = {schema:string; institution:string; issuerEvidenceSha256:string; mappingEvidenceSha256:string;
    capturedAt:string; from:string; through:string; accounts:Account[]; pages:string[]; rows:NativeRow[]; pagination?:{total:number; pages:{offset:number; returned:number; pending:number}[]}};
export type ProvenPlaidDebitSource = {row:FinanceTransaction; account:Account};
export type PlaidContributionCapture = {facts:ProvenPlaidDebitSource[]; coverage:null|{from:string;through:string;accountIds:Set<string>}};
const sha = (value:string|Buffer) => createHash("sha256").update(value).digest("hex");
const hash = (v:unknown):v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const id = (v:unknown):v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 200;
const day = (v:unknown):v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
const failure = () => new Error("The private Plaid contribution evidence could not be verified.");
const keys = (v:unknown, required:string[], optional:string[]=[]) => v !== null && typeof v === "object" &&
    !Array.isArray(v) && required.every(k=>Object.hasOwn(v,k)) &&
    Object.keys(v).every(k=>required.includes(k)||optional.includes(k));

async function readFixed(root:string, name:string, maximum:number) {
    const path = join(root,"contributions",name);
    if (resolve(await realpath(path)) !== resolve(path)) throw failure();
    const file = await open(path,"r");
    try {
        const info=await file.stat();
        if (!info.isFile() || info.size<1 || info.size>maximum) throw failure();
        const bytes=Buffer.alloc(info.size);
        let position=0;
        while(position<bytes.length) {
            const read=await file.read(bytes,position,bytes.length-position,position);
            if(!read.bytesRead) throw failure();
            position+=read.bytesRead;
        }
        if((await file.stat()).size!==bytes.length) throw failure();
        return bytes;
    } finally {await file.close();}
}

type ReadCommittedManifest = (directory:string,head:string)=>Promise<{facts:PlaidSyncContributionProof|null}>;

/** The operator seals this bounded, derived document after verifying the authenticated
 * issuer and original account crosswalk. No API creates the document or its seal.
 * Distinct local evidence of both checks is required, even if a row says "Plaid". */
async function readVerifiedCapture(directory:string, state:FinanceState, rules:OwnerTransferRules, now:Date,
    readManifest:ReadCommittedManifest) {
    try {
        const root=await realpath(directory);
        const sealed=(await readFixed(root,"plaid-owner-proof.sha256",68)).toString("ascii").trim();
        const bytes=await readFixed(root,"plaid-owner-proof.json",12_000_000);
        if(!hash(sealed) || sha(bytes)!==sealed) throw failure();
        const p:OwnerProof=JSON.parse(bytes.toString("utf8"));
        if(!state.data || !keys(p,["schema","institution","issuerEvidenceSha256","mappingEvidenceSha256","capturedAt","from","through","accounts","pages","rows"],["pagination"]) ||
            p.schema!=="familyhub.plaid-owner-goals.v1" || normalizeInstitutionName(p.institution)!==rules.institution ||
            !hash(p.issuerEvidenceSha256) || !hash(p.mappingEvidenceSha256) ||
            !day(p.from) || !day(p.through) || p.from>p.through || typeof p.capturedAt!=="string" ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(p.capturedAt) ||
            !Number.isFinite(Date.parse(p.capturedAt)) || Date.parse(p.capturedAt)>now.getTime()+300_000 ||
            p.through>p.capturedAt.slice(0,10) || !Array.isArray(p.accounts) || !p.accounts.length || p.accounts.length>100 ||
            !Array.isArray(p.pages) || !p.pages.length || p.pages.length>100 || !p.pages.every(hash) ||
            new Set(p.pages).size!==p.pages.length || !Array.isArray(p.rows) || p.rows.length>30_000) throw failure();
        const accounts=new Map<string,Account>();
        for(const a of p.accounts) {
            const saved=state.data.accounts.find(account=>account.id===a?.accountId);
            if(!keys(a,["accountId","identitySha256","currency"],["ownerId"]) ||
                !saved || !saved.identity || accounts.has(a.accountId) || !hash(a.identitySha256) ||
                sha(saved.identity)!==a.identitySha256 || a.currency!==saved.currency || !/^[A-Z]{3}$/.test(a.currency) ||
                (a.ownerId!=null && !id(a.ownerId))) throw failure();
            accounts.set(a.accountId,a);
        }
        let committed:PlaidSyncContributionProof|null=null;
        if(state.plaidSyncHead!==undefined) {
            if(!hash(state.plaidSyncHead)) throw failure();
            committed=(await readManifest(join(root,"finances"),state.plaidSyncHead)).facts;
            if(!committed || committed.baselineSha256!==sealed) throw failure();
        }
        const active=new Map(state.data.transactions.map(row=>[row.id,row]));
        if(active.size!==state.data.transactions.length) throw failure();
        const seen=new Set<string>(), coordinates=new Set<string>(), facts:ProvenPlaidDebitSource[]=[];
        for(const native of p.rows) {
            if(!keys(native,["id","accountId","date","currency","outflowCents","labelSha256","page","record"]) ||
                typeof native.id!=="string" || !/^plaid:[a-f0-9]{64}$/.test(native.id) || !hash(native.labelSha256) ||
                !day(native.date) || native.date<p.from || native.date>p.through ||
                !Number.isSafeInteger(native.outflowCents) || !Number.isInteger(native.page) || native.page<1 || native.page>p.pages.length ||
                !Number.isInteger(native.record) || native.record<1 || native.record>500) throw failure();
            const account=accounts.get(native.accountId), row=active.get(native.id);
            const coordinate=native.page+":"+native.record;
            if(!account || native.currency!==account.currency || seen.has(native.id) || coordinates.has(coordinate)) throw failure();
            seen.add(native.id); coordinates.add(coordinate);
            // The authenticated successor commits to the surviving facts, including provider corrections and removals.
            if(committed) continue;
            if(!row || row.accountId!==account.accountId ||
                row.status!=="posted" || row.currency!==account.currency || row.currency!==native.currency ||
                row.date!==native.date || row.outflowCents!==native.outflowCents || sha(row.description)!==native.labelSha256 ||
                row.fingerprint!==row.id.slice(6) || row.occurrence!==1 || row.sources.length!==1 ||
                row.sources[0].name!=="Plaid Transactions" || row.sources[0].sha256!==p.pages[native.page-1] ||
                row.sources[0].page!==native.page || row.sources[0].record!==native.record) throw failure();
            facts.push({row,account});
        }
        // A silently omitted active row could be a reversal. Only the verified
        // account subset is evaluated; wholly unverified accounts stay outside it.
        const scoped=state.data.transactions.filter(row=>accounts.has(row.accountId) && row.id.startsWith("plaid:"));
        if(committed) {
            verifySyncContributionProof(committed,sealed,scoped);
            for(const row of scoped) {
                const account=accounts.get(row.accountId)!;
                if(row.currency!==account.currency) throw failure();
                facts.push({row,account});
            }
        } else if(scoped.some(row=>!seen.has(row.id))) throw failure();
        let coverage:PlaidContributionCapture["coverage"]=null;
        const paging=p.pagination;
        if(paging && keys(paging,["total","pages"]) && Number.isSafeInteger(paging.total) && paging.total>=0 &&
            Array.isArray(paging.pages) && paging.pages.length===p.pages.length &&
            !state.data.transactions.some(row=>row.id.startsWith("plaid:") && !accounts.has(row.accountId))) {
            const postedPerPage=new Map<number,number>();
            for(const native of p.rows) postedPerPage.set(native.page,(postedPerPage.get(native.page)??0)+1);
            let offset=0;
            const coherent=paging.pages.every((page,i)=>{
                if(!keys(page,["offset","returned","pending"]) || page.offset!==offset ||
                    !Number.isSafeInteger(page.returned) || page.returned<0 || page.returned>500 ||
                    (page.returned===0 && (paging.total!==0 || paging.pages.length!==1)) ||
                    !Number.isSafeInteger(page.pending) || page.pending<0 || page.pending>page.returned ||
                    (postedPerPage.get(i+1)??0)!==page.returned-page.pending) return false;
                offset+=page.returned;return true;
            });
            if(coherent && offset===paging.total) coverage={from:p.from,through:p.through,accountIds:new Set(accounts.keys())};
        }
        return {facts,coverage,accounts,sealSha256:sealed,pageHashes:p.pages,
            issuerEvidenceSha256:p.issuerEvidenceSha256,mappingEvidenceSha256:p.mappingEvidenceSha256};
    } catch {throw failure();}
}

export async function readPlaidContributionRows(directory:string, state:FinanceState, rules:OwnerTransferRules, now:Date,
    readManifest:ReadCommittedManifest=readPlaidSyncManifest):Promise<PlaidContributionCapture> {
    const {facts,coverage}=await readVerifiedCapture(directory,state,rules,now,readManifest);
    return {facts,coverage};
}

// Immutable content hashes let later reads resume a long incremental chain. Only
// authenticated parent links are memoized. The active seal, head, and the target
// receipt are still verified afresh. No cursors, account facts or dates are cached.
const weeklyAncestors = new Map<string,string>();
function rememberAncestor(key:string, ancestor:string) {
    if (!weeklyAncestors.has(key) && weeklyAncestors.size >= 128) {
        const oldest=weeklyAncestors.keys().next().value;
        if (oldest !== undefined) weeklyAncestors.delete(oldest);
    }
    weeklyAncestors.set(key,ancestor);
}

/** Project only date bounds and the canonical account/currency. Each accepted native
 * commit checks its full source account set against this same sealed baseline. */
export async function readWeeklyPlaidWindows(directory:string, state:FinanceState, now=new Date(),
    readManifest:typeof readPlaidSyncManifest=readPlaidSyncManifest):Promise<PlaidSpendingWindow[]> {
    if (!state.data || !state.data.transactions.some(row => row.id.startsWith("plaid:")) && !state.plaidSyncHead) return [];
    const rules=await readOwnerTransferRules(directory);
    if (!rules) return [];
    let head:Awaited<ReturnType<typeof readManifest>>|undefined;
    const capture=await readVerifiedCapture(directory,state,rules,now,async (path,hash) => {
        head=await readManifest(path,hash);
        return head;
    });
    if (!capture.coverage) return [];
    const {from,through}=capture.coverage;
    const result=[...capture.accounts.values()].map(a=>({accountId:a.accountId,currency:a.currency,from,through}));
    // A delta or replay only proves a cursor transition. Only a committed catch-up
    // covers a date window. Bound archive IO on the interactive read path.
    const scope=head?.scopeHash;
    const namespace=JSON.stringify([resolve(directory),capture.sealSha256,scope]);
    let currentHash=state.plaidSyncHead;
    const visited:string[]=[];
    for (let n=0; head && currentHash && n<4; n++) {
        if (head.scopeHash!==scope || head.facts?.baselineSha256!==capture.sealSha256) break;
        const run=head.evidence as {version?:number;mode?:string;from?:unknown;through?:unknown}|null;
        if (run?.version!==1) break;
        if (run.mode==="catch-up" && head.previousHead===null && day(run.from) && day(run.through) &&
            run.from<=through && run.through>=through && run.from<=run.through) {
            for (const window of result) {
                if (run.from<window.from) window.from=run.from;
                if (run.through>window.through) window.through=run.through;
            }
            break;
        }
        if (run.mode!=="incremental" || run.from!==null || run.through!==null || !head.previousHead) break;
        visited.push(namespace+currentHash);
        const nextHash=weeklyAncestors.get(namespace+currentHash) ??
            weeklyAncestors.get(namespace+head.previousHead) ?? head.previousHead;
        for (const key of visited) rememberAncestor(key,nextHash);
        if (n===3) break;
        currentHash=nextHash;
        try { head=await readManifest(join(directory,"finances"),nextHash); }
        catch { break; }
    }
    return result;
}

/** Used once for bootstrap. Account IDs here are canonical; a reviewed crosswalk must separately
 * establish their association with the selected Item and its exact provider account IDs. */
export async function readPlaidSyncBaseline(directory:string,state:FinanceState,now=new Date()) {
    if(state.plaidSyncHead!==undefined) return null;
    try {
        const rules=await readOwnerTransferRules(directory);
        if(!rules) return null;
        const proof=await readVerifiedCapture(directory,state,rules,now,readPlaidSyncManifest);
        return proof.coverage ? {...proof.coverage,sealSha256:proof.sealSha256,pageHashes:proof.pageHashes,
            issuerEvidenceSha256:proof.issuerEvidenceSha256,mappingEvidenceSha256:proof.mappingEvidenceSha256} : null;
    } catch {return null;}
}

/** The native writer supplies private provider operations only after full-page acceptance and
 * mapping verification. This function does not write. The writer archives the result before
 * atomically publishing the ledger and its single manifest reference. */
export async function preparePlaidSyncContributionProof(directory:string,before:FinanceState,candidate:FinanceState,
    authenticated:AuthenticatedPlaidChanges,now=new Date(),readManifest:ReadCommittedManifest=readPlaidSyncManifest) {
    const rules=await readOwnerTransferRules(directory);
    if(!rules || !candidate.data) throw failure();
    const proof=await readVerifiedCapture(directory,before,rules,now,readManifest);
    if(!proof.coverage || authenticated.accountIds.size!==proof.accounts.size ||
        new Set(authenticated.accountIds.values()).size!==proof.accounts.size) throw failure();
    for(const id of authenticated.accountIds.values()) {
        const reviewed=proof.accounts.get(id),current=candidate.data.accounts.find(account=>account.id===id);
        if(!current?.identity || !reviewed || sha(current.identity)!==reviewed.identitySha256 ||
            current.currency!==reviewed.currency) throw failure();
    }
    const rows=candidate.data.transactions.filter(row=>row.id.startsWith("plaid:"));
    if(rows.some(row=>proof.accounts.get(row.accountId)?.currency!==row.currency)) throw failure();
    return reconcileSyncContributionRows(proof.sealSha256,proof.facts.map(f=>f.row),rows,authenticated);
}
