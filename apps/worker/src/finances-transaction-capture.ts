import { createHash } from 'node:crypto';
import { nativeTransactionPageReceived, normalizeTransactionPages, transactionPageCycle, type TransactionCollection } from './finance-transaction-pages.js';

type Json = Record<string, any>;
type Request = { attempt: number; page: number; query: Json; cursor: string | null; cycleId: string };
type NativePage = { request: Request; retrievedAt: string; result: Json };
type ExportReference = { fileId: string; fileName: string };
type Materialized = ExportReference & { bytes: Uint8Array };
type Step = 'source' | 'archive' | 'materialization' | 'invalid-evidence' | 'budget';
type Representation = 'inline' | 'file' | 'metadata';
type Stage = 'connector-reply' | 'archive-received' | 'transfer-result-received' | 'materialized-on-disk' | 'import-handoff' | 'failed';
export type CaptureTraceEvent = {
  utc: string; attempt: number; page: number; stage: Stage; representation: Representation;
  reportedRows: number | null; receivedRows: number | null; cursorChainContinuous: boolean; errorClass?: Step;
};
type TraceFacts = Omit<CaptureTraceEvent, 'utc' | 'stage' | 'errorClass'>;
export type CaptureDependencies = {
  /** Return the original transactions result from this request's successful native envelope. */
  query(request: Request, signal: AbortSignal): Promise<Json>;
  /** Resolve only after durably retaining the exact request, timing and native response privately. */
  retain(page: NativePage): Promise<void>;
  materialize(reference: ExportReference, request: Request, signal: AbortSignal): Promise<Materialized>;
  /** Resolve only after durably retaining these original bytes and provenance in this attempt. */
  retainVerifiedExport(receipt: Materialized & { byteCount: number; sha256: string }, request: Request): Promise<void>;
  trace?: (event: CaptureTraceEvent) => void;
  now?: () => number;
};
export type CaptureOptions = { maxPages: number; maxRows: number; timeoutMs: number; retryInlineLimit?: number };
export class CaptureFailure extends Error {
  constructor(readonly step: Step) { super('Finances transaction capture failed: ' + step); }
}
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const object = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const populated = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const reportedCount = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

type Attempt = {
  collection: TransactionCollection;
  evidence: ReturnType<typeof normalizeTransactionPages>;
  facts: TraceFacts[];
  retryable: boolean;
};

function betterAttempt(earlier: Attempt, later: Attempt) {
  if (!later.evidence.reasons.length) return later;
  const posted = (a: Attempt) => a.evidence.rows.filter(r => r.pending === false).length;
  const earlierPosted = posted(earlier), laterPosted = posted(later);
  if (earlierPosted !== laterPosted) return laterPosted > earlierPosted ? later : earlier;
  return later.evidence.rows.length > earlier.evidence.rows.length ? later : earlier;
}

/** A single collector calls the native transport sequentially. Transport implementations must honor AbortSignal.
 * The return value is one original attempt, with the same account snapshot and original source receipts.
 * This module does not import, advance a cursor, start a scheduler, or own the paired worker's write queue.
 */
