import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FinanceState } from "./finance-model.js";
import { readFinanceRegisterBindings } from "./finance-register-bindings.js";
import { sourceExpenseKey } from "./finance-source-expenses-store.js";
import { financeTimestamp } from "./finance-observations.js";
import { plaidLabelFacts, type PlaidBankEvidence, type PlaidIntakeCounts } from "./finance-plaid-intake.js";
import { readVerifiedStatementOriginals, statementCandidate } from "./finance-plaid-label-statements.js";

const unavailable = () => new Error("Transaction evidence is incomplete or inconsistent.");
const id = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 512;
const text = (v: unknown) => typeof v === "string" && v.trim() && v.length <= 2000 ? v : null;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Native register bindings and immutable bank evidence are the only positive corroboration.
 * The separate private label audit may veto a conflict or stale observation, never create a match. */
export async function readPlaidIntakeIndex(directory: string, state: FinanceState, accounts: ReadonlySet<string>) {

    const byOriginal = new Map<string,string>();
    const evidenceByFacts = new Map<string,PlaidBankEvidence[]>(), opaque = new Map<string,Set<string>>();
    const ledger = new Map(state.data?.transactions.filter(t => accounts.has(t.accountId)).map(t => [t.id,t]));
    const verifiedKeys = new Map<string,string>();
    const statements: NonNullable<ReturnType<typeof statementCandidate>>[] = [];
    const proof = await readFinanceRegisterBindings(directory,state,(bundle, bindings) => {
        for (const page of bundle.pluginEvidence.pages) {
            for (const row of page.result.items) {
                if (row.pending !== false) continue;
                const account = bindings.accounts[sourceExpenseKey("account",row.item_id,row.account_id)];
                if (!account || !accounts.has(account)) continue;
                if (!id(row.transaction_id) || typeof row.amount !== "number" || !Number.isFinite(row.amount)) throw unavailable();
                const sourceId = sourceExpenseKey("transaction",row.item_id,row.transaction_id,row.account_id);
                const ledgerId = bindings.transactions[sourceId] ?? null;
                if (ledgerId !== null) {
                    if (!ledger.has(ledgerId) || (byOriginal.has(row.transaction_id) && byOriginal.get(row.transaction_id) !== ledgerId)) throw unavailable();
                    byOriginal.set(row.transaction_id,ledgerId); verifiedKeys.set(sourceId,ledgerId);
                }
                const cents=Math.round(row.amount*100);
                if (!Number.isSafeInteger(cents) || Math.abs(row.amount*100-cents)>0.000001) throw unavailable();
                const facts=plaidLabelFacts(account,row.date,row.iso_currency_code,cents);
                const evidence: PlaidBankEvidence = {sourceId, ledgerId, originalDescription:text(row.original_description),
                    bankReference:text(row.payment_meta?.reference_number)};
                const seen=opaque.get(facts) ?? new Set<string>(), signature=JSON.stringify(evidence);
                if (!seen.has(signature)) {
                    seen.add(signature); opaque.set(facts,seen);
                    const rows=evidenceByFacts.get(facts) ?? []; rows.push(evidence); evidenceByFacts.set(facts,rows);
                }
            }
        }
    }, bundle => {
        if (bundle.schema !== "familyhub.td.preparation.v1" || bundle.pluginFeedEvidence || !Array.isArray(bundle.bankActivities)) return;
        for (const row of bundle.bankActivities) {
            if (!row || !accounts.has(row.accountId)) continue;
            const candidate=statementCandidate(row,ledger.get(row.id));
            if (candidate) statements.push(candidate);
        }
    });
    if (proof.unavailableArchiveCount || [...verifiedKeys].some(([key,id]) => proof.bindings.transactions[key] !== id)) throw unavailable();
    const statementOriginals = await readVerifiedStatementOriginals(directory,statements);
    return {byOriginal,evidenceByFacts,statementOriginals,...await readPlaidLabelAudit(directory,state)};
}

/** Commit-linked aliases are consumed by future normal writers. No historical Finances binding is replaced. */
export async function readPlaidLabelAudit(directory:string, state:FinanceState) {
    const latestLabelAt = new Map<string,number>(), plaidByLedger = new Map<string,string>(), auditLedgerByPlaid = new Map<string,string>();
    const reviewsByEvidence = new Map<string,PlaidIntakeCounts>();
    const ledger = new Set(state.data?.transactions.map(t=>t.id));
    if (state.plaidLabelReviews?.length) {
        const root=await realpath(directory), store=await realpath(join(root,"plaid-label-evidence"));
        if (resolve(store)!==resolve(join(root,"plaid-label-evidence"))) throw unavailable();
        let total=0;
        for (const receipt of state.plaidLabelReviews) {
            const expected=join(store,receipt.archiveHash+".json"), path=await realpath(expected);
            if (dirname(path)!==store || resolve(path)!==resolve(expected)) throw unavailable();
            const file=await stat(path);
            if (!file.isFile() || file.size>20_000_000 || (total+=file.size)>128_000_000) throw unavailable();
            const bytes=await readFile(path); if (bytes.length!==file.size || sha(bytes)!==receipt.archiveHash) throw unavailable();
            const audit=JSON.parse(bytes.toString("utf8"));
            if (audit.schema!=="familyhub.plaid-label-review.v1" || !Array.isArray(audit.reviewed) ||
                createHash("sha256").update(JSON.stringify(audit.collection)).digest("hex")!==receipt.evidenceHash) throw unavailable();
            const at=Date.parse(financeTimestamp(audit.collection.retrievedAt));
            const fields = ["received","pending","matched","relabelled","unchanged","added","missing","collisions","insufficient",
                "conflicts","aliasesAdded","aliasesAlreadyPresent","aliasesSkipped"] as const;
            if (!audit.counts || fields.some(k=>!Number.isSafeInteger(audit.counts[k]) || audit.counts[k]<0) ||
                audit.counts.added!==0 || audit.counts.matched!==audit.reviewed.length ||
                audit.counts.matched!==audit.counts.aliasesAdded+audit.counts.aliasesAlreadyPresent) throw unavailable();
            const counts=Object.fromEntries(fields.map(k=>[k,audit.counts[k]])) as PlaidIntakeCounts;
            reviewsByEvidence.set(receipt.evidenceHash,counts);
            const posted=new Set<string>(), reviewedLedger=new Set<string>();
            for (const page of audit.collection.pages) for (const row of page.response.transactions)
                if (row.pending===false) posted.add(row.transaction_id);
            for (const {transactionId,ledgerId} of audit.reviewed) {
                if (!id(transactionId)||!id(ledgerId)||!posted.delete(transactionId)||reviewedLedger.has(ledgerId)) throw unavailable();
                reviewedLedger.add(ledgerId);
                if (auditLedgerByPlaid.has(transactionId) && auditLedgerByPlaid.get(transactionId)!==ledgerId) throw unavailable();
                auditLedgerByPlaid.set(transactionId,ledgerId);
                if (!ledger.has(ledgerId)) throw unavailable();
                if (plaidByLedger.has(ledgerId) && plaidByLedger.get(ledgerId)!==transactionId) throw unavailable();
                plaidByLedger.set(ledgerId,transactionId);
                latestLabelAt.set(ledgerId, Math.max(latestLabelAt.get(ledgerId) ?? -Infinity, at));
            }
        }
    }
    return {latestLabelAt,plaidByLedger,auditLedgerByPlaid,reviewsByEvidence};
}
