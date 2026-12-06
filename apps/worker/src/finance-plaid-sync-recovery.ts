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
type Connection = Pick<PlaidTransactionSource,"itemId"|"accountIds"|"inventoryHash">;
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
    const scopeHash = sha(JSON.stringify([binding.mode,binding.sealSha256,connection.itemId,connection.inventoryHash??null,
        accounts.map(a=>[a.sourceAccountId,a.accountId,a.identityFingerprint,a.type,a.currency])]));
    return {accounts,scopeHash,aliases:new Map<string,string>(),baseline:null};
}

/** Only exact Item-scoped, already sealed IDs can teach a binding. Balances,
 * labels, masks, amount/date similarity and positional ordering never do. */
function overlapRows(state:FinanceState, sealed:ReadonlySet<string>, from:string, through:string) {
    return state.data!.transactions.filter(row=>sealed.has(row.accountId) && row.id.startsWith("plaid:") &&
        row.date>=from && row.date<=through);
}

type Posted = ReturnType<typeof overlapRows>;
function confirmRows(connection:Connection, expected:Posted, rows:Iterable<PlaidSyncRow>, binding:Map<string,string>) {
    const prior=new Map(expected.map(row=>[row.id,row]));
    const owners=new Map([...binding].map(([provider,account])=>[account,provider]));
    for (const row of rows) {
        if (row.pending) continue;
        const id=plaidSyncLedgerId(connection.itemId,row.transaction_id), saved=prior.get(id);
        if (!saved) continue; // Never use a fresh provider ID to establish a binding.
        if (saved.date!==row.date || saved.currency!==row.iso_currency_code ||
            saved.outflowCents!==Math.round(row.amount*100) || saved.status!=="posted" ||
            !connection.accountIds.includes(row.account_id) ||
            (binding.has(row.account_id) && binding.get(row.account_id)!==saved.accountId) ||
            (owners.has(saved.accountId) && owners.get(saved.accountId)!==row.account_id)) return fail();
        binding.set(row.account_id,saved.accountId);
        owners.set(saved.accountId,row.account_id);
        prior.delete(id);
    }
    if (prior.size) return fail();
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
    const recent=overlapRows(state,proof.accountIds,from,proof.through);
    const identified=new Map<string,string>();
    confirmRows(source,recent,read.rows.values(),identified);
    const archives=[...read.archives];
    const unmatched=[...proof.accountIds].filter(id=>![...identified.values()].includes(id));
    if(unmatched.length>4) return fail();
    // Dormant accounts may have no recent transactions. Look up only one known
    // booked date per missing account, never a second gap or an entire period.
    const anchors=new Map<string,Posted>();
    for(const id of unmatched) {
        const candidate=overlapRows(state,new Set([id]),proof.from,proof.through).sort((a,b)=>b.date.localeCompare(a.date))[0];
        if(!candidate || boundary-Date.parse(candidate.date)>90*day) return fail();
        const expected=anchors.get(candidate.date)??[];
        expected.push(candidate);
        anchors.set(candidate.date,expected);
    }
    for(const [date,expected] of anchors) {
        const evidence=await readPlaidRecoveryEvidence({from:date,through:date,coveredThrough:date,itemId:source.itemId,
            accountIds:source.accountIds,get:source.get});
        confirmRows(source,expected,evidence.rows.values(),identified);
        archives.push(...evidence.archives);
    }
    if(identified.size!==proof.accountIds.size || source.accountIds.some(id=>!identified.has(id))) return fail();
    const binding:RecoveryBinding={mode:"bounded-ledger-overlap-v1",sealSha256:proof.sealSha256,accounts:[...identified.entries()]};
    const bind=(rows:Iterable<PlaidSyncRow>)=>{
        const confirmed=new Map(identified);
        confirmRows(source,recent,rows,confirmed);
        return [...confirmed.entries()];
    };
    return {from,through:end,coveredThrough:proof.through,archives,bind,binding};
}
