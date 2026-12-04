import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FinanceTransaction } from "./finance-model.js";
import { FinanceConflict } from "./finance-changes.js";
import type { PlaidSyncContributionProof } from "./finance-plaid-sync-proof.js";
import { validateFinanceState } from "./finance-validation.js";
import { loadPrivate, savePrivate } from "./private-store.js";

/** Server-owned input produced by the completed provider read and verified mapping. Never an HTTP body. */
export type PlaidSyncManifest = {
    schema: "familyhub.plaid-sync-manifest.v1";
    previousHead: string | null;
    baseRevision: string;
    scopeHash: string;
    cursor: string;
    evidence: unknown;
    facts: PlaidSyncContributionProof | null;
};
export type PlaidSyncCommit = {
    expectedRevision: string;
    previousHead: string | null;
    manifest: PlaidSyncManifest;
    transactions: FinanceTransaction[];
};
type ArchivedCommit = { manifest: PlaidSyncManifest; transactionsHash: string };
export type PlaidSyncKeyStore = {
    read: (path: string) => Promise<unknown>;
    write: (path: string, value: unknown) => Promise<void>;
};
const windowsKeys: PlaidSyncKeyStore = { read: loadPrivate, write: savePrivate };
const maxBytes = 32 * 1024 * 1024;
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const invalid = () => new Error("Invalid private Plaid transaction checkpoint.");
const changed = () => new FinanceConflict("Finances changed. Prepare a fresh transaction sync preview.");
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

function canonical(value: unknown): string {
    // Only strict JSON goes into the digest. Reject non-finite/undefined values rather than
    // letting JSON silently change them, and sort object keys at every nesting level.
    const encode = (v: unknown, depth: number): string => {
        if (depth > 64) throw invalid();
        if (v === null || typeof v === "boolean" || typeof v === "string" ||
            (typeof v === "number" && Number.isFinite(v))) return JSON.stringify(v);
        if (Array.isArray(v)) {
            const members: string[] = [];
            for (const item of v) members.push(encode(item, depth + 1));
            return "[" + members.join(",") + "]";
        }
        if (!v || typeof v !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(v))) throw invalid();
        const fields = Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
        return "{" + fields.map(([k, item]) => JSON.stringify(k) + ":" + encode(item, depth + 1)).join(",") + "}";
    };
    const result = encode(value, 0);
    if (Buffer.byteLength(result) > maxBytes) throw invalid();
    return result;
}

function validManifest(m: PlaidSyncManifest): void {
    if (!m || Object.keys(m).sort().join(",") !== "baseRevision,cursor,evidence,facts,previousHead,schema,scopeHash" ||
        m.schema !== "familyhub.plaid-sync-manifest.v1" ||
        (m.previousHead !== null && !digest(m.previousHead)) || !digest(m.scopeHash) ||
        typeof m.baseRevision !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(m.baseRevision) ||
        typeof m.cursor !== "string" || !m.cursor.trim() || m.cursor.length > 8192 ||
        m.cursor === "now" || /[\x00-\x1f\x7f]/.test(m.cursor) ||
        !m.evidence || typeof m.evidence !== "object" || Array.isArray(m.evidence) ||
        (m.facts !== null && (typeof m.facts !== "object" || Array.isArray(m.facts)))) throw invalid();
}

function recordFor(input: PlaidSyncCommit): ArchivedCommit {
    validManifest(input.manifest);
    if (input.manifest.previousHead !== input.previousHead || input.manifest.baseRevision !== input.expectedRevision ||
        !Array.isArray(input.transactions) || input.transactions.length > 50000) throw invalid();
    return { manifest: input.manifest, transactionsHash: sha(canonical(input.transactions)) };
}

export function plaidSyncPreviewToken(input: PlaidSyncCommit): string {
    return sha(canonical(recordFor(input)));
}

async function removeTemporary(path: string): Promise<void> {
    await unlink(path).catch(error => { if (code(error) !== "ENOENT") throw error; });
}

async function syncDirectory(directory: string): Promise<void> {
    // Windows does not expose directory fsync through Node. NTFS rename is the worker's
    // normal atomic switch; on POSIX also flush the directory before publishing the pointer.
    if (process.platform === "win32") return;
    const directoryFile = await open(directory, "r");
    try { await directoryFile.sync(); } finally { await directoryFile.close(); }
}

async function prepareFile(path: string, bytes: Buffer | string): Promise<void> {
    const file = await open(path, "wx", 0o600);
    try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}

async function publishImmutable(directory: string, path: string, contents: Buffer | string): Promise<void> {
    const tmp = join(directory, randomUUID() + ".tmp");
    try {
        await prepareFile(tmp, contents);
        // link is atomic and refuses to replace a file, including on a restart after a crash.
        try { await link(tmp, path); } catch (error) { if (code(error) !== "EEXIST") throw error; }
        await syncDirectory(directory);
    } finally { await removeTemporary(tmp); }
}

