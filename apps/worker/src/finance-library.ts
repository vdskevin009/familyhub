import { readFile, mkdir, writeFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseFinancePreparation } from "./finance-import.js";
import { archivedFinanceCollection } from "./finance-observations.js";
import { validateFinanceState } from "./finance-validation.js";
import { readFinanceRegisterBindings } from "./finance-register-bindings.js";
import { prepareTransactionRefresh } from "./finance-transaction-refresh.js";
import { persistPlaidSync, readPlaidSyncManifest, type PlaidSyncCommit, type PlaidSyncKeyStore } from "./finance-plaid-sync-store.js";
import { readPlaidIntakeIndex, readPlaidLabelAudit } from "./finance-plaid-id-index.js";
import { readPlaidLabelAccountProof } from "./finance-plaid-label-account-proof.js";
import { planPlaidIntake } from "./finance-plaid-intake.js";
import { transactionFactsDigest } from "./finance-transaction-digest.js";
import { pluginAccountKey, pluginTransactionKey } from "./finances-plugin-import.js";
import type { TransactionCollection } from "./finance-transaction-pages.js";
import { updateTransactionReceipts } from "./finance-transaction-gaps.js";
import { FinanceConflict, prepareFinanceChange, type FinanceChangeInput } from "./finance-changes.js";
import {
    expenseCategories,
    decisionCategoryAllowed,
    natures,
    type FinanceState,
    type FinanceData,
    type FinanceDecision,
} from "./finance-model.js";
export { FinanceConflict } from "./finance-changes.js";
export const PLAID_LABEL_CAPABILITY = "finance-plaid-corroborated-labels-v1";
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const empty = (): FinanceState => ({
    schema: 1,
    revision: "empty",
    importedAt: null,
    data: null,
    decisions: {},
    decisionHistory: [],
    imports: [],
});
const signature = (r: Record<string, unknown>) =>
    JSON.stringify(
        Object.fromEntries(
            Object.entries(r).filter(
                // A separately sourced display label never changes the original transaction facts.
                ([k]) => !["sources", "duplicateCandidate", "displayDescription"].includes(k),
            ),
        ),
    );
