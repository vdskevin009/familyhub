import { createHash } from "node:crypto";

export interface PlaidEvidence { sha256: string; page: number; record: number }
export interface PlaidArchive { sha256: string; content: string }
/** Private provider I/O: the caller binds both callbacks to the same verified Item and scope. */
export interface PlaidSyncRow {
    transaction_id: string;
    account_id: string;
    date: string;
    amount: number;
    iso_currency_code: string;
    pending: boolean;
    pending_transaction_id: string | null;
    original_description: string | null;
    name: string;
    payment_meta: { reference_number: string | null };
}
export type PlaidRemovedRow = Pick<PlaidSyncRow, "account_id" | "transaction_id">;
export type PlaidSyncRequest = {
    cursor: string;
    count: number;
    options: { include_original_description: true };
};
export type PlaidGetRequest = {
    start_date: string;
    end_date: string;
    options: { account_ids: string[]; count: number; offset: number; include_original_description: true };
};
export type PlaidSyncReader = (request: PlaidSyncRequest) => Promise<unknown>;
export type PlaidGetReader = (request: PlaidGetRequest) => Promise<unknown>;
interface SyncInput { cursor: string; accountIds: readonly string[]; sync: PlaidSyncReader }
interface BoundedInput {
    from: string;
    through: string;
    /** From the last independently verified, complete /get capture for these accounts. */
    coveredThrough: string;
    itemId: string;
    accountIds: readonly string[];
    previousGetVerified: true;
    sync: PlaidSyncReader;
    get: PlaidGetReader;
    clock?: () => Date;
}

function digest(text: string) {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

// These are normalized private source pages, not a copy of the HTTP response. Cursors stay opaque.
function archivePage(page: number, details: Record<string, unknown>, rows: PlaidSyncRow[],
    evidence: Map<string, PlaidEvidence>, archives: PlaidArchive[]) {
    const content = JSON.stringify({ schema: "familyhub.plaid-tx-page.v1", page, ...details });
    const sha256 = digest(content);
    archives.push({ sha256, content });
    rows.forEach((row, index) => evidence.set(row.transaction_id, { sha256, page, record: index + 1 }));
}

const PAGE_SIZE = 100;
const MAX_PAGES = 24;
const MAX_WINDOW_DAYS = 31;
const MUTATION = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";

function stop(code: string): never {
    throw new Error(code);
}

function record(value: unknown): Record<string, unknown> {
    if (value == null || typeof value !== "object" || Array.isArray(value)) stop("PLAID_RESPONSE_INVALID");
    return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
    if (!Array.isArray(value)) stop("PLAID_RESPONSE_INVALID");
    return value;
}

// No trimming or case folding of identities. Never put input values in errors.
function identifier(value: unknown, limit = 256): string {
    if (typeof value !== "string" || !value || value.length > limit || /[\s\x00-\x1f\x7f]/.test(value)) {
        stop("PLAID_IDENTITY_INVALID");
    }
    return value;
}

function checkpoint(value: unknown): string {
    if (value === "now" || !value) stop("PLAID_CHECKPOINT_REQUIRED");
    return identifier(value);
}

function date(value: unknown): string {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) stop("PLAID_DATE_INVALID");
    const day = new Date(value + "T00:00:00Z");
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) stop("PLAID_DATE_INVALID");
    return value;
}

function narrative(value: unknown): string | null {
    if (value == null || value === "") return null;
    if (typeof value !== "string" || value.length > 4096) stop("PLAID_DESCRIPTION_INVALID");
    return value;
}

function scopeOf(ids: readonly string[]) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100) stop("PLAID_SCOPE_INVALID");
    const scope = new Set<string>(ids.map(id => identifier(id)));
    if (scope.size !== ids.length) stop("PLAID_SCOPE_INVALID");
    return scope;
}

function identity(raw: Record<string, unknown>, scope: Set<string>): PlaidRemovedRow {
    const account_id = identifier(raw.account_id);
    if (!scope.has(account_id)) stop("PLAID_SCOPE_CHANGED");
    return { transaction_id: identifier(raw.transaction_id), account_id };
}

function transaction(value: unknown, scope: Set<string>): PlaidSyncRow {
    const row = record(value);
    const amount = row.amount;
    const currency = row.iso_currency_code;
    const name = narrative(row.name);
    if (typeof amount !== "number" || !Number.isFinite(amount) ||
        !Number.isSafeInteger(Math.round(amount * 100)) || Number(amount.toFixed(2)) !== amount ||
        typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
        typeof row.pending !== "boolean" || name === null || row.unofficial_currency_code != null) {
        stop("PLAID_TRANSACTION_INVALID");
    }
    return {
        ...identity(row, scope), date: date(row.date), amount, iso_currency_code: currency, pending: row.pending,
        pending_transaction_id: row.pending_transaction_id == null ? null : identifier(row.pending_transaction_id),
        original_description: narrative(row.original_description), name,
        payment_meta: { reference_number: row.payment_meta == null ? null : narrative(record(row.payment_meta).reference_number) },
    };
}

