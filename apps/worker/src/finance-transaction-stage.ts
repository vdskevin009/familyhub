import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CaptureFailure, type CaptureDependencies, type captureFinancesTransactions } from "./finances-transaction-capture.js";
import { normalizeTransactionPages, transactionPageCycle, type TransactionCollection } from "./finance-transaction-pages.js";

type Json = Record<string, any>;
type Linked = Parameters<typeof captureFinancesTransactions>[1];
type Request = Parameters<CaptureDependencies["query"]>[0];
type Transport = Pick<CaptureDependencies, "materialize" | "trace" | "now"> & {
    queryNative(args: {queries: [Json]}, signal: AbortSignal): Promise<unknown>;
};
type RecordOnDisk = {
    directory: string; request: Request; responseHash?: string; receivedAt?: string; stamp?: string;
    transferHash?: string; exportHash?: string;
};
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const reject = (): never => { throw new CaptureFailure("invalid-evidence"); };
const archiveFailure = (): never => { throw new CaptureFailure("archive"); };

function jsonBytes(value: unknown) {
    const json = JSON.stringify(value);
    if (!json || Buffer.byteLength(json) > 20_000_000 || !isDeepStrictEqual(value, JSON.parse(json))) return reject();
    return Buffer.from(json);
}
/** Atomic publication by the sole owner of a new cycle. The reservation also excludes reentrant callbacks. */
async function publish(directory: string, name: string, bytes: Buffer) {
    const temporary = join(directory, "." + randomUUID() + ".tmp"), path = join(directory, name);
    const reservation = join(directory, "." + name + ".reserved");
    await mkdir(reservation, {mode:0o700});
    try {
        try { await lstat(path); return archiveFailure(); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        const file = await open(temporary, "wx", 0o600);
        try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
        await rename(temporary, path);
        if (!(await readFile(path)).equals(bytes)) return archiveFailure();
    } finally {
        await rm(temporary, {force:true});
        await rmdir(reservation);
    }
}
async function newStage(directory: string) {
    if (!isAbsolute(directory)) return archiveFailure();
    const parent = await realpath(dirname(directory));
    for (let current = parent; ; current = dirname(current)) {
        try { await lstat(join(current, ".git")); return archiveFailure(); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        if (dirname(current) === current) break;
    }
    const path = join(parent, basename(directory));
    await mkdir(path, {mode: 0o700});
    return path;
}
function envelope(value: unknown): value is Json {
    return object(value) && Array.isArray(value.content) && (value.isError === undefined || value.isError === false)
        && object(value.structuredContent) && value.structuredContent.is_error !== true && value.structuredContent.isError !== true;
}
function nativeResult(raw: unknown): Json {
    const results = envelope(raw) && raw.structuredContent.results;
    if (!Array.isArray(results) || results.length !== 1) throw new CaptureFailure("source");
    const only = results[0];
    if (!object(only) || only.index !== 0 || only.query_type !== "transactions" || only.is_error !== false ||
        only.isError === true || !object(only.result) || only.result.is_error === true || only.result.isError === true)
        throw new CaptureFailure("source");
    return only.result;
}

/** A new exclusive cycle directory under an existing private parent. Never discovers a source or opens a connection. */
export async function openNativeTransactionStage(directory: string, linked: Linked, transports: Transport) {
    let source: Linked, linkedBytes: Buffer;
    try { linkedBytes = jsonBytes(linked); source = JSON.parse(linkedBytes.toString("utf8")); }
    catch { return reject(); }
    let root: string;
    try { root = await newStage(directory); await publish(root, "linked.json", linkedBytes); }
    catch { return archiveFailure(); }
    if (!envelope(source.rawLinkedAccounts)) return reject();
    const cycleId = transactionPageCycle(source);
    const attempts = new Map<number, RecordOnDisk[]>();
    const selections: {attempt: number; page: number}[] = [];
    let awaiting: RecordOnDisk | null = null, pendingExport: RecordOnDisk | null = null;
    let busy = false, poisoned = false, closed = false;
    async function storage<T>(fn: () => Promise<T>) {
        if (poisoned || closed) return archiveFailure();
        try { return await fn(); } catch { poisoned = true; return archiveFailure(); }
    }
    function matching(request: Request) {
        const record = attempts.get(request.attempt)?.[request.page - 1];
        if (!record || !isDeepStrictEqual(record.request, request)) return reject();
        return record;
    }
    async function readResult(record: RecordOnDisk) {
        const bytes = await readFile(join(record.directory, "response.json"));
        if (sha(bytes) !== record.responseHash) return archiveFailure();
        return nativeResult(JSON.parse(bytes.toString("utf8")));
    }
    const capture: CaptureDependencies = {
        now: transports.now,
        trace(event) {
            if (event.stage === "import-handoff") selections.push({attempt:event.attempt, page:event.page});
            transports.trace?.(event);
        },
        async query(request, signal) {
            if (poisoned || closed) return archiveFailure();
            if (awaiting || pendingExport || busy || selections.length || request.cycleId !== cycleId ||
                ![1, 2].includes(request.attempt) || !Number.isSafeInteger(request.page) || request.page < 1 ||
                request.page !== (attempts.get(request.attempt)?.length ?? 0) + 1 ||
                request.attempt < attempts.size || request.attempt > attempts.size + 1) return reject();
            busy = true;
            try {
                const args: {queries: [Json]} = {queries:[structuredClone(request.query)]};
                const record = await storage(async () => {
                    const attemptPath = join(root, "attempt-" + request.attempt);
                    if (!attempts.has(request.attempt)) {
                        await mkdir(attemptPath, {mode:0o700});
                        attempts.set(request.attempt, []);
                    }
                    const pagePath = join(attemptPath, "page-" + request.page);
                    await mkdir(pagePath, {mode:0o700});
                    await publish(pagePath, "request.json", jsonBytes({request, arguments:args}));
                    const record: RecordOnDisk = {directory:pagePath, request:structuredClone(request)};
                    attempts.get(request.attempt)!.push(record);
                    return record;
                });
                let raw: unknown;
                try { raw = await transports.queryNative(structuredClone(args), signal); }
                catch (error) {
                    await storage(() => publish(record.directory, "transport-failure.json", jsonBytes({responseReceived:false})));
                    if (error instanceof CaptureFailure && error.step === "archive") { poisoned = true; return archiveFailure(); }
                    if (error instanceof CaptureFailure) throw error;
                    throw new CaptureFailure(signal.aborted ? "budget" : "source");
                }
                // Keep every returned native envelope, including explicit MCP errors, before inspecting it.
                const bytes = await storage(async () => {
                    record.receivedAt = new Date((transports.now ?? Date.now)()).toISOString();
                    const bytes = jsonBytes(raw);
                    await publish(record.directory, "response.json", bytes);
                    await publish(record.directory, "response-receipt.json", jsonBytes({receivedAt:record.receivedAt, sha256:sha(bytes)}));
                    return bytes;
                });
                record.responseHash = sha(bytes);
                const result = nativeResult(JSON.parse(bytes.toString("utf8")));
                awaiting = record;
                return result;
            } finally { busy = false; }
        },
        async retain(page) {
            const record = matching(page.request);
            if (awaiting !== record) return reject();
            await storage(async () => {
                if (!isDeepStrictEqual(await readResult(record), page.result)) return archiveFailure();
                await publish(record.directory, "page.json", jsonBytes({retrievedAt:page.retrievedAt, responseSha256:record.responseHash}));
            });
            record.stamp = page.retrievedAt;
            awaiting = null;
        },
        async materialize(reference, request, signal) {
            const record = matching(request);
            if (busy || pendingExport || record.transferHash) return reject();
            busy = true;
            try {
                const result = await storage(() => readResult(record));
                if (!record.stamp || reference.fileId !== result.file_id || reference.fileName !== result.file_name) return reject();
                let file;
                try { file = await transports.materialize({...reference}, structuredClone(request), signal); }
                catch (error) {
                    if (error instanceof CaptureFailure && error.step === "archive") { poisoned = true; return archiveFailure(); }
                    if (error instanceof CaptureFailure) throw error;
                    throw new CaptureFailure(signal.aborted ? "budget" : "materialization");
                }
                if (!file || file.fileId !== result.file_id || file.fileName !== result.file_name || !(file.bytes instanceof Uint8Array) ||
                    !file.bytes.length || file.bytes.length > 20_000_000) return reject();
                const bytes = Buffer.from(file.bytes);
                record.transferHash = sha(bytes);
                pendingExport = record;
                return {...reference, bytes};
            } finally { busy = false; }
        },
        async retainVerifiedExport(receipt, request) {
            const record = matching(request);
            await storage(async () => {
                const result = await readResult(record), bytes = Buffer.from(receipt.bytes);
                const {fileId, fileName, byteCount, sha256} = receipt;
                if (pendingExport !== record || !record.stamp || fileId !== result.file_id || fileName !== result.file_name || byteCount !== bytes.length ||
                    sha(bytes) !== sha256 || record.transferHash !== sha256) return archiveFailure();
                await publish(record.directory, "export.csv", bytes);
                await publish(record.directory, "export.json", jsonBytes({fileId,fileName,byteCount,sha256}));
                record.exportHash = sha256;
                pendingExport = null;
            });
        },
    };
    async function retainHandoff(collection: TransactionCollection) {
        await storage(async () => {
            const attempt = selections[0]?.attempt;
            if (busy || awaiting || pendingExport || !attempt || !selections.length || selections.length !== collection.pages.length ||
                !selections.every((s,i) => s.attempt === attempt && s.page === i+1)) return archiveFailure();
            if (!(await readFile(join(root, "linked.json"))).equals(linkedBytes)) return archiveFailure();
            const records = attempts.get(attempt)!, pages: TransactionCollection["pages"] = [];
            for (const {page} of selections) {
                const record = records[page-1], request = record.request;
                const args = {request, arguments:{queries:[request.query]}};
                if (!(await readFile(join(record.directory, "request.json"))).equals(jsonBytes(args)) || !record.stamp ||
                    !(await readFile(join(record.directory, "response-receipt.json"))).equals(jsonBytes({receivedAt:record.receivedAt,sha256:record.responseHash})) ||
                    !(await readFile(join(record.directory, "page.json"))).equals(jsonBytes({retrievedAt:record.stamp,responseSha256:record.responseHash}))) return archiveFailure();
                const entry: TransactionCollection["pages"][number] = {cycleId, collectedAt:record.stamp,
                    query:request.query, requestCursor:request.cursor, result:await readResult(record)};
                if (record.exportHash) {
                    const bytes = await readFile(join(record.directory, "export.csv")), sha256 = sha(bytes);
                    const fileId = entry.result.file_id, fileName = entry.result.file_name;
                    if (sha256 !== record.exportHash || !(await readFile(join(record.directory, "export.json")))
                        .equals(jsonBytes({fileId,fileName,byteCount:bytes.length,sha256}))) return archiveFailure();
                    entry.csv = {fileId,fileName,sha256,base64:bytes.toString("base64")};
                }
                pages.push(entry);
            }
            const {cursor: firstCursor, ...firstQuery} = records[0].request.query;
            const {cursor: rootCursor, ...rootQuery} = collection.query;
            if (firstCursor !== null || rootCursor != null || !isDeepStrictEqual(firstQuery, rootQuery)) return archiveFailure();
            const body = source.rawLinkedAccounts.structuredContent;
            const rebuilt = {from:firstQuery.date.val[0], through:firstQuery.date.val[1], retrievedAt:pages.at(-1)!.collectedAt!,
                linked:{...source,cycleId}, cycleId, linkedAccounts:body.institutions.flatMap((i: Json) => i.accounts).concat(body.manual_accounts ?? []),
                query:collection.query, pages};
            if (!isDeepStrictEqual(rebuilt, collection)) return archiveFailure();
            normalizeTransactionPages(rebuilt);
            const bytes = jsonBytes(collection);
            await publish(root, "selected-attempt.json", jsonBytes({attempt,pages:pages.length,sha256:sha(bytes)}));
            await publish(root, "transaction-collection.json", bytes);
            closed = true;
        });
    }
    return {capture, retainHandoff};
}
