import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { FinanceImportGap, FinanceState } from "./finance-model.js";
import { isFinanceImportGap, updateTransactionReceipts } from "./finance-transaction-gaps.js";
import { transactionSourceKey } from "./finance-transaction-refresh.js";
import { transactionFactsDigest } from "./finance-transaction-digest.js";
import { normalizeTransactionPages, type TransactionCollection } from "./finance-transaction-pages.js";
import { captureFinancesTransactions } from "./finances-transaction-capture.js";
import { pluginTransactionKey } from "./finances-plugin-import.js";

type Input = Parameters<typeof captureFinancesTransactions>;
type Preview = {
    sourceKey:string; evidenceHash:string; newTransactionDigest:string; archiveHash:string|null;
    transactionRun:FinanceImportGap & {status:"partial"|"complete"}; added:number; possibleDuplicates:number;
    revision:string; alreadyImported:boolean;
};
export type OwnerTransport = {
    health():Promise<{capabilities?:string[]}>;
    read():Promise<FinanceState>;
    post(body:{collection:TransactionCollection; apply:boolean; expectedRevision?:string}):Promise<unknown>;
};
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const invalidPreview = () => { throw new Error("Transaction preview could not be verified."); };
const uncertain = () => { throw new Error("Transaction persistence could not be verified. Read the register before retrying."); };

async function checkWorker(transport:OwnerTransport) {
    if (!(await transport.health())?.capabilities?.includes("finance-transaction-refresh-v1"))
        throw new Error("The paired worker does not support native transaction refresh.");
}
function validatePreview(result:unknown, collection:TransactionCollection, before:FinanceState, evidence:ReturnType<typeof normalizeTransactionPages>):Preview {
    const p=result as Preview, run=p?.transactionRun;
    if (!isFinanceImportGap(run) || p.revision!==before.revision || p.possibleDuplicates!==0 || p.added!==run.added
        || run.from!==collection.from || run.through!==collection.through || run.status!==(run.reasons.length?"partial":"complete")
        || run.expected!==evidence.expected || run.received!==evidence.received || run.excluded<evidence.invalid
        || evidence.reasons.some(r=>!run.reasons.includes(r))
        || typeof p.alreadyImported!=="boolean" || p.sourceKey!==transactionSourceKey(collection)
        || p.evidenceHash!==digest(JSON.stringify(collection)) || !/^[a-f0-9]{64}$/.test(p.newTransactionDigest)
        || (p.added ? !p.archiveHash || !/^[a-f0-9]{64}$/.test(p.archiveHash) : p.archiveHash!==null)) invalidPreview();
    return p;
}
function verifyReadback(before:FinanceState, after:FinanceState, preview:Preview, collection:TransactionCollection, evidence:ReturnType<typeof normalizeTransactionPages>) {
    if (!before.data || !after?.data || typeof after.revision!=="string") return uncertain();
    const {transactions:oldRows,...previousData}=before.data, {transactions:rows,...savedData}=after.data;
    if (!isDeepStrictEqual(previousData,savedData) || !isDeepStrictEqual(before.decisions,after.decisions)
        || !isDeepStrictEqual(before.operations,after.operations) || !isDeepStrictEqual(before.decisionHistory,after.decisionHistory))
        return uncertain();
    const saved=new Map(rows.map(r=>[r.id,r])), old=new Set(oldRows.map(r=>r.id));
    const added=rows.filter(r=>!old.has(r.id));
    if (saved.size!==rows.length || oldRows.some(r=>!isDeepStrictEqual(r,saved.get(r.id))) || added.length!==preview.added
        || transactionFactsDigest(added)!==preview.newTransactionDigest) return uncertain();
    const source = new Map(evidence.rows.filter(r=>r.pending===false).map(r=>["finances:"+pluginTransactionKey(r),r]));
    for (const row of added) {
        const original = source.get(row.id);
        if (!original || row.date!==original.date || row.currency!==original.iso_currency_code || row.status!=="posted"
            || row.outflowCents!==Math.round(original.amount*100) || row.description!==(original.merchant_name||original.name))
            return uncertain();
    }
    if (!isDeepStrictEqual(before.imports,after.imports.slice(0,before.imports.length))) return uncertain();
    const appended=after.imports.slice(before.imports.length);
    if (preview.archiveHash ? appended.length!==1 || appended[0].hash!==preview.archiveHash || appended[0].added!==added.length
        : appended.length!==0 || after.importedAt!==before.importedAt) return uncertain();
    const {status: _status,...run}=preview.transactionRun;
    const accountKeys=evidence.scopeKeys.map(digest).sort();
    const receipts=updateTransactionReceipts(before.transactionRefreshes??[],{
        sourceKey:preview.sourceKey,evidenceHash:preview.evidenceHash,retrievedAt:collection.retrievedAt,accountKeys,run,
    });
    if (!isDeepStrictEqual(after.transactionRefreshes??[],receipts)
        || !isDeepStrictEqual(after.transactionGaps??[],receipts.filter(r=>r.run.reasons.length).map(r=>r.run))) return uncertain();
    if (added.length || !isDeepStrictEqual(before.transactionRefreshes??[],receipts)) {
        if (after.revision===before.revision) return uncertain();
    }
    return receipts.some(r=>r.sourceKey===preview.sourceKey) || added.length ? "verified" as const : "superseded" as const;
}
async function handoff(collection:TransactionCollection, transport:OwnerTransport, execute:boolean, expectedRevision?:string) {
    const before=await transport.read();
    if (expectedRevision!==undefined && expectedRevision!==before.revision)
        throw new Error("The reviewed revision has changed. Preview the current register.");
    const evidence=normalizeTransactionPages(collection);
    const preview=validatePreview(await transport.post({collection,apply:false}),collection,before,evidence);
    const {status,expected,received,added,alreadyRecorded,pending,excluded,reasons}=preview.transactionRun;
    const result={status,expected,received,added,alreadyRecorded,pending,excluded,reasons,revision:before.revision,recoveredUncertainApply:false};
    if (!execute) return {...result, stage:"preview" as const};
    let lost=false;
    if (!preview.alreadyImported) {
        try { await transport.post({collection,apply:true,expectedRevision:before.revision}); }
        catch { lost=true; } // Check durable state on every outcome, without reissuing a mutation.
    }
    const after=await transport.read();
    const stage=verifyReadback(before,after,preview,collection,evidence);
    return {...result,stage,revision:after.revision,recoveredUncertainApply:lost};
}
/** An existing native owner can hand its one retained collection to the same writer in a separate process. */
export async function handoffFinanceTransactions(collection:TransactionCollection,transport:OwnerTransport,expectedRevision?:string) {
    await checkWorker(transport);
    return handoff(collection,transport,expectedRevision!==undefined,expectedRevision);
}
/** Normal owner invocation. Its capture dependencies belong exclusively to the caller's current cycle. */
export async function runFinanceTransactionOwner(input:{
    query:Input[0]; linked:Input[1]; capture:Input[2]; options:Input[3]; transport:OwnerTransport;
    retainHandoff(collection:TransactionCollection):Promise<void>;
}) {
    await checkWorker(input.transport);
    const collection=await captureFinancesTransactions(input.query,input.linked,input.capture,input.options);
    try { await input.retainHandoff(collection); }
    catch { throw new Error("The selected transaction attempt could not be retained."); }
    return handoff(collection,input.transport,true);
}