function accounts(value: unknown, scope: Set<string>, requireAll: boolean) {
    const reported = new Set<string>();
    for (const account of list(value)) {
        const id = identifier(record(account).account_id);
        if (!scope.has(id) || reported.has(id)) stop("PLAID_SCOPE_CHANGED");
        reported.add(id);
    }
    if (requireAll && reported.size !== scope.size) stop("PLAID_SCOPE_CHANGED");
}

async function readProvider(read: () => Promise<unknown>) {
    let value: unknown;
    try {
        value = await read();
    } catch (error) {
        if (error && typeof error === "object" && (("error_code" in error && error.error_code === MUTATION) ||
            ("code" in error && error.code === MUTATION))) stop(MUTATION);
        stop("PLAID_SOURCE_UNAVAILABLE");
    }
    const raw = record(value);
    if (raw.error_code === MUTATION) stop(MUTATION);
    if (raw.error_code != null) stop("PLAID_SOURCE_UNAVAILABLE");
    return raw;
}

async function syncPage(sync: PlaidSyncReader, cursor: string, scope: Set<string>) {
    const raw = await readProvider(() => sync({ cursor, count: PAGE_SIZE, options: { include_original_description: true } }));
    if (raw.transactions_update_status !== "HISTORICAL_UPDATE_COMPLETE") stop("PLAID_HISTORY_NOT_READY");
    if (typeof raw.has_more !== "boolean") stop("PLAID_RESPONSE_INVALID");
    accounts(raw.accounts, scope, false);
    const added = list(raw.added), modified = list(raw.modified), removed = list(raw.removed);
    if (added.length + modified.length + removed.length > PAGE_SIZE) stop("PLAID_PAGE_TOO_LARGE");
    return {
        nextCursor: checkpoint(raw.next_cursor), more: raw.has_more, requestHash: digest(identifier(raw.request_id)),
        added: added.map(row => transaction(row, scope)),
        modified: modified.map(row => transaction(row, scope)),
        removed: removed.map(row => identity(record(row), scope)),
    };
}

/** Stage one complete delta. Retrying starts at the durable cursor, including after any failed intermediate page. */
export async function readPlaidSyncPages(input: SyncInput) {
    const start = checkpoint(input.cursor), scope = scopeOf(input.accountIds);
    for (let attempt = 0; attempt < 2; attempt++) {
        const added: PlaidSyncRow[] = [], modified: PlaidSyncRow[] = [], removed: PlaidRemovedRow[] = [];
        const cursors = new Set([start]), ids = new Set<string>();
        const evidence = new Map<string, PlaidEvidence>(), archives: PlaidArchive[] = [];
        let cursor = start;
        try {
            for (let pages = 1; pages <= MAX_PAGES; pages++) {
                const page = await syncPage(input.sync, cursor, scope);
                const changes = [...page.added, ...page.modified, ...page.removed];
                for (const row of changes) {
                    if (ids.has(row.transaction_id)) stop("PLAID_CONFLICTING_DELTA");
                    ids.add(row.transaction_id);
                }
                const stationary = !page.more && !changes.length && page.nextCursor === cursor;
                if (cursors.has(page.nextCursor) && !stationary) stop("PLAID_CURSOR_CYCLE");
                added.push(...page.added);
                modified.push(...page.modified);
                removed.push(...page.removed);
                archivePage(pages, { mode: "sync", accountIds: [...scope].sort(), startHash: digest(cursor),
                    nextHash: digest(page.nextCursor), requestHash: page.requestHash, hasMore: page.more, status: "HISTORICAL_UPDATE_COMPLETE",
                    added: page.added, modified: page.modified, removed: page.removed },
                    [...page.added, ...page.modified], evidence, archives);
                if (!page.more) return { added, modified, removed, nextCursor: page.nextCursor, pages, evidence, archives };
                cursor = page.nextCursor;
                cursors.add(cursor);
            }
            stop("PLAID_PAGE_LIMIT");
        } catch (error) {
            if (attempt === 0 && error instanceof Error && error.message === MUTATION) continue;
            throw error;
        }
    }
    return stop("PLAID_PAGINATION_UNSTABLE");
}

type RecoveryGet = Pick<BoundedInput,"from"|"through"|"coveredThrough"|"itemId"|"accountIds"|"get">;

