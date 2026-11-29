import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { FinanceState } from "./finance-model.js";

type SourceDigests = { linkedSourceSha256: string; archivedResponseSha256: string };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hashValue = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fail = (): never => { throw new Error("The private account review does not verify this Plaid label capture."); };
const proofSchema = "familyhub.plaid-label-account-proof.v1";

function captureFacts(state: FinanceState, collection: unknown) {
    if (!state.data || !collection || typeof collection !== "object") return fail();
    const value = collection as { itemId?:unknown; accounts?:unknown };
    if (typeof value.itemId !== "string" || !value.itemId || !Array.isArray(value.accounts) ||
        !value.accounts.length || value.accounts.length > 100) return fail();
    const registered = new Map(state.data.accounts.map(account => [account.id,account]));
    const seenSource = new Set<string>(), seenCanonical = new Set<string>();
    const accounts = value.accounts.map((entry: unknown) => {
        if (!entry || typeof entry !== "object") return fail();
        const row = entry as Record<string,unknown>;
        if (typeof row.sourceAccountId !== "string" || !row.sourceAccountId ||
            typeof row.accountId !== "string" || seenSource.has(row.sourceAccountId) || seenCanonical.has(row.accountId)) return fail();
        const account = registered.get(row.accountId);
        if (!account || !account.identity || row.identityFingerprint !== account.identity) return fail();
        seenSource.add(row.sourceAccountId);
        seenCanonical.add(row.accountId);
        return [row.sourceAccountId,account.id,account.identity,account.type,account.currency];
    });
    accounts.sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    return { accountCount: accounts.length, mappingSha256: digest([value.itemId,accounts]),
        captureSha256: digest(collection) };
}

/** The private operator calls this after independently verifying the original banking
 * evidence and the committed register bindings. No HTTP route creates or changes a proof. */
export function makePlaidLabelAccountProof(state: FinanceState, collection: unknown, evidence: SourceDigests) {
    if (!hashValue(evidence?.linkedSourceSha256) || !hashValue(evidence?.archivedResponseSha256) ||
        typeof state.revision !== "string" || !state.revision) return fail();
    return { schema: proofSchema, reviewedRevision: state.revision,
        linkedSourceSha256: evidence.linkedSourceSha256, archivedResponseSha256: evidence.archivedResponseSha256,
        ...captureFacts(state,collection) };
}

export function verifyPlaidLabelAccountProof(state: FinanceState, collection: unknown, proof: unknown): void {
    if (!proof || typeof proof !== "object") return fail();
    const record = proof as Record<string,unknown>, facts = captureFacts(state,collection);
    // A successful label update advances the ledger revision. The mapping stays valid
    // only for these exact account identities and this capture. The writer separately
    // checks the revision and preview token for each proposed mutation.
    if (record.schema !== proofSchema || typeof record.reviewedRevision !== "string" || !record.reviewedRevision ||
        !hashValue(record.linkedSourceSha256) || !hashValue(record.archivedResponseSha256) ||
        record.mappingSha256 !== facts.mappingSha256 || record.captureSha256 !== facts.captureSha256 ||
        record.accountCount !== facts.accountCount) fail();
}

export async function readPlaidLabelAccountProof(directory: string, state: FinanceState, collection: unknown): Promise<void> {
    let file;
    try {
        const root = await realpath(directory), expected = join(root,"plaid-label-account-proof.json");
        if (resolve(await realpath(expected)) !== resolve(expected)) return fail();
        file = await open(expected,"r");
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 4096) return fail();
        const bytes = Buffer.alloc(4097);
        const read = await file.read(bytes,0,bytes.length,0);
        if (read.bytesRead !== stat.size) return fail();
        verifyPlaidLabelAccountProof(state,collection,JSON.parse(bytes.toString("utf8",0,read.bytesRead)));
    } catch { fail(); }
    finally { await file?.close(); }
}