async function archiveKey(directory: string, store: PlaidSyncKeyStore, create: boolean): Promise<Buffer> {
    const path = join(directory, "key.dpapi");
    try { await stat(path); }
    catch (error) {
        if (code(error) !== "ENOENT" || !create) throw invalid();
        const tmp = join(directory, randomUUID() + ".dpapi");
        try {
            // Protect only a small randomly generated key with the current user's DPAPI.
            // PowerShell SecureString is size-limited; the authenticated payload may contain many facts.
            await store.write(tmp, randomBytes(32).toString("base64"));
            const file = await open(tmp, "r+");
            try { await file.sync(); } finally { await file.close(); }
            try { await link(tmp, path); } catch (error) { if (code(error) !== "EEXIST") throw error; }
            await syncDirectory(directory);
        } finally { await removeTemporary(tmp); }
    }
    const meta = await stat(path);
    if (!meta.isFile() || meta.size > 16384) throw invalid();
    const key = await store.read(path);
    if (typeof key !== "string" || !/^[a-zA-Z0-9+/]{43}=$/.test(key)) throw invalid();
    const decoded = Buffer.from(key, "base64");
    if (decoded.length !== 32 || decoded.toString("base64") !== key) throw invalid();
    return decoded;
}

const aad = (head: string) => Buffer.from("familyhub.plaid-sync.v1:" + head);
async function readRecord(directory: string, head: string, key: Buffer): Promise<ArchivedCommit> {
    if (!digest(head)) throw invalid();
    const path = join(directory, head + ".enc");
    const meta = await stat(path);
    if (!meta.isFile() || meta.size < 29 || meta.size > maxBytes + 28) throw invalid();
    const bytes = await readFile(path);
    if (bytes.length !== meta.size) throw invalid();
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(aad(head));
    decipher.setAuthTag(bytes.subarray(12, 28));
    let plain: Buffer;
    try { plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]); }
    catch { throw invalid(); }
    if (sha(plain) !== head) throw invalid();
    const stored = JSON.parse(plain.toString("utf8")) as ArchivedCommit;
    if (!stored || Object.keys(stored).sort().join(",") !== "manifest,transactionsHash" || !digest(stored.transactionsHash)) throw invalid();
    validManifest(stored.manifest);
    return stored;
}

/** Resolve only the exact content named by the ledger; unreferenced files are never admitted. */
export async function readPlaidSyncManifest(financeDirectory: string, headHash: string,
    keyStore: PlaidSyncKeyStore = windowsKeys): Promise<PlaidSyncManifest> {
    if (!digest(headHash)) throw invalid();
    const directory = join(financeDirectory, "plaid-transaction-sync");
    const key = await archiveKey(directory, keyStore, false);
    try { return (await readRecord(directory, headHash, key)).manifest; }
    finally { key.fill(0); }
}

/** Invoked only inside the existing finance writer queue. */
export async function persistPlaidSync(financeDirectory: string, input: PlaidSyncCommit,
    keyStore: PlaidSyncKeyStore = windowsKeys) {
    const record = recordFor(input);
    const plain = canonical(record);
    const headHash = sha(plain);
    const path = join(financeDirectory, "ledger.json");
    const original = await readFile(path);
    const current = validateFinanceState(JSON.parse(original.toString("utf8")));
    if (!current.data) throw invalid();
    const directory = join(financeDirectory, "plaid-transaction-sync");
    if (current.plaidSyncHead === headHash) {
        // A lost reply is resolved without regressing intervening decisions or balance writes.
        // A different transaction set, even at the same head, requires a new preview.
        await readPlaidSyncManifest(financeDirectory, headHash, keyStore);
        if (sha(canonical(current.data.transactions)) !== record.transactionsHash) throw changed();
        return { revision: current.revision, headHash, alreadyApplied: true };
    }
    if (current.revision !== input.expectedRevision || (current.plaidSyncHead ?? null) !== input.previousHead) throw changed();
    if (current.plaidSyncHead) {
        const previous = await readPlaidSyncManifest(financeDirectory, current.plaidSyncHead, keyStore);
        if (previous.scopeHash !== input.manifest.scopeHash) throw changed();
    }
    const next = validateFinanceState({ ...current, revision: randomUUID(), plaidSyncHead: headHash,
        data: { ...current.data, transactions: input.transactions } });
    // Protect any pre-operation-format decisions as well as the modern audit operations
    // validated by validateFinanceState. A correction cannot orphan a reviewed record.
    const nextIds = new Set(input.transactions.map(t => t.id));
    const removed = new Set(current.data.transactions.filter(t => !nextIds.has(t.id)).map(t => t.id));
    if (current.decisionHistory.some(event => removed.has(event.id))) throw changed();
    const backup = join(financeDirectory, "before-" + current.revision + ".json");
    await publishImmutable(financeDirectory, backup, original);
    if (!(await readFile(backup)).equals(original)) throw new Error("Could not verify the pre-sync finance backup.");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const key = await archiveKey(directory, keyStore, !current.plaidSyncHead);
    try {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(aad(headHash));
        const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
        await publishImmutable(directory, join(directory, headHash + ".enc"), Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
        await readRecord(directory, headHash, key);
        const bytes = Buffer.from(JSON.stringify(next));
        const temporary = path + "." + randomUUID() + ".tmp";
        try {
            await prepareFile(temporary, bytes);
            if (!(await readFile(path)).equals(original)) throw changed();
            await rename(temporary, path);
            await syncDirectory(financeDirectory);
        } finally { await removeTemporary(temporary); }
        const readback = await readFile(path);
        if (!readback.equals(bytes) || validateFinanceState(JSON.parse(readback.toString("utf8"))).plaidSyncHead !== headHash)
            throw new Error("Transaction sync readback is uncertain. Read the register before retrying.");
        await readRecord(directory, headHash, key);
        return { revision: next.revision, headHash, alreadyApplied: false };
    } finally { key.fill(0); }
}
