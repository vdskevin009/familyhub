import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readNativeTransactionCsv } from './finance-cloud-native.js';
import { pluginAccountKey, pluginTransactionKey, type PluginPage } from './finances-plugin-import.js';

type Native = Record<string, any>;
export type TransactionPageReason = 'missing-rows' | 'pagination' | 'coverage' | 'invalid-rows' | 'ambiguous-identity';
export type TransactionCollection = {
  from: string; through: string; retrievedAt: string;
  linkedAccounts: Native[]; linked?: Native; query: Native; cycleId?: string;
  pages: {requestCursor?: string | null; query?: Native; collectedAt?: string; cycleId?: string; result: Native;
    csv?: {fileId: string; fileName: string; sha256: string; base64: string}}[];
};
type Page = TransactionCollection['pages'][number];
type RecordSlot = {row: Native; valid: boolean};
const maxRows = 30000;
const maxFileBytes = 20_000_000;
const fail = (): never => { throw Error('Transaction collection evidence is invalid.'); };
const object = (v: unknown): v is Native => v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 1024;
const sourceId = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= 512 && !/[\u0000-\u001f\u007f]/.test(v);
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
const stamp = (v: unknown): v is string => typeof v === 'string' && date(v.slice(0, 10))
  && /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= maxRows;
const money = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  && Math.abs(Math.round(v * 100)) <= 1e13 && Math.abs(v * 100 - Math.round(v * 100)) <= 0.000001;

function accountUniverse(accounts: Native[]): string[] {
  if (!Array.isArray(accounts) || !accounts.length || accounts.length > 100) return fail();
  const keys = accounts.map(a => object(a) && sourceId(a.item_id) && sourceId(a.account_id)
    ? pluginAccountKey(a.item_id, a.account_id) : fail());
  if (new Set(keys).size !== keys.length) return fail();
  return keys.sort();
}

function verifyLinked(linked: Native, expected: string[]) {
  const raw = linked?.rawLinkedAccounts, body = raw?.structuredContent;
  if (!stamp(linked?.collectedAt) || !object(raw) || raw.isError === true ||
      !Array.isArray(body?.institutions) || !body.institutions.every((i: Native) => Array.isArray(i?.accounts)) ||
      (body.manual_accounts != null && !Array.isArray(body.manual_accounts))) return fail();
  const accounts = body.institutions.flatMap((i: Native) => i.accounts).concat(body.manual_accounts ?? []);
  if (body.institutions.some((i: Native) => i.item_id != null && i.accounts.some((a: Native) => a?.item_id !== i.item_id))) return fail();
  if (!isDeepStrictEqual(accountUniverse(accounts), expected)) return fail();
  const transactionCoverage = Array.isArray(body.coverage) ? body.coverage.filter((c: Native) => c?.dataset === 'transactions') : [];
  return body.institutions.every((institution: Native) => {
    const c = institution.account_coverage;
    return institution.status === 'linked' && !institution.is_reset_tombstone && c?.dataset === 'accounts' && fullCoverage(c);
  }) && transactionCoverage.length === 1 && fullCoverage(transactionCoverage[0]);
}

const fullCoverage = (c: Native) => ['complete','full_history'].includes(c.state) && c.is_complete_for_query === true &&
  c.availability === 'ready' && Array.isArray(c.warning_codes) && !c.warning_codes.length;

/** Capture once after the native linked call. Each original query wrapper records this digest before its request. */
export function transactionPageCycle(linked: Native): string {
  if (!object(linked) || !stamp(linked.collectedAt) || !object(linked.rawLinkedAccounts)) return fail();
  return createHash('sha256').update(JSON.stringify([linked.collectedAt, linked.rawLinkedAccounts])).digest('hex');
}