async function atomic(path: string, value: unknown) {
    const temporary = path + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, path);
}
/** Publish a complete immutable file before the ledger references it, including on crash/retry. */
async function archiveEvidence(directory: string, hash: string, raw: string) {
    await mkdir(directory, {recursive:true});
    const path = join(directory, hash + ".json"), temporary = join(directory, randomUUID() + ".tmp");
    // The single worker queue owns publication. The content-addressed name also makes
    // publication after a crash repeatable without editing any existing archive.
    try {
        if (createHash("sha256").update(await readFile(path)).digest("hex") !== hash)
            throw new Error("Transaction archive integrity check failed.");
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
        await writeFile(temporary, raw, {flag:"wx", mode:0o600});
        await rename(temporary, path);
    } finally { await unlink(temporary).catch((e: NodeJS.ErrnoException) => {if (e.code !== "ENOENT") throw e;}); }
}
function mergeObservations(previous: FinanceData | null, incoming: FinanceData) {
    const saved = [...(previous?.balanceObservations ?? [])];
    for (const row of incoming.balanceObservations ?? []) {
        const old = saved.find(o => o.accountId === row.accountId && Date.parse(o.capturedAt) === Date.parse(row.capturedAt));
        if (old && (old.balanceCents !== row.balanceCents || old.currency !== row.currency || old.sourceAsOf !== row.sourceAsOf || old.source.sha256 !== row.source.sha256)) throw new FinanceConflict("Conflicting balances for the same collection.");
        if (!old) saved.push(row);
    }
    if (saved.length > 50000) throw new Error("Historique des soldes trop volumineux.");
    return previous?.balanceObservations || incoming.balanceObservations ? { balanceObservations: saved } : {};
}
function mergeData(
    previous: FinanceData | null,
    incoming: FinanceData,
    observationsOnly = false,
): { data: FinanceData; added: number; possibleDuplicates: number } {
    const observations = mergeObservations(previous, incoming);
    if (observationsOnly) {
        if (!previous) throw new Error("Importez le registre de comptes avant leurs observations.");
        for (const a of incoming.accounts) {
            const old = previous.accounts.find(p => p.id === a.id);
            if (!old || old.identity !== a.identity || old.type !== a.type || old.currency !== a.currency || JSON.stringify(old) !== JSON.stringify(a)) throw new FinanceConflict("The historical account register must remain unchanged.");
        }
        return { data: { ...previous, ...observations }, added: 0, possibleDuplicates: 0 };
    }
    const base = previous ?? {
        ...incoming,
        accounts: [],
        transactions: [],
        activities: [],
        holdings: [],
        performance: [],
        gics: [],
        feeReports: [],
    };
    let added = 0,
        possibleDuplicates = 0;
    function rows<T extends { id: string; sources: unknown[] }>(
        old: T[],
        fresh: T[],
    ): T[] {
        const map = new Map(old.map((r) => [r.id, structuredClone(r)]));
        for (const row of fresh) {
            const saved = map.get(row.id);
            if (saved) {
                if (signature(saved) !== signature(row))
                    throw new FinanceConflict(
                        "A source changes an existing transaction. Review is required; no data was replaced.",
                    );
                saved.sources = [
                    ...new Map(
                        [...saved.sources, ...row.sources].map((s) => [
                            JSON.stringify(s),
                            s,
                        ]),
                    ).values(),
                ];
            } else {
                map.set(row.id, structuredClone(row));
                added++;
            }
        }
        return [...map.values()];
    }
    const transactions = rows(base.transactions, incoming.transactions);
    const seen = new Set<string>();
    for (const row of transactions) {
        const key = `${row.accountId}:${row.fingerprint}:${row.occurrence}`;
        if (
            row.fingerprint &&
            seen.has(key) &&
            !base.transactions.some((p) => p.id === row.id)
        ) {
            row.duplicateCandidate = true;
            possibleDuplicates++;
        }
        if (row.fingerprint) seen.add(key);
    }
    const activities = rows(base.activities, incoming.activities);
    const activityKeys = new Set<string>();
    for (const row of activities) {
        const key = `${row.accountId}:${row.fingerprint}:${row.occurrence}`;
        if (row.fingerprint && activityKeys.has(key))
            throw new FinanceConflict(
                "Possible duplicate investment activity. Reconcile the sources before importing.",
            );
        if (row.fingerprint) activityKeys.add(key);
    }
    for (const a of incoming.accounts) {
        const old = base.accounts.find((p) => p.id === a.id);
        if (
            old &&
            (old.currency !== a.currency ||
                old.type !== a.type ||
                old.identity !== a.identity)
        )
            throw new FinanceConflict(
                "The account identity, type or currency changed. Import stopped.",
            );
    }
    // No replacement by an older collection; records outside the new window remain archived in the ledger.
    const latest = incoming.collectedOn >= base.collectedOn ? incoming : base;
    const accounts = [
        ...new Map(
            [...base.accounts, ...incoming.accounts].map((a) => [a.id, a]),
        ).values(),
    ].map((a) => latest.accounts.find((l) => l.id === a.id) ?? a);
    const holdings = [
        ...new Map(
            [...base.holdings, ...incoming.holdings].map((h) => [
                JSON.stringify(h),
                h,
            ]),
        ).values(),
    ];
    for (const h of incoming.holdings) {
        const prior = base.holdings.find(
            (p) => p.accountId === h.accountId && p.asOf === h.asOf,
        );
        if (
            prior &&
            JSON.stringify({ ...prior, source: null }) !==
                JSON.stringify({ ...h, source: null })
        )
            throw new FinanceConflict(
                "Conflicting amounts for the same holdings snapshot. Review is required.",
            );
    }
    const feeReports = [
        ...new Map(
            [...base.feeReports, ...incoming.feeReports].map((r) => [
                JSON.stringify(r),
                r,
            ]),
        ).values(),
    ];
    const performance = [
        ...new Map(
            [...base.performance, ...incoming.performance].map((r) => [
                JSON.stringify(r),
                r,
            ]),
        ).values(),
    ];
    const gics = [
        ...new Map(
            [...base.gics, ...incoming.gics].map((r) => [JSON.stringify(r), r]),
        ).values(),
    ];
    return {
        data: {
            ...latest,
            ...observations,
            accounts,
            transactions,
            activities,
            holdings,
            feeReports,
            performance,
            gics,
        },
        added,
        possibleDuplicates,
    };
}
export class FinanceLibrary {
    private queue: Promise<unknown> = Promise.resolve();
    constructor(private directory: string, private readonly plaidSyncKeys?: PlaidSyncKeyStore) {}
    /** In-process server API. The HTTP finance state exposes only a digest. */
    async readPlaidSyncHead() {
        const state = await this.read();
        const headHash = state.plaidSyncHead ?? null;
        const manifest = headHash === null ? null : await readPlaidSyncManifest(this.directory, headHash, this.plaidSyncKeys);
        return { revision: state.revision, headHash, manifest, state };
    }
    commitPlaidSync(input: PlaidSyncCommit) {
        // Snapshot trusted staged input at entry; external mutation while waiting on the
        // writer queue must not alter the reviewed proposal.
        const staged = structuredClone(input);
        return this.serialized(() => persistPlaidSync(this.directory, staged, this.plaidSyncKeys));
    }
    private serialized<T>(fn: () => Promise<T>): Promise<T> {
        const p = this.queue.then(fn);
        this.queue = p.catch(() => {});
        return p;
    }
    async read(): Promise<FinanceState> {
        let value: string;
        try {
            value = await readFile(join(this.directory, "ledger.json"), "utf8");
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") return empty();
            throw e;
        }
        const state = validateFinanceState(JSON.parse(value));
        const last = state.imports.at(-1);
        if (last && last.collection === undefined && state.data) {
            // Read-only compatibility projection; never rewrite a ledger or invent a capture.
            last.collection = null;
            try {
                const path = join(this.directory, "sources", last.hash + ".json");
                if ((await stat(path)).size <= 20_000_000) {
                    const raw = await readFile(path, "utf8");
                    if (createHash("sha256").update(raw).digest("hex") === last.hash) last.collection = archivedFinanceCollection(JSON.parse(raw), state.data.accounts.map(a => a.id));
                }
            } catch { /* Missing/unreadable legacy evidence stays unknown. Financial state is retained. */ }
        }
        return state;
    }
    import(value: {
        bundle?: unknown;
        collection?: TransactionCollection;
        plaidCollection?: unknown;
        plaidLabelCollection?: unknown;
        expectedRevision?: unknown;
        previewToken?: unknown;
        apply?: unknown;
    }) {
        return this.serialized(async () => {
            if (value.plaidCollection !== undefined) throw new Error("Plaid transaction insertion is unavailable.");
            if (value.plaidLabelCollection !== undefined) {
                if (value.bundle !== undefined || value.collection !== undefined || typeof value.apply !== "boolean")
                    throw new Error("Invalid Plaid label review request.");
                return this.reviewPlaidLabels(value.plaidLabelCollection, value.apply, value.expectedRevision, value.previewToken);
            }
            if (value.collection !== undefined) {
                if (value.bundle !== undefined || typeof value.apply !== "boolean")
                    throw new Error("Invalid transaction import request.");
                return this.importTransactions(value.collection, value.apply, value.expectedRevision);
            }
            const data = parseFinancePreparation(value.bundle),
                current = await this.read();
            const raw = JSON.stringify(value.bundle),
                hash = createHash("sha256").update(raw).digest("hex");
            if (current.imports.some((i) => i.hash === hash))
                return {
                    state: current,
                    added: 0,
                    possibleDuplicates: 0,
                    alreadyImported: true,
                };
            // A legacy prepared handoff may still propose "new" for a now-known alias. Do
            // not archive a false resolution. Its owner can reprepare against this revision.
            if (current.plaidLabelReviews?.length && data.transactions.length) {
                const evidence = (value.bundle as Record<string,any>).pluginEvidence;
                if (evidence) {
                    const {auditLedgerByPlaid} = await readPlaidLabelAudit(this.directory,current);
                    const rows = new Map(data.transactions.map(row=>[row.id,row]));
                    const savedRows = new Map(current.data?.transactions.map(row => [row.id, row]));
                    for (const page of evidence.pages ?? []) for (const row of page?.result?.items ?? []) {
                        const alias = auditLedgerByPlaid.get(row.transaction_id);
                        if (!alias || row.pending !== false) continue;
                        const key = pluginTransactionKey(row), resolution = evidence.plan?.resolutions?.[key];
                        if (!resolution && !rows.has("finances:"+key)) continue;
                        const saved = savedRows.get(alias);
                        const account = evidence.plan?.accounts?.[pluginAccountKey(row.item_id, row.account_id)];
                        const cents = Math.round(row.amount * 100);
                        if (resolution?.kind !== "existing" || resolution.ledgerId !== alias || !saved || !rows.has(alias)
                            || (rows.has("finances:"+key) && alias !== "finances:"+key)
                            || account !== saved.accountId || saved.status !== "posted" || row.date !== saved.date
                            || row.iso_currency_code !== saved.currency || !Number.isFinite(row.amount)
                            || !Number.isSafeInteger(cents) || Math.abs(cents-row.amount*100) > 0.000001
                            || saved.outflowCents !== cents)
                            throw new FinanceConflict("A transaction already has a verified source alias. Reprepare the existing transaction at this revision.");
                    }
                }
            }
            const merged = mergeData(current.data, data, (value.bundle as { importMode?: string }).importMode === "balance-observations-only");
            if (value.apply !== true)
                return {
                    added: merged.added,
                    possibleDuplicates: merged.possibleDuplicates,
                    accounts: data.accounts.length,
                    balanceObservations: data.balanceObservations?.length ?? 0,
                    capability: "finance-balance-observations-v1",
                    from: data.scope.from,
                    to: data.scope.to,
                    revision: current.revision,
                };
            if (value.expectedRevision !== current.revision)
                throw new FinanceConflict(
                    "Finances have changed. Refresh before confirming the import.",
                );
            await mkdir(join(this.directory, "sources"), { recursive: true });
            // Archive the exact complete source, including original dates, paths and extension fields; never publish it.
            try {
                await writeFile(
                    join(this.directory, "sources", hash + ".json"),
                    raw,
                    { flag: "wx", mode: 0o600 },
                );
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
            }
            const at = new Date().toISOString();
            const state: FinanceState = {
                ...current,
                data: merged.data,
                revision: randomUUID(),
                importedAt: at,
                imports: [
                    ...current.imports,
                    { hash, at, added: merged.added, collection: archivedFinanceCollection(value.bundle, merged.data.accounts.map(a => a.id)) },
                ],
            };
            if (current.data)
                await atomic(
                    join(
                        this.directory,
                        "before-" + current.revision + ".json",
                    ),
                    current,
                );
            await atomic(join(this.directory, "ledger.json"), state);
            return {
                state,
                added: merged.added,
                possibleDuplicates: merged.possibleDuplicates,
                alreadyImported: false,
            };
        });
    }
    /** Enrichment and native imports share this library's single writer and revision check. */
    private async reviewPlaidLabels(collection: unknown, apply: boolean, expectedRevision: unknown, reviewedToken: unknown) {
        const current = await this.read();
        if (!current.data) throw new Error("An established account register is required.");
        if (apply && expectedRevision !== current.revision)
            throw new FinanceConflict("Finances have changed. Review a new preview.");
        await readPlaidLabelAccountProof(this.directory,current,collection);
        const accounts = new Set((collection as {accounts:{accountId:string}[]}).accounts.map(a=>a.accountId));
        const index = await readPlaidIntakeIndex(this.directory, current,accounts);
        const plan = planPlaidIntake(current, collection, index);
        const archive = JSON.stringify({ schema: "familyhub.plaid-label-review.v1", collection, reviewed: plan.bindings, counts: plan.counts });
        if (Buffer.byteLength(archive) > 20_000_000) throw new Error("Plaid transaction evidence exceeds the archive limit.");
        const archiveHash = sha256(archive);
        const prior = current.plaidLabelReviews?.find(receipt => receipt.evidenceHash === plan.evidenceHash);
        const alreadyImported = prior !== undefined;
        const targetIds = new Set(plan.bindings.map(b=>b.ledgerId));
        if (plan.counts.added !== 0 || plan.transactions.length !== current.data.transactions.length || targetIds.size !== plan.bindings.length)
            throw new Error("Label review cannot add, remove or merge transactions.");
        const transactions = current.data.transactions.map((old,i) => {
            const next = plan.transactions[i];
            if (next.id !== old.id) throw new Error("Label review cannot change a transaction identity.");
            if (next.displayDescription === old.displayDescription) return old;
            if (!targetIds.has(old.id) || typeof next.displayDescription !== "string" || !next.displayDescription.trim())
                throw new Error("Uncorroborated display label.");
            return {...old,displayDescription:next.displayDescription};
        });
        // A replay of an older capture must never roll back a newer verified display label.
        if (!alreadyImported && plan.counts.relabelled) {
            const observedAt = Date.parse(plan.retrievedAt);
            const oldRows = new Map(current.data.transactions.map(row => [row.id, row]));
            const newRows = new Map(plan.transactions.map(row => [row.id, row]));
            for (const {ledgerId} of plan.bindings) {
                const previousAt = index.latestLabelAt.get(ledgerId);
                if (previousAt === undefined || observedAt > previousAt) continue;
                const old = oldRows.get(ledgerId)!, next = newRows.get(ledgerId)!;
                if ((old.displayDescription ?? old.description) !== (next.displayDescription ?? next.description))
                    throw new FinanceConflict("A conflicting label was observed at the same time or later. Review a newer Plaid capture.");
            }
        }
        const previousCounts = index.reviewsByEvidence.get(plan.evidenceHash);
        const counts = previousCounts ? { ...previousCounts, relabelled: 0, unchanged: previousCounts.matched,
            aliasesAdded: 0, aliasesAlreadyPresent: previousCounts.matched } : plan.counts;
        const previewToken = sha256(JSON.stringify([PLAID_LABEL_CAPABILITY, current.revision, prior?.archiveHash ?? archiveHash, counts]));
        const result = { capability: PLAID_LABEL_CAPABILITY, revision: current.revision, previewToken, archiveHash:prior?.archiveHash ?? archiveHash,
            evidenceHash: plan.evidenceHash, counts, alreadyImported };
        if (!apply) return result;
        if (reviewedToken !== previewToken)
            throw new FinanceConflict("The Plaid transaction preview changed. Review a new preview.");
        // Preserve the first approved observation even if the displayed label already matches.
        // Without that receipt its replay could undo a later label for the same original ID.
        if (alreadyImported || plan.bindings.length === 0) return result;
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(current.revision)) throw new Error("The current revision cannot be backed up safely.");
        const at = new Date().toISOString();
        const next: FinanceState = { ...current, data: { ...current.data, transactions },
            revision: randomUUID(), plaidLabelReviews: [...current.plaidLabelReviews ?? [], {archiveHash,evidenceHash:plan.evidenceHash,at}] };
        validateFinanceState(next);
        const ledger = join(this.directory, "ledger.json");
        const backup = join(this.directory, "before-" + current.revision + ".json");
        const original = await readFile(ledger);
        if (validateFinanceState(JSON.parse(original.toString("utf8"))).revision !== current.revision)
            throw new FinanceConflict("Finances have changed. Review a new preview.");
        // Keep the exact previous bytes. A retry may reuse only an identical backup.
        try { await writeFile(backup, original, {flag: "wx", mode: 0o600}); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        if (!(await readFile(backup)).equals(original)) throw new Error("The finance backup could not be verified.");
        const archiveDirectory = join(this.directory, "plaid-label-evidence");
        await archiveEvidence(archiveDirectory, archiveHash, archive);
        if (sha256(await readFile(join(archiveDirectory, archiveHash + ".json"))) !== archiveHash)
            throw new Error("The Plaid transaction archive could not be verified.");
        await atomic(ledger, next);
        if (!isDeepStrictEqual(await this.read(), JSON.parse(JSON.stringify(next))))
            throw new Error("Plaid transaction readback was inconclusive. Read the register before retrying.");
        return { ...result, revision: next.revision };
    }
    /** Called only within the normal import queue, against the same revision as the account proofs. */
    private async importTransactions(collection: TransactionCollection, apply: boolean, expectedRevision: unknown) {
        const current = await this.read();
        if (apply && expectedRevision !== current.revision)
            throw new FinanceConflict("Finances have changed. Refresh before confirming the import.");
        if (!current.data) throw new Error("An established account register is required.");
        const proof = await readFinanceRegisterBindings(this.directory, current);
        if (proof.unavailableArchiveCount) throw new Error("Transaction identity evidence is unavailable.");
        const {auditLedgerByPlaid} = await readPlaidLabelAudit(this.directory,current);
        const { bundle, run, scopeKeys, sourceKey } = prepareTransactionRefresh(collection, current, proof.bindings,auditLedgerByPlaid);
        const accountKeys = scopeKeys.map(k => createHash("sha256").update(k).digest("hex")).sort();
        const native = JSON.stringify(collection);
        const evidenceHash = createHash("sha256").update(native).digest("hex");
        // No raw account identifiers or transaction text are included in the coverage projection.
        const existing = current.transactionRefreshes ?? [];
        const receipts = updateTransactionReceipts(existing, {sourceKey, evidenceHash, retrievedAt: collection.retrievedAt, accountKeys, run});
        const gaps = receipts.filter(r => r.run.reasons.length).map(r => r.run);
        const status = run.reasons.length ? "partial" : "complete";
        let data = current.data;
        let archive: {raw: string; hash: string} | undefined;
        let newTransactionDigest = transactionFactsDigest([]);
        if (bundle) {
            const incoming = parseFinancePreparation(bundle);
            newTransactionDigest = transactionFactsDigest(incoming.transactions);
            const merged = mergeData(data, incoming);
            if (merged.possibleDuplicates || merged.added !== run.added)
                throw new FinanceConflict("Transaction identities require review.");
            // The other financial sections and coverage of legacy imports are independent.
            data = {...data, transactions: merged.data.transactions};
            const raw = JSON.stringify({...bundle, nativeTransactionEvidenceHash: evidenceHash});
            if (Buffer.byteLength(raw) > 20_000_000) throw new Error("Transaction evidence exceeds the archive limit.");
            archive = {raw, hash: createHash("sha256").update(raw).digest("hex")};
        }
        if (run.added && !archive) throw new Error("Missing transaction evidence.");
        const result = {sourceKey, evidenceHash, newTransactionDigest, archiveHash: archive?.hash ?? null,
            transactionRun: {...run, status}, added: run.added, possibleDuplicates: 0, revision: current.revision};
        const recorded = !archive && existing === receipts && existing.some(r => r.sourceKey === sourceKey);
        if (!apply) return {...result, alreadyImported: recorded};
        if (!archive && existing === receipts) return {...result, alreadyImported: recorded, superseded: !recorded, state: current};
        const at = new Date().toISOString();
        const next: FinanceState = {
            ...current, data, revision: randomUUID(), transactionRefreshes: receipts, transactionGaps: gaps,
            ...(archive ? {importedAt: at, imports: [...current.imports, {hash: archive.hash, at, added: run.added, collection: null}]} : {}),
        };
        validateFinanceState(next);
        await archiveEvidence(join(this.directory, "transaction-evidence"), evidenceHash, native);
        if (archive) await archiveEvidence(join(this.directory, "sources"), archive.hash, archive.raw);
        if (archive) await atomic(join(this.directory, "before-" + current.revision + ".json"), current);
        await atomic(join(this.directory, "ledger.json"), next);
        return {...result, revision: next.revision, state: next, alreadyImported: false};
    }
    change(value: FinanceChangeInput) {
        return this.serialized(async () => {
            const change = prepareFinanceChange(await this.read(), value);
            if (change.next) await atomic(join(this.directory, "ledger.json"), change.next);
            return change.response;
        });
    }
    decide(value: {
        id?: unknown;
        expectedRevision?: unknown;
        decision?: unknown;
    }) {
        return this.serialized(async () => {
            const state = await this.read();
            if (state.revision !== value.expectedRevision)
                throw new FinanceConflict(
                    "Another change was saved. Refresh before trying again.",
                );
            if (
                typeof value.id !== "string" ||
                !state.data?.transactions.some((r) => r.id === value.id)
            )
                throw new Error("Transaction not found.");
            const d = value.decision as FinanceDecision;
            if (
                !d ||
                !Object.hasOwn(natures, d.nature) ||
                !Object.hasOwn(expenseCategories, d.category) ||
                !decisionCategoryAllowed(d.category, d.nature) ||
                typeof d.note !== "string" ||
                d.note.length > 1000
            )
                throw new Error("Invalid decision.");
            const row = state.data.transactions.find((r) => r.id === value.id)!;
            if (
                (d.nature === "refund" && row.outflowCents >= 0) ||
                (d.nature === "expense" && row.outflowCents < 0)
            )
                throw new Error(
                    "The source debit or credit direction must be kept.",
                );
            const at = new Date().toISOString(),
                decision = {
                    nature: d.nature,
                    category: d.category,
                    note: d.note,
                    updatedAt: at,
                };
            const next: FinanceState = {
                ...state,
                revision: randomUUID(),
                decisions: { ...state.decisions, [value.id]: decision },
                decisionHistory: [
                    ...state.decisionHistory,
                    {
                        id: value.id,
                        previous: state.decisions[value.id] ?? null,
                        decision,
                        at,
                    },
                ],
            };
            await atomic(join(this.directory, "ledger.json"), next);
            return next;
        });
    }
}
