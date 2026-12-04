import {createHash} from "node:crypto";
import {readPlaidSyncBaseline} from "./contribution-plaid-proof.js";
import {plaidSyncLedgerId} from "./finance-plaid-sync-project.js";
import {readPlaidRecoveryEvidence, type PlaidSyncRow} from "./finance-plaid-sync-pages.js";
import type {PlaidTransactionSource} from "./finance-plaid-provider.js";
import type {FinanceState} from "./finance-model.js";
import type {PlaidSyncAccount} from "./finance-plaid-sync-scope.js";

const fail = (): never => {throw new Error("PLAID_RECOVERY_EVIDENCE_UNVERIFIED");};
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const day = 86400000;
type Connection = Pick<PlaidTransactionSource,"itemId"|"accountIds">;
export type RecoveryBinding = {
    mode:"bounded-ledger-overlap-v1"; sealSha256:string; accounts:[string,string][];
};

export function recoveryScope(state:FinanceState, connection:Connection, binding:RecoveryBinding) {
    if (binding.mode!=="bounded-ledger-overlap-v1" || !/^[a-f0-9]{64}$/.test(binding.sealSha256) ||
        !state.data || !Array.isArray(binding.accounts) || !binding.accounts.length ||
        binding.accounts.length!==connection.accountIds.length) return fail();
    const selected = new Set(connection.accountIds), used = new Set<string>();
    const accounts:PlaidSyncAccount[] = binding.accounts.map(([sourceAccountId,accountId])=>{
        const a = state.data!.accounts.find(a=>a.id===accountId);
        if (!selected.delete(sourceAccountId) || used.has(accountId) || !a?.identity || !a.type || !/^[A-Z]{3}$/.test(a.currency)) return fail();
        used.add(accountId);
        return {sourceAccountId,accountId,identityFingerprint:a.identity,type:a.type,currency:a.currency};
    }).sort((a,b)=>a.sourceAccountId<b.sourceAccountId?-1:a.sourceAccountId>b.sourceAccountId?1:0);
    if (selected.size) return fail();
    const scopeHash = sha(JSON.stringify([binding.mode,binding.sealSha256,connection.itemId,
        accounts.map(a=>[a.sourceAccountId,a.accountId,a.identityFingerprint,a.type,a.currency])]));
    return {accounts,scopeHash,aliases:new Map<string,string>(),baseline:null};
}

/** Only exact Item-scoped, already sealed IDs can teach a binding. Balances,
 * labels, masks, amount/date similarity and positional ordering never do. */
export function corroborateRecoveryOverlap(state:FinanceState, connection:Connection, sealedAccounts:ReadonlySet<string>,
    coveredThrough:string, from:string, rows:Iterable<PlaidSyncRow>) {
    if (!state.data || state.plaidLabelReviews?.length || sealedAccounts.size!==connection.accountIds.length) return fail();
    const prior = new Map(state.data.transactions.filter(row=>sealedAccounts.has(row.accountId) && row.id.startsWith("plaid:") &&
        row.date>=from && row.date<=coveredThrough).map(row=>[row.id,row]));
    const binding = new Map<string,string>();
    const owners = new Map<string,string>();
    for (const row of rows) {
        if (row.pending || row.date>coveredThrough) continue;
        const id = plaidSyncLedgerId(connection.itemId,row.transaction_id), saved = prior.get(id);
        if (!saved) continue; // a late posting in the overlap is admissible, but never evidence for mapping
        if (saved.date!==row.date || saved.currency!==row.iso_currency_code ||
            saved.outflowCents!==Math.round(row.amount*100) || saved.status!=="posted" ||
            (binding.has(row.account_id) && binding.get(row.account_id)!==saved.accountId) ||
            (owners.has(saved.accountId) && owners.get(saved.accountId)!==row.account_id)) return fail();
        binding.set(row.account_id,saved.accountId);
        owners.set(saved.accountId,row.account_id);
        prior.delete(id);
    }
    if (prior.size || binding.size!==sealedAccounts.size || connection.accountIds.some(id=>!binding.has(id))) return fail();
    return [...binding.entries()];
}

export async function getBoundedRecovery(root:string,state:FinanceState,source:PlaidTransactionSource,now:Date) {
    const proof=await readPlaidSyncBaseline(root,state,now);
    if(!proof || state.plaidLabelReviews?.length || proof.accountIds.size!==source.accountIds.length) return fail();
    const end=now.toISOString().slice(0,10), boundary=Date.parse(proof.through), endMs=Date.parse(end);
    const start=Math.max(Date.parse(proof.from),boundary-13*day,endMs-30*day);
    if(!Number.isFinite(start) || start>boundary || boundary>endMs) return fail();
    const from=new Date(start).toISOString().slice(0,10);
    // Without a reviewed alias we cannot rule out a duplicate of a non-native
    // booked row in these same accounts and dates.
    if (state.data?.transactions.some(row=>proof.accountIds.has(row.accountId) &&
        row.date>=from && row.date<=end && !row.id.startsWith("plaid:"))) return fail();
    const read=await readPlaidRecoveryEvidence({from,through:end,coveredThrough:proof.through,itemId:source.itemId,
        accountIds:source.accountIds,get:source.get});
    const bind=(rows:Iterable<PlaidSyncRow>)=>corroborateRecoveryOverlap(state,source,proof.accountIds,proof.through,from,rows);
    const binding:RecoveryBinding={mode:"bounded-ledger-overlap-v1",sealSha256:proof.sealSha256,accounts:bind(read.rows.values())};
    return {from,through:end,coveredThrough:proof.through,archives:read.archives,rows:read.rows,bind,binding};
}