async function readWindow(input: RecoveryGet, scope: Set<string>) {
    const rows = new Map<string, PlaidSyncRow>();
    const evidence = new Map<string, PlaidEvidence>(), archives: PlaidArchive[] = [];
    let expected: number | undefined;
    for (let pages = 1; pages <= MAX_PAGES; pages++) {
        const raw = await readProvider(() => input.get({
            start_date: input.from, end_date: input.through,
            options: { account_ids: [...scope], count: PAGE_SIZE, offset: rows.size, include_original_description: true },
        }));
        const item = record(raw.item);
        if (item.error != null) stop("PLAID_SOURCE_UNAVAILABLE");
        if (item.item_id !== input.itemId) stop("PLAID_ITEM_CHANGED");
        accounts(raw.accounts, scope, true);
        const total = raw.total_transactions;
        if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || total > MAX_PAGES * PAGE_SIZE ||
            (expected !== undefined && total !== expected)) stop("PLAID_WINDOW_TOTAL_UNSTABLE");
        expected = total;
        const items = list(raw.transactions);
        const pageRows: PlaidSyncRow[] = [], offset = rows.size;
        if (items.length > PAGE_SIZE || rows.size + items.length > total || (!items.length && rows.size < total)) {
            stop("PLAID_WINDOW_TRUNCATED");
        }
        for (const item of items) {
            const row = transaction(item, scope);
            if (row.date < input.from || row.date > input.through || rows.has(row.transaction_id)) stop("PLAID_WINDOW_INVALID");
            rows.set(row.transaction_id, row);
            pageRows.push(row);
        }
        archivePage(pages, { mode: "get", itemHash: digest(input.itemId), accountIds: [...scope].sort(), from: input.from,
            through: input.through, requestHash: digest(identifier(raw.request_id)), offset, total, transactions: pageRows }, pageRows, evidence, archives);
        if (rows.size === total) return { rows, evidence, archives };
    }
    return stop("PLAID_PAGE_LIMIT");
}

/** Get current, scoped evidence before using the migration-only cursor. No
 * checkpoint is requested or written by this call. */
export async function readPlaidRecoveryEvidence(input: RecoveryGet) {
    const from=date(input.from), through=date(input.through), covered=date(input.coveredThrough);
    identifier(input.itemId);
    if (covered<from || covered>through || Date.parse(through)-Date.parse(from)>=MAX_WINDOW_DAYS*86400000)
        stop("PLAID_WINDOW_UNPROVEN");
    return readWindow(input,scopeOf(input.accountIds));
}

/** Migration only. The caller proves prior /get lineage. An empty fence covers changes during the two reads.
 * This cannot certify corrections made before the fence outside the bounded dates, or prove removals from absence.
 * An error returns no promotable cursor. Never persist the first, provisional "now" cursor.
 */
export async function readPlaidBoundedWindow(input: BoundedInput) {
    const scope = scopeOf(input.accountIds);
    identifier(input.itemId);
    const from = date(input.from), through = date(input.through), covered = date(input.coveredThrough);
    const today = () => (input.clock?.() ?? new Date()).toISOString().slice(0, 10);
    if (input.previousGetVerified !== true || covered < from || covered > through || through !== today() ||
        Date.parse(through) - Date.parse(from) >= MAX_WINDOW_DAYS * 86400000) stop("PLAID_WINDOW_UNPROVEN");
    const anchor = await syncPage(input.sync, "now", scope);
    if (anchor.more || anchor.added.length || anchor.modified.length || anchor.removed.length) stop("PLAID_ANCHOR_INVALID");
    const first = await readWindow(input, scope);
    const second = await readWindow(input, scope);
    if (first.rows.size !== second.rows.size) stop("PLAID_WINDOW_CHANGED");
    for (const [id, row] of first.rows) {
        if (JSON.stringify(row) !== JSON.stringify(second.rows.get(id))) stop("PLAID_WINDOW_CHANGED");
    }
    const fence = await readPlaidSyncPages({ sync: input.sync, accountIds: [...scope], cursor: anchor.nextCursor });
    if (fence.added.length || fence.modified.length || fence.removed.length || through !== today()) stop("PLAID_WINDOW_CHANGED");
    const anchorContent = JSON.stringify({ schema: "familyhub.plaid-tx-anchor.v1", itemHash: digest(input.itemId),
        accountIds: [...scope].sort(), nextHash: digest(anchor.nextCursor), requestHash: anchor.requestHash,
        from, through, coveredThrough: covered, status: "HISTORICAL_UPDATE_COMPLETE" });
    return { transactions: [...second.rows.values()], nextCursor: fence.nextCursor, from, through,
        evidence: second.evidence, archives: [{sha256: digest(anchorContent), content: anchorContent},
            ...first.archives, ...second.archives, ...fence.archives] };
}
