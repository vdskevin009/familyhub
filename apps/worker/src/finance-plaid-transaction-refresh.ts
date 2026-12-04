import {isDeepStrictEqual} from "node:util";
import {randomUUID} from "node:crypto";
import type {FinanceLibrary} from "./finance-library.js";
import type {PlaidAccountConnections} from "./finance-plaid-connections.js";
import {readPlaidSyncScope} from "./finance-plaid-sync-scope.js";
import {readPlaidSyncPages, readPlaidBoundedWindow} from "./finance-plaid-sync-pages.js";
import {projectPlaidSync, plaidSyncLedgerId} from "./finance-plaid-sync-project.js";
import {preparePlaidSyncContributionProof} from "./contribution-plaid-proof.js";
import {plaidSyncPreviewToken, type PlaidSyncCommit} from "./finance-plaid-sync-store.js";

import {getBoundedRecovery, recoveryScope, type RecoveryBinding} from "./finance-plaid-sync-recovery.js";
import {readPlaidSyncBaseline} from "./contribution-plaid-proof.js";

const dayMs = 86_400_000;
const maximumWindowDays = 31;
const reviewLifetimeMs = 5 * 60_000;
type Counts = {added:number; modified:number; removed:number; unchanged:number; pending:number};
type SourcePair = [string,string];
type PrivateRun = {
    version:1; mode:"catch-up"|"incremental"; pending:SourcePair[]; retired:SourcePair[];
    from:string|null; through:string|null; recoveryBinding?:RecoveryBinding; pages:{sha256:string; content:string}[];
};
type Status = "scope-unverified"|"checkpoint-unavailable"|"source-incomplete"|"history-boundary-unverified"|
    "window-too-large"|"projection-conflict"|"contribution-proof-unavailable"|"review-expired"|"revision-conflict"|
    "readback-required"|"busy"|"invalid-request";

export class PlaidRefreshError extends Error {
    constructor(readonly status:Status, readonly detail?:string) { super(status); }
}
const fail = (status:Status):never => { throw new PlaidRefreshError(status); };

function sourcePairs(value:unknown): Map<string,string> {
    if (!Array.isArray(value) || value.length > 50_000) return fail("checkpoint-unavailable");
    const result = new Map<string,string>();
    for (const pair of value) {
        if (!Array.isArray(pair) || pair.length !== 2 || pair.some(v => typeof v !== "string" || !v) || result.has(pair[0]))
            return fail("checkpoint-unavailable");
        result.set(pair[0],pair[1]);
    }
    return result;
}

async function checked<T>(code:Status, fn:()=>Promise<T>):Promise<T> {
    try { return await fn(); } catch (error) {
        if (code === "source-incomplete" && error instanceof Error && sourceReasons.has(error.message))
            throw new PlaidRefreshError(code,error.message);
        return fail(code);
    }
}

const sourceReasons = new Set(["PLAID_SOURCE_UNAVAILABLE","PLAID_HISTORY_NOT_READY","PLAID_SCOPE_CHANGED","PLAID_WINDOW_CHANGED",
    "PLAID_WINDOW_TRUNCATED","PLAID_WINDOW_TOTAL_UNSTABLE","PLAID_PAGE_LIMIT","PLAID_PAGINATION_UNSTABLE","PLAID_CONFLICTING_DELTA",
    "PLAID_CURSOR_CYCLE","PLAID_ITEM_CHANGED","TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"]);
type Stage = {id:string; expires:number; commit:PlaidSyncCommit; counts:Counts; token:string;
    connection:{itemId:string;accountIds:string[];inventoryHash?:string}; scopeHash:string; bootstrap:boolean; recoveryBinding?:RecoveryBinding;
    authenticated:Parameters<typeof preparePlaidSyncContributionProof>[3]};

// One worker instance owns all reviews. A restart drops an uncommitted plan; the
// published cursor is recovered exclusively through the ledger's sealed head.
export class PlaidTransactionRefresh {
    private staged:Stage|null = null;
    private busy = false;
    constructor(private root:string, private finance:Pick<FinanceLibrary,"read"|"readPlaidSyncHead"|"commitPlaidSync">,
        private connections:Pick<PlaidAccountConnections,"withTransactionSource">,
        private deps = {scope:readPlaidSyncScope, proof:preparePlaidSyncContributionProof, now:()=>new Date()}) {}

