import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readPlaidSyncBaseline } from "./contribution-plaid-proof.js";
import type { FinanceState } from "./finance-model.js";
import { readPlaidLabelAudit } from "./finance-plaid-id-index.js";
import { readPlaidLabelAccountProof } from "./finance-plaid-label-account-proof.js";
import { plaidAccountKey, plaidId } from "./finance-plaid-provider.js";

type Connection = { itemId: string; accountIds: readonly string[] };
export type PlaidSyncAccount = { sourceAccountId: string; accountId: string; identityFingerprint: string; type: string; currency: string };
type Fields = Record<string, unknown>;
const fail = (): never => { throw new Error("The private Plaid transaction scope or its original history could not be verified."); };
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const text = (v: unknown): v is string => typeof v === "string" && /\S/u.test(v) && v.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(v);
function fields(v: unknown): Fields {
    if (!v || typeof v !== "object" || Array.isArray(v)) return fail();
    return v as Fields;
}
function exactSelection(v: unknown, selected: ReadonlySet<string>) {
    return Array.isArray(v) && v.length === selected.size && new Set(v).size === v.length && v.every(id => selected.has(id));
}

// All callers choose fixed names or verified SHA-256 names. No HTTP payload supplies a file path.
async function privateBytes(root: string, relative: string, limit: number, expected?: string) {
    const path = join(root, relative);
    if (resolve(await realpath(path)) !== resolve(path)) return fail();
    const file = await open(path, "r");
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > limit) return fail();
        const bytes = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < bytes.length) {
            const n = await file.read(bytes, size, bytes.length - size, size);
            if (!n.bytesRead) break;
            size += n.bytesRead;
        }
        if (size !== stat.size) return fail();
        const result = bytes.subarray(0, size);
        if (expected && sha(result) !== expected) return fail();
        return result;
    } finally { await file.close(); }
}

async function reviewedAccounts(root: string, state: FinanceState, connection: Connection, review: Fields) {
    if (!plaidId(connection.itemId) || !Array.isArray(connection.accountIds) || !connection.accountIds.length ||
        connection.accountIds.length > 100 || !connection.accountIds.every(plaidId) || !state.data) return fail();
    const selected = new Set(connection.accountIds);
    const sources = new Map(connection.accountIds.map(id => [plaidAccountKey(connection.itemId, id), id]));
    const registered = new Map(state.data.accounts.map(a => [a.id, a]));
    if (selected.size !== connection.accountIds.length || registered.size !== state.data.accounts.length) return fail();
    let entries: Fields[];
    if (review.mode === "label-proof") {
        const bytes = await privateBytes(root, "finances/plaid-sync-label-capture.json", 20_000_000);
        const capture = fields(JSON.parse(bytes.toString("utf8")));
        if (capture.schema !== "familyhub.plaid-transaction-labels.v1" || capture.itemId !== connection.itemId || !Array.isArray(capture.accounts)) return fail();
        await readPlaidLabelAccountProof(join(root, "finances"), state, capture);
        entries = capture.accounts.map(v => {
            const a = fields(v);
            if (!plaidId(a.sourceAccountId) || !text(a.accountId)) return fail();
            const canonical = registered.get(a.accountId);
            if (!canonical || !text(canonical.identity) || canonical.identity !== a.identityFingerprint) return fail();
            return { sourceKey: plaidAccountKey(connection.itemId, a.sourceAccountId), accountId: a.accountId,
                identitySha256: sha(canonical.identity), type: canonical.type, currency: canonical.currency };
        });
    } else if (review.mode === "operator-reviewed" && hash(review.issuerEvidenceSha256) &&
        hash(review.mappingEvidenceSha256) && Array.isArray(review.accounts)) {
        // The local reviewer verifies the original issuer and bank/ledger identity crosswalk, including empty accounts.
        // A balance capture contains item/account keys but alone cannot attest the canonical account.
        entries = review.accounts.map(fields);
    } else return fail();
    if (entries.length !== selected.size) return fail();
    const used = new Set<string>();
    const accounts: PlaidSyncAccount[] = entries.map(entry => {
        if (!text(entry.sourceKey) || !text(entry.accountId)) return fail();
        const sourceAccountId = sources.get(entry.sourceKey), account = registered.get(entry.accountId);
        if (!sourceAccountId || !account || !text(account.identity) || !text(account.type) ||
            !/^[A-Z]{3}$/.test(account.currency) || sha(account.identity) !== entry.identitySha256 ||
            account.type !== entry.type || account.currency !== entry.currency || used.has(account.id)) return fail();
        sources.delete(entry.sourceKey);
        used.add(account.id);
        return { sourceAccountId, accountId: account.id, identityFingerprint: account.identity, type: account.type, currency: account.currency };
    });
    accounts.sort((a,b) => a.sourceAccountId < b.sourceAccountId ? -1 : a.sourceAccountId > b.sourceAccountId ? 1 : 0);
    return accounts;
}