function verifyChronology(c: TransactionCollection): boolean {
  let previous = c.linked ? Date.parse(c.linked.collectedAt) : undefined;
  const cycleId = c.linked ? transactionPageCycle(c.linked) : undefined;
  if (cycleId && ((c.cycleId !== undefined && c.cycleId !== cycleId) ||
      (c.linked?.cycleId !== undefined && c.linked.cycleId !== cycleId))) return fail();
  let bound = !!cycleId && c.cycleId === cycleId && c.linked?.cycleId === cycleId;
  for (const [index, page] of c.pages.entries()) {
    if (!object(page) || !object(page.result)) return fail();
    if (page.cycleId !== undefined && c.cycleId !== undefined && page.cycleId !== c.cycleId) {
      bound = false;
      continue;
    }
    const saved = page.result.at;
    if (saved !== undefined && page.collectedAt !== undefined && saved !== page.collectedAt) return fail();
    const when = page.collectedAt ?? saved;
    if (cycleId === undefined || page.cycleId !== cycleId) bound = false;
    if (when === undefined) { bound = false; continue; }
    if (!stamp(when)) return fail();
    const time = Date.parse(when);
    if (previous !== undefined && time < previous) return fail();
    if (time > Date.parse(c.retrievedAt) || (index === c.pages.length - 1 && time !== Date.parse(c.retrievedAt))) return fail();
    previous = time;
  }
  return bound;
}

const sourceColumns = ['item_id', 'account_id', 'transaction_id', 'date', 'amount', 'iso_currency_code', 'pending'];
// These optional fields are explicitly nullable in LedgerTransactionsQuery. A null filter has no operand.
const nullableInputs = new Set((
  'account_id account_name item_id provider cursor aggregations group_by_fields select_fields order_by_field ' +
  'iso_currency_code unofficial_currency_code transaction_id name merchant_name category datetime posted_datetime ' +
  'payment_channel pending_transaction_id transaction_code personal_finance_category_confidence_level ' +
  'personal_finance_category_detailed location_address location_city location_region location_postal_code location_country ' +
  'payment_meta_reference_number payment_meta_ppd_id payment_meta_payee payment_meta_by_order_of payment_meta_payer ' +
  'payment_meta_payment_method payment_meta_payment_processor payment_meta_reason counterparties_name counterparties_type ' +
  'counterparties_confidence_level counterparties_entity_id counterparties_logo_url counterparties_website ' +
  'amount pending personal_finance_category_primary'
).split(' '));
function queryFields(query: Native) {
  if (!object(query)) return fail();
  return Object.fromEntries(Object.entries(query).filter(([key, value]) => !(value === null && nullableInputs.has(key))));
}
function checkQuery(query: Native, c: TransactionCollection, accountIds: string[], historical: boolean) {
  if (!object(query) || query.include_transfers !== true) return fail();
  if (historical) {
    if (!Object.keys(query).every(k => ['from','to','include_transfers','limit'].includes(k)) ||
        query.from !== c.from || query.to !== c.through) return fail();
  } else {
    const allowed = ['query_type','date','include_transfers','account_id','limit','order_by_field','order_by_direction','select_fields','cursor'];
    if (!Object.keys(query).every(k => allowed.includes(k)) || query.query_type !== 'transactions' ||
        query.date?.op !== 'between' || !isDeepStrictEqual(query.date.val, [c.from,c.through])) return fail();
    if (query.account_id !== undefined && (query.account_id?.op !== 'in' || !Array.isArray(query.account_id.val) ||
        !isDeepStrictEqual([...query.account_id.val].sort(), accountIds))) return fail();
    if (query.order_by_field !== undefined && !id(query.order_by_field)) return fail();
    if (query.order_by_direction !== undefined && !['asc','desc'].includes(query.order_by_direction)) return fail();
    if (query.select_fields !== undefined && (!Array.isArray(query.select_fields) ||
        !sourceColumns.every(k => query.select_fields.includes(k)) ||
        !['name','merchant_name'].some(k => query.select_fields.includes(k)))) return fail();
  }
  if (query.limit !== undefined && (!count(query.limit) || query.limit === 0)) return fail();
}