    async request(input:unknown) {
        if (!input || typeof input !== "object" || Array.isArray(input)) return fail("invalid-request");
        const r = input as Record<string,unknown>;
        if (this.busy) return fail("busy");
        this.busy = true;
        try {
            if (r.action === "status" && Object.keys(r).length === 1) {
                const head = await checked("checkpoint-unavailable",()=>this.finance.readPlaidSyncHead());
                return {status:head.headHash ? "checkpoint-verified" : "bootstrap-required", revision:head.revision, head:head.headHash};
            }
            if ((r.action === "preview" || r.action === "preview-bounded") && Object.keys(r).length === 2 && typeof r.id === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(r.id))
                return await this.preview(r.id,r.action === "preview-bounded");
            if (r.action === "apply" && Object.keys(r).length === 3 && typeof r.review === "string" && typeof r.expectedRevision === "string")
                return await this.apply(r.review,r.expectedRevision);
            return fail("invalid-request");
        } finally {this.busy = false;}
    }

    private async preview(id:string, bounded:boolean) {
        this.staged = null;
        const head = await checked("checkpoint-unavailable",()=>this.finance.readPlaidSyncHead());
        const state = head.state;
        if (!state.data || state.revision !== head.revision || (state.plaidSyncHead ?? null) !== head.headHash)
            return fail("revision-conflict");
        const now = this.deps.now();
        try {
            return await this.connections.withTransactionSource(id,async originalSource => {
                const bootstrap = !head.manifest;
                const previous = head.manifest?.evidence as PrivateRun|undefined;
                if (head.manifest && previous?.version !== 1) return fail("checkpoint-unavailable");
                if (bounded && !bootstrap) return fail("invalid-request");
                const source = (bounded || previous?.recoveryBinding) ? (originalSource.banking ?? originalSource) : originalSource;
                const connection = {itemId:source.itemId,accountIds:[...source.accountIds],inventoryHash:source.inventoryHash};
                const fresh = bounded ? await checked("history-boundary-unverified",()=>getBoundedRecovery(this.root,state,source,now)) : null;
                const recoveryBinding = fresh?.binding ?? previous?.recoveryBinding;
                const scope = recoveryBinding ? recoveryScope(state,connection,recoveryBinding) :
                    await checked("scope-unverified",()=>this.deps.scope(this.root,state,connection,now,bootstrap));
                if (head.manifest && scope.scopeHash !== head.manifest.scopeHash) return fail("scope-unverified");
                if (head.manifest && recoveryBinding && recoveryBinding.sealSha256!==head.manifest.facts?.baselineSha256)
                    return fail("contribution-proof-unavailable");
                const pendingIds = sourcePairs(previous?.pending ?? scope.baseline?.pending ?? []);
                const retiredIds = sourcePairs(previous?.retired ?? []);
                let from:string|null = null, through:string|null = null;
                const batch = await (async () => {
                    if (head.manifest) return checked("source-incomplete",()=>readPlaidSyncPages({
                        cursor:head.manifest!.cursor, accountIds:connection.accountIds, sync:source.sync
                    }));
                    if (fresh) {
                        from=fresh.from; through=fresh.through;
                        const window=await checked("source-incomplete",()=>readPlaidBoundedWindow({
                            from:fresh.from,through:fresh.through,coveredThrough:fresh.coveredThrough,itemId:source.itemId,
                            accountIds:connection.accountIds,previousGetVerified:true,sync:source.sync,get:source.get,clock:this.deps.now
                        }));
                        const confirmed = await checked("scope-unverified",async()=>recoveryScope(state,connection,
                            {...fresh.binding,accounts:fresh.bind(window.transactions)}));
                        if (confirmed.scopeHash!==scope.scopeHash) return fail("scope-unverified");
                        const present = new Map(window.transactions.filter(r=>!r.pending).map(r=>[plaidSyncLedgerId(source.itemId,r.transaction_id),r]));
                        const mapped = new Map(scope.accounts.map(a=>[a.accountId,a.sourceAccountId]));
                        const preserve = new Set<string>();
                        for (const row of state.data!.transactions) {
                            if (!row.id.startsWith("plaid:") || row.date<fresh.from || row.date>fresh.through || !mapped.has(row.accountId)) continue;
                            const incoming=present.get(row.id);
                            if (!incoming || incoming.account_id!==mapped.get(row.accountId) || incoming.date!==row.date ||
                                incoming.iso_currency_code!==row.currency || Math.round(incoming.amount*100)!==row.outflowCents) return fail("projection-conflict");
                            preserve.add(row.id);
                        }
                        return {...window, archives:[...fresh.archives,...window.archives],
                            added:window.transactions.filter(r=>!preserve.has(plaidSyncLedgerId(source.itemId,r.transaction_id))),modified:[],removed:[]};
                    }
                    if (!scope.baseline) return fail("history-boundary-unverified");
                    const end = now.toISOString().slice(0,10), start = scope.baseline.through;
                    const days = (Date.parse(end)-Date.parse(start))/dayMs+1;
                    if (!Number.isInteger(days) || days < 1 || days > maximumWindowDays) return fail("window-too-large");
                    from = start; through = end;
                    const window = await checked("source-incomplete",()=>readPlaidBoundedWindow({
                        from:start, through:end, coveredThrough:start, itemId:source.itemId,
                        accountIds:connection.accountIds, previousGetVerified:true, sync:source.sync, get:source.get, clock:this.deps.now
                    }));
                    const linked = new Set(window.transactions.filter(row=>!row.pending).map(row=>
                        scope.aliases.get(row.transaction_id) ?? plaidSyncLedgerId(source.itemId,row.transaction_id)));
                    const mapped = new Set(scope.accounts.map(a=>a.accountId));
                    const aliases = new Set(scope.aliases.values());
                    for (const row of state.data!.transactions) {
                        if (mapped.has(row.accountId) && (row.id.startsWith("plaid:") || aliases.has(row.id))
                            && row.date >= start && row.date <= end && !linked.has(row.id)) return fail("projection-conflict");
                    }
                    return {...window, added:window.transactions, modified:[], removed:[]};
                })();

                if (head.manifest && batch.nextCursor === head.manifest.cursor) {
                    if (batch.added.length || batch.modified.length || batch.removed.length) return fail("source-incomplete");
                    return {status:"up-to-date",expectedRevision:state.revision};
                }
                const mapping = new Map(scope.accounts.map(a=>[a.sourceAccountId,a.accountId]));
                const delta = {added:batch.added,modified:batch.modified,removed:batch.removed};
                if ([...batch.added,...batch.modified].some(row=>!row.pending && row.date > now.toISOString().slice(0,10)))
                    return fail("source-incomplete");
                const projection = projectPlaidSync(state,{itemId:source.itemId,accounts:scope.accounts,
                    aliases:scope.aliases,evidence:batch.evidence,pendingIds,retiredIds},delta);
                if (!projection.candidate?.data || projection.blockers.length) return fail("projection-conflict");
                const candidate = projection.candidate;
                const upserts = [];
                const removedIds:string[] = [];
                for (const r of batch.removed) {
                    const rawId = r.transaction_id;
                    const previousAccount = pendingIds.get(rawId) ?? retiredIds.get(rawId);
                    const providerAccount = r.account_id;
                    const canonicalAccount = providerAccount ? mapping.get(providerAccount) : previousAccount;
                    if (canonicalAccount) retiredIds.set(rawId,canonicalAccount);
                    pendingIds.delete(rawId);
                    removedIds.push(rawId);
                }
                for (const r of [...batch.added,...batch.modified]) {
                    const account = mapping.get(r.account_id);
                    if (!account) return fail("scope-unverified");
                    if (r.pending) { pendingIds.set(r.transaction_id,account); continue; }
                    if (r.pending_transaction_id) {
                        pendingIds.delete(r.pending_transaction_id);
                        retiredIds.set(r.pending_transaction_id,account);
                    }
                    retiredIds.delete(r.transaction_id);
                    pendingIds.delete(r.transaction_id);
                    const alias = scope.aliases.get(r.transaction_id);
                    if (alias && alias !== plaidSyncLedgerId(source.itemId,r.transaction_id)) continue;
                    const coordinate = batch.evidence.get(r.transaction_id);
                    if (!coordinate) return fail("source-incomplete");
                    upserts.push({...coordinate,transactionId:r.transaction_id,sourceAccountId:r.account_id,date:r.date,
                        currency:r.iso_currency_code,outflowCents:Math.round(r.amount*100),
                        description:r.original_description?.trim() ? r.original_description : r.name});
                }
                if (pendingIds.size > 50_000 || retiredIds.size > 50_000) return fail("checkpoint-unavailable");
                const authenticated = {itemId:source.itemId,accountIds:mapping,upserts,removedIds};
                const facts = await checked("contribution-proof-unavailable",()=>this.deps.proof(this.root,state,candidate,
                    authenticated,now));
                const evidence:PrivateRun = {version:1,mode:bootstrap?"catch-up":"incremental",pending:[...pendingIds],
                    retired:[...retiredIds],from,through,pages:batch.archives,...(recoveryBinding?{recoveryBinding}:{})};
                const commit:PlaidSyncCommit = {previousHead:head.headHash,expectedRevision:state.revision,
                    transactions:candidate.data!.transactions,manifest:{schema:"familyhub.plaid-sync-manifest.v1",
                    scopeHash:scope.scopeHash,baseRevision:state.revision,previousHead:head.headHash,
                    cursor:batch.nextCursor,evidence,facts}};
                const token = plaidSyncPreviewToken(commit);
                const review = randomUUID();
                this.staged = {id:review,expires:this.deps.now().getTime()+reviewLifetimeMs,commit,token,
                    counts:projection.counts,connection,scopeHash:scope.scopeHash,bootstrap,recoveryBinding,authenticated};
                return {status:"review",mode:evidence.mode,expectedRevision:state.revision,review,head:token,
                    counts:projection.counts,from,through};
            });
        } catch (error) {
            if (error instanceof PlaidRefreshError) throw error;
            return fail("source-incomplete");
        }
    }