// The label audit first checks its commit-linked archives and global alias uniqueness. A second
// pass supplies the Item/account namespace missing from its legacy, unqualified output map.
async function scopedAliases(root: string, state: FinanceState, itemId: string, accounts: PlaidSyncAccount[]) {
    const { auditLedgerByPlaid } = await readPlaidLabelAudit(join(root, "finances"), state);
    const aliases = new Map<string,string>();
    const bySource = new Map(accounts.map(a => [a.sourceAccountId, a]));
    const ledger = new Map(state.data?.transactions.map(row => [row.id, row]));
    for (const receipt of state.plaidLabelReviews ?? []) {
        if (!hash(receipt.archiveHash)) return fail();
        const bytes = await privateBytes(root, "finances/plaid-label-evidence/" + receipt.archiveHash + ".json", 20_000_000, receipt.archiveHash);
        const audit = JSON.parse(bytes.toString("utf8"));
        if (audit.collection.itemId !== itemId) continue;
        const original = new Map<string, Fields>();
        for (const page of audit.collection.pages) {
            if (page.response?.item?.item_id !== itemId || page.response.item.error != null) return fail();
            for (const row of page.response.transactions) {
                if (!text(row.transaction_id) || original.has(row.transaction_id)) return fail();
                original.set(row.transaction_id, fields(row));
            }
        }
        for (const {transactionId, ledgerId} of audit.reviewed) {
            const row = original.get(transactionId), target = ledger.get(ledgerId);
            if (!row || !target || row.pending !== false || !text(row.account_id) || auditLedgerByPlaid.get(transactionId) !== ledgerId) return fail();
            const binding = bySource.get(row.account_id);
            if (!binding) {
                if (accounts.some(a => a.accountId === target.accountId)) return fail();
                continue;
            }
            if (target.accountId !== binding.accountId || row.iso_currency_code !== binding.currency || target.currency !== binding.currency) return fail();
            aliases.set(transactionId, ledgerId);
        }
    }
    return aliases;
}