function pageBody(page: Page): RecordSlot[] | null {
  const {result, csv} = page;
  if (Object.hasOwn(result, 'columns') || Object.hasOwn(result, 'rows')) return null;
  if (csv !== undefined) {
    if (!object(csv) || !id(result.file_id) || !id(result.file_name) ||
        csv.fileId !== result.file_id || csv.fileName !== result.file_name || !/^[A-Za-z0-9_.-]+\.csv$/i.test(csv.fileName) ||
        !/^[0-9a-f]{64}$/.test(csv.sha256) || typeof csv.base64 !== 'string' ||
        csv.base64.length > Math.ceil(maxFileBytes / 3) * 4 || !count(result.result_count)) return null;
    const bytes = Buffer.from(csv.base64, 'base64');
    if (!bytes.length || bytes.length > maxFileBytes || bytes.toString('base64') !== csv.base64 ||
        createHash('sha256').update(bytes).digest('hex') !== csv.sha256) return null;
    try {
      const rows = readNativeTransactionCsv(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
      return rows.length === result.result_count ? rows : null;
    } catch { return null; }
  }
  if (!Array.isArray(result.items) || result.items.length > maxRows || result.file_id != null || result.file_name != null ||
      (count(result.result_count) && result.items.length > result.result_count)) return null;
  // Preview tables in exported results are never read as ledger rows.
  return result.items.map((r: unknown) => ({row: object(r) ? r : {}, valid: object(r)}));
}

/** Trace counts only records present in an appropriate native body with its file binding verified. */
export function nativeTransactionPageReceived(page: Page): number | null {
  if (page.result?.coverage?.dataset !== 'transactions' || page.result.coverage.availability !== 'ready' ||
      page.result.is_error === true || (page.result.query_type != null && page.result.query_type !== 'transactions')) return null;
  return pageBody(page)?.length ?? null;
}

function usableRow(row: Native, collection: TransactionCollection, accountKeys: Set<string>) {
  const description = row.merchant_name || row.name;
  return sourceId(row.item_id) && sourceId(row.account_id) && sourceId(row.transaction_id) &&
    accountKeys.has(pluginAccountKey(row.item_id, row.account_id)) && date(row.date) &&
    row.date >= collection.from && row.date <= collection.through && money(row.amount) &&
    (row.normalized_amount == null || (money(row.normalized_amount) && Math.round(row.normalized_amount * 100) === -Math.round(row.amount * 100))) &&
    typeof row.iso_currency_code === 'string' && /^[A-Z]{3}$/.test(row.iso_currency_code) &&
    typeof row.pending === 'boolean' && (row.pending || (typeof description === 'string' && description.trim().length > 0 && description.length <= 2000));
}

/** Normalizes original page bodies and reports gaps. All evidence stays in the caller's private archive. */
export function normalizeTransactionPages(collection: TransactionCollection) {
  if (!object(collection) || !date(collection.from) || !date(collection.through) || collection.from > collection.through ||
      !stamp(collection.retrievedAt) || collection.through > collection.retrievedAt.slice(0,10) ||
      !Array.isArray(collection.pages) || collection.pages.length > maxRows + 1) return fail();
  const scopeKeys = accountUniverse(collection.linkedAccounts), accountKeys = new Set(scopeKeys);
  const accountIds = [...new Set(collection.linkedAccounts.map(a => a.account_id))].sort();
  const rootQuery = queryFields(collection.query), historical = rootQuery.query_type === undefined;
  checkQuery(rootQuery, collection, accountIds, historical);
  if (rootQuery.cursor != null) return fail();
  const reasons = new Set<TransactionPageReason>();
  if (!collection.linked || !verifyLinked(collection.linked, scopeKeys)) reasons.add('coverage');
  if (!verifyChronology(collection)) reasons.add('coverage');
  if (historical) reasons.add('pagination');
  const accepted: {page: Page; cursor: string | null; slots: RecordSlot[]}[] = [];
  const pageReceived: (number | null)[] = collection.pages.map(() => null);
  const identities = new Map<string, number>(), nextCursors = new Set<string>();
  const files = new Set<string>(), repeatedFiles = new Set<string>();
  for (const {result} of collection.pages) {
    if (id(result.file_id)) {
      if (files.has(result.file_id)) repeatedFiles.add(result.file_id);
      files.add(result.file_id);
    }
  }
  let previousNext: string | null | undefined = null, received = 0, advertised = 0, knownCount = true, ended = false;
  let brokenChain = false;
  for (const [index, page] of collection.pages.entries()) {
    if (!object(page) || !object(page.result)) return fail();
    const result = page.result, coverage = result.coverage;
    if (ended || brokenChain) { knownCount = false; reasons.add('pagination'); continue; }
    if (page.cycleId !== undefined && collection.cycleId !== undefined && page.cycleId !== collection.cycleId) {
      reasons.add('coverage'); reasons.add('pagination'); knownCount = false; previousNext = undefined; continue;
    }
    const hasQuery = page.query !== undefined;
    let cursor = page.requestCursor;
    if (hasQuery) {
      let filters: Native;
      try { filters = queryFields(page.query!); checkQuery(filters, collection, accountIds, false); }
      catch { reasons.add('coverage'); knownCount = false; brokenChain = true; continue; }
      const {cursor: requestCursor = null, ...pageFilters} = filters;
      if (!historical && !isDeepStrictEqual(pageFilters, rootQuery)) {
        reasons.add('coverage'); knownCount = false; brokenChain = true; continue;
      }
      if (cursor !== undefined && cursor !== requestCursor) { brokenChain = true; knownCount = false; reasons.add('pagination'); continue; }
      cursor = requestCursor;
    } else reasons.add('pagination');
    if (cursor !== undefined && cursor !== null && !id(cursor)) return fail();
    if (cursor !== undefined && previousNext !== undefined && cursor !== previousNext) {
      reasons.add('pagination'); knownCount = false; brokenChain = true; continue;
    }
    if (cursor === undefined || (index > 0 && previousNext === undefined)) reasons.add('pagination');
    if (result.has_more === true) {
      previousNext = id(result.next_cursor) ? result.next_cursor : undefined;
      if (!previousNext) reasons.add('pagination');
      else if (nextCursors.has(previousNext)) { brokenChain = true; reasons.add('pagination'); }
      else nextCursors.add(previousNext);
    } else if (result.has_more === false) {
      ended = true;
      if (result.next_cursor != null || index !== collection.pages.length - 1) reasons.add('pagination');
    } else { previousNext = undefined; reasons.add('pagination'); }
    if (coverage?.dataset !== 'transactions' || coverage?.availability !== 'ready' ||
        result.is_error === true || (result.query_type != null && result.query_type !== 'transactions')) {
      reasons.add('coverage'); knownCount = false; continue;
    }
    if (!fullCoverage(coverage)) reasons.add('coverage');
    const pageLimit = page.query?.limit ?? rootQuery.limit ?? 400;
    if (count(result.result_count) && result.result_count > pageLimit) reasons.add('coverage');
    if (result.has_more === true && result.result_count === 0) reasons.add('pagination');
    if (count(result.result_count)) {
      advertised += result.result_count;
      if (advertised > maxRows) return fail();
    } else knownCount = false;
    const slots = repeatedFiles.has(result.file_id) ? null : pageBody(page);
    if (!slots || (historical && !hasQuery && !page.csv)) { reasons.add('missing-rows'); continue; }
    if (!count(result.result_count)) reasons.add('coverage');
    else if (slots.length !== result.result_count) reasons.add('missing-rows');
    received += slots.length;
    pageReceived[index] = slots.length;
    if (received > maxRows) return fail();
    for (const slot of slots) {
      const row = slot.row;
      if (sourceId(row.item_id) && sourceId(row.account_id) && sourceId(row.transaction_id)) {
        const key = pluginTransactionKey(row);
        identities.set(key, (identities.get(key) ?? 0) + 1);
      }
      slot.valid = slot.valid && usableRow(row, collection, accountKeys);
    }
    accepted.push({page, cursor:cursor ?? null, slots});
  }
  if (!ended || brokenChain) { reasons.add('pagination'); knownCount = false; }
  if (!collection.pages.length) reasons.add('missing-rows');
  let invalid = 0;
  const pages: PluginPage[] = accepted.map(({page,cursor,slots}) => {
    const items: Native[] = [];
    for (const slot of slots) {
      const {row, valid} = slot;
      const duplicate = (identities.get(pluginTransactionKey(row)) ?? 0) > 1;
      if (duplicate) reasons.add('ambiguous-identity');
      if (!valid) reasons.add('invalid-rows');
      if (valid && !duplicate) items.push(row);
      else invalid++;
    }
    return {requestCursor: cursor, result: {...page.result, items}};
  });
  const rows: Native[] = pages.flatMap(p => p.result.items);
  return {rows, pages, expected: knownCount ? advertised : null, received, pageReceived, invalid, scopeKeys, reasons: [...reasons]};
}