export async function captureFinancesTransactions(
  query: Json, linked: {collectedAt: string; rawLinkedAccounts: Json}, deps: CaptureDependencies, options: CaptureOptions
): Promise<TransactionCollection> {
  const {maxPages, maxRows, timeoutMs, retryInlineLimit} = options;
  const limit = query?.limit === undefined ? 400 : query.limit;
  if (query?.query_type !== 'transactions' || query.cursor != null || !positive(limit) ||
      !positive(maxPages) || maxPages > 30000 || !positive(maxRows) || maxRows > 30000 ||
      !positive(timeoutMs) || timeoutMs > 600000 ||
      (retryInlineLimit !== undefined && (!positive(retryInlineLimit) || retryInlineLimit >= Math.min(limit,maxRows))))
    throw new CaptureFailure('invalid-evidence');
  const source = structuredClone(linked), scope = structuredClone(query), now = deps.now ?? Date.now;
  const clock = () => new Date(now()).toISOString();
  const deadline = now() + timeoutMs;
  const body = source?.rawLinkedAccounts?.structuredContent;
  if (!Array.isArray(body?.institutions) || !body.institutions.every((i: Json) => Array.isArray(i?.accounts)) ||
      (body.manual_accounts != null && !Array.isArray(body.manual_accounts))) throw new CaptureFailure('invalid-evidence');
  const linkedAccounts = body.institutions.flatMap((i: Json) => i.accounts).concat(body.manual_accounts ?? []);
  const cycleId = transactionPageCycle(source);
  if (Date.parse(source.collectedAt) > now()) throw new CaptureFailure('invalid-evidence');
  const base = {from:scope.date?.val?.[0], through:scope.date?.val?.[1], linked:{...source,cycleId}, cycleId, linkedAccounts};
  const nextLimit = Math.min(limit,maxRows);
  // Validate the original all-account query and linked evidence before making any request.
  normalizeTransactionPages({...base, retrievedAt:clock(), query:scope, pages:[]});
  function emit(facts: TraceFacts, stage: Stage, errorClass?: Step) {
    try { deps.trace?.({...facts,utc:clock(),stage,...(errorClass ? {errorClass} : {})}); } catch { /* optional diagnostics */ }
  }
  async function transport<T>(step: 'source' | 'materialization', read: (signal: AbortSignal) => Promise<T>) {
    const remaining = Math.ceil(deadline - now());
    if (remaining <= 0) throw new CaptureFailure('budget');
    // Await the settled transport even on cancellation; a retry never overlaps an earlier call.
    const signal = AbortSignal.timeout(remaining);
    try { return await read(signal); }
    catch (e) {
      if (e instanceof CaptureFailure) throw e;
      throw new CaptureFailure(signal.aborted || now() >= deadline ? 'budget' : step);
    }
  }
  async function archive(save: () => Promise<void>) {
    try { await save(); } catch { throw new CaptureFailure('archive'); }
  }
  async function attempt(number: number, pageLimit: number): Promise<Attempt> {
    const query = {...scope,limit:pageLimit};
    const pages: TransactionCollection['pages'] = [], facts: TraceFacts[] = [], cursors = new Set<string>();
    let cursor: string | null = null, observedRows = 0, retryable = false, interrupted: Step = 'source';
    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber++) {
      const request: Request = {attempt:number,page:pageNumber,query:{...query,cursor},cursor,cycleId};
      const event: TraceFacts = {attempt:number,page:pageNumber,reportedRows:null,receivedRows:null,
        representation:'metadata',cursorChainContinuous:false};
      let raw: Json;
      try { raw = await transport('source', signal => deps.query(structuredClone(request),signal)); }
      catch (e) {
        interrupted = (e as CaptureFailure).step;
        emit(event,'failed',interrupted);
        if (interrupted === 'archive') throw e;
        retryable = interrupted === 'source'; break;
      }
      const retrievedAt = clock();
      if (!object(raw)) { interrupted = 'source'; retryable = true; emit(event,'failed','source'); break; }
      raw = structuredClone(raw);
      const isFile = raw.file_id != null || raw.file_name != null;
      event.representation = isFile ? 'file' : Array.isArray(raw.items) ? 'inline' : 'metadata';
      event.reportedRows = reportedCount(raw.result_count);
      if (!isFile) event.receivedRows = nativeTransactionPageReceived({result:raw});
      const next = raw.next_cursor;
      event.cursorChainContinuous = typeof raw.has_more === 'boolean' &&
        (raw.has_more ? populated(next) && !cursors.has(next) : next == null);
      emit(event,'connector-reply');
      try { await archive(() => deps.retain({request:structuredClone(request),retrievedAt,result:structuredClone(raw)})); }
      catch (e) { emit(event,'failed','archive'); throw e; }
      emit(event,'archive-received');
      if (raw.is_error === true || raw.isError === true || (raw.coverage == null && raw.has_more == null && raw.result_count == null && !Array.isArray(raw.items) && !isFile)) {
        interrupted = 'source'; retryable = true; emit(event,'failed','source'); break;
      }
      const size = Math.max(event.reportedRows ?? 0, !isFile && Array.isArray(raw.items) ? raw.items.length : 0);
      if (observedRows + size > maxRows) { interrupted = 'budget'; emit(event,'failed','budget'); break; }
      observedRows += size;
      const captured: TransactionCollection['pages'][number] = {
        cycleId, collectedAt:retrievedAt, requestCursor:cursor, query:request.query, result:raw
      };
      pages.push(captured); facts.push(event);
      if (isFile) {
        if (populated(raw.file_id) && typeof raw.file_name === 'string' && /^[A-Za-z0-9_.-]+\.csv$/i.test(raw.file_name)) {
          const reference = {fileId:raw.file_id,fileName:raw.file_name};
          let file: Materialized | undefined;
          try { file = await transport('materialization', signal => deps.materialize({...reference},structuredClone(request),signal)); }
          catch (e) {
            const step = (e as CaptureFailure).step;
            emit(event,'failed',step);
            if (step === 'archive') throw e;
          }
          if (file) {
            if (file.fileId === reference.fileId && file.fileName === reference.fileName &&
                file.bytes instanceof Uint8Array && file.bytes.length > 0 && file.bytes.length <= 20_000_000) {
              const bytes = Buffer.from(file.bytes), sha256 = createHash('sha256').update(bytes).digest('hex');
              const csv = {...reference,sha256,base64:bytes.toString('base64')};
              event.receivedRows = nativeTransactionPageReceived({...captured,csv});
              emit(event,'transfer-result-received');
              try { await archive(() => deps.retainVerifiedExport({...reference,sha256,byteCount:bytes.length,bytes},structuredClone(request))); }
              catch (e) { emit(event,'failed','archive'); throw e; }
              captured.csv = csv; emit(event,'materialized-on-disk');
              if (event.receivedRows === null) emit(event,'failed','invalid-evidence');
            } else {
              emit(event,'transfer-result-received');
              emit(event,'failed','invalid-evidence');
            }
          }
        } else emit(event,'failed','invalid-evidence');
      }
      if (raw.has_more !== true || !event.cursorChainContinuous || !populated(next)) break;
      if (pageNumber === maxPages || observedRows >= maxRows || now() >= deadline) { emit(event,'failed','budget'); break; }
      cursors.add(next); cursor = next;
    }
    if (!pages.length) throw new CaptureFailure(interrupted);
    const collection: TransactionCollection = {...base,query,pages,retrievedAt:pages.at(-1)!.collectedAt!};
    const evidence = normalizeTransactionPages(collection);
    // Only incomplete source/transfer delivery is retried. Row identity conflicts remain isolated for review.
    retryable ||= evidence.reasons.some(r => r === 'missing-rows' || r === 'pagination');
    return {collection,evidence,facts,retryable};
  }

  let selected: Attempt | undefined;
  try { selected = await attempt(1,nextLimit); }
  catch (e) { if (!(e instanceof CaptureFailure && e.step === 'source' && retryInlineLimit !== undefined && now() < deadline)) throw e; }
  if (retryInlineLimit !== undefined && retryInlineLimit < nextLimit && (!selected || selected.retryable) && now() < deadline) {
    try {
      const retry = await attempt(2,retryInlineLimit);
      selected = selected ? betterAttempt(selected,retry) : retry;
    } catch (e) {
      if (!selected || !(e instanceof CaptureFailure) || (e.step !== 'budget' && e.step !== 'source')) throw e;
    }
  }
  if (!selected) throw new CaptureFailure('source');
  for (const [index,event] of selected.facts.entries()) {
    emit({...event,receivedRows:selected.evidence.pageReceived[index]},'import-handoff');
  }
  return selected.collection;
}