async function history(root: string, state: FinanceState, itemId: string, accounts: PlaidSyncAccount[], review: Fields, now: Date) {
    const proof = await readPlaidSyncBaseline(root, state, now);
    const bootstrap = fields(review.bootstrap);
    const source = new Map(accounts.map(a => [a.sourceAccountId, a]));
    if (!proof || bootstrap.sealSha256 !== proof.sealSha256 || proof.accountIds.size !== accounts.length ||
        accounts.some(a => !proof.accountIds.has(a.accountId)) || !Array.isArray(bootstrap.requests) ||
        bootstrap.requests.length !== proof.pageHashes.length || !proof.pageHashes.length || proof.pageHashes.length > 100 ||
        (review.mode === "operator-reviewed" && (review.issuerEvidenceSha256 !== proof.issuerEvidenceSha256 ||
            review.mappingEvidenceSha256 !== proof.mappingEvidenceSha256))) return fail();
    const ledger = new Map(state.data?.transactions.map(row => [row.id, row]));
    const unmatched = new Set([...ledger.values()].filter(row => proof.accountIds.has(row.accountId) && row.id.startsWith("plaid:")).map(row => row.id));
    const seen = new Set<string>(), requestIds = new Set<string>(), selected = new Set(source.keys());
    // A pre-existing authorisation can be removed after the new cursor is armed,
    // even if it predates the overlap. It is lifecycle evidence only.
    const pending: [string,string][] = [];
    let total: number | undefined, offset = 0, budget = 128_000_000;
    for (const [i, digest] of proof.pageHashes.entries()) {
        if (!hash(digest)) return fail();
        const request = fields(bootstrap.requests[i]), options = fields(request.options);
        if (Object.keys(request).some(key => !["start_date", "end_date", "options"].includes(key)) ||
            Object.keys(options).some(key => !["account_ids", "offset", "count", "include_original_description"].includes(key)) ||
            request.start_date !== proof.from || request.end_date !== proof.through || !exactSelection(options.account_ids, selected) ||
            (options.offset ?? 0) !== offset || options.include_original_description !== true) return fail();
        const count = options.count === undefined ? 100 : options.count;
        if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || count > 500) return fail();
        const bytes = await privateBytes(root, "finances/plaid-sync-history/" + digest + ".json", Math.min(20_000_000,budget),digest);
        budget -= bytes.length;
        const page = fields(JSON.parse(bytes.toString("utf8"))), item = fields(page.item);
        if (item.item_id !== itemId || item.error != null || page.error_code != null ||
            !text(page.request_id) || requestIds.has(page.request_id) || !Array.isArray(page.accounts) ||
            !exactSelection(page.accounts.map(v => fields(v).account_id), selected)) return fail();
        requestIds.add(page.request_id);
        const n = page.total_transactions;
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > 30_000 ||
            (total !== undefined && (n !== total || offset >= n)) || !Array.isArray(page.transactions) ||
            page.transactions.length !== Math.min(count, n - offset)) return fail();
        total = n;
        for (const [j, value] of page.transactions.entries()) {
            const row = fields(value);
            if (!text(row.transaction_id) || seen.has(row.transaction_id) || !text(row.account_id)) return fail();
            const account = source.get(row.account_id);
            if (!account || row.iso_currency_code !== account.currency || typeof row.pending !== "boolean" ||
                typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
                !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0,10) !== row.date ||
                row.date < proof.from || row.date > proof.through || typeof row.amount !== "number" || !Number.isFinite(row.amount) ||
                !Number.isSafeInteger(Math.round(row.amount * 100)) || Math.abs(row.amount * 100 - Math.round(row.amount * 100)) > 0.000001) return fail();
            seen.add(row.transaction_id);
            if (row.pending) {
                pending.push([row.transaction_id,account.accountId]);
                continue;
            }
            const id = "plaid:" + sha(JSON.stringify(["plaid","transactions",itemId,row.transaction_id]));
            const saved = ledger.get(id), cents = Math.round(row.amount * 100);
            const label = typeof row.original_description === "string" && row.original_description.trim() ? row.original_description : row.name;
            if (!unmatched.delete(id) || !saved || saved.accountId !== account.accountId || saved.date !== row.date || saved.description !== label ||
                saved.currency !== account.currency || !Number.isSafeInteger(saved.outflowCents) ||
                saved.outflowCents !== cents ||
                saved.sources.length !== 1 || saved.sources[0].sha256 !== digest || saved.sources[0].page !== i+1 ||
                saved.sources[0].record !== j+1) return fail();
        }
        offset += page.transactions.length;
    }
    if (offset !== total || unmatched.size !== 0) return fail();
    return {from:proof.from, through:proof.through, pending};
}

/** Read-only. The selected Item comes from the existing vault. The private scope review and historical
 * request records are installed out of band from independently reviewed originals, never generated by the API. */
export async function readPlaidSyncScope(directory: string, state: FinanceState, connection: Connection, now: Date, bootstrap: boolean) {
    try {
        const root = await realpath(directory);
        const bytes = await privateBytes(root,"finances/plaid-sync-scope.json",1_000_000);
        const review = fields(JSON.parse(bytes.toString("utf8")));
        if (review.schema !== "familyhub.plaid-sync-scope.v1") return fail();
        const accounts = await reviewedAccounts(root,state,connection,review);
        const scopeHash = sha(JSON.stringify(["familyhub.plaid-sync-scope.v1",connection.itemId,
            accounts.map(a => [a.sourceAccountId,a.accountId,a.identityFingerprint,a.type,a.currency])]));
        const aliases = await scopedAliases(root,state,connection.itemId,accounts);
        const baseline = bootstrap ? await history(root,state,connection.itemId,accounts,review,now) : null;
        return {accounts,scopeHash,aliases,baseline};
    } catch { return fail(); }
}