    private async apply(review:string, revision:string) {
        const stage = this.staged;
        if (!stage || stage.id !== review || this.deps.now().getTime() >= stage.expires) {
            if (stage && this.deps.now().getTime() >= stage.expires) this.staged = null;
            return fail("review-expired");
        }
        if (revision !== stage.commit.expectedRevision) return fail("revision-conflict");
        const current = await checked("checkpoint-unavailable",()=>this.finance.read());
        if (current.plaidSyncHead !== stage.token) {
            if (current.revision !== revision || (current.plaidSyncHead ?? null) !== stage.commit.previousHead)
                return fail("revision-conflict");
            const scope = stage.recoveryBinding ? await checked("scope-unverified",async()=>{
                if (stage.bootstrap) {
                    const baseline=await readPlaidSyncBaseline(this.root,current,this.deps.now());
                    if (!baseline || baseline.sealSha256!==stage.recoveryBinding!.sealSha256) return fail("history-boundary-unverified");
                }
                return recoveryScope(current,stage.connection,stage.recoveryBinding!);
            }) : await checked("scope-unverified",()=>this.deps.scope(this.root,current,stage.connection,this.deps.now(),stage.bootstrap));
            if (scope.scopeHash !== stage.scopeHash || !current.data) return fail("scope-unverified");
            const proposed = {...current,data:{...current.data,transactions:stage.commit.transactions}};
            const proof = await checked("contribution-proof-unavailable",()=>this.deps.proof(this.root,current,proposed,
                stage.authenticated,this.deps.now()));
            if (!isDeepStrictEqual(proof,stage.commit.manifest.facts)) return fail("contribution-proof-unavailable");
        }
        const saved = await checked("readback-required",()=>this.finance.commitPlaidSync(stage.commit));
        if (saved.headHash !== stage.token) return fail("readback-required");
        return {status:"verified",head:saved.headHash,revision:saved.revision,alreadyApplied:saved.alreadyApplied,counts:stage.counts};
    }
}
