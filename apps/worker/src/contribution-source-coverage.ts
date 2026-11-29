import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import type { FinanceState } from "./finance-model.js";
import { readFinanceRegisterBindings, type FinanceRegisterBindings } from "./finance-register-bindings.js";
import { type SourceExpensesSnapshot, type SourceExpensesState } from "./finance-source-expenses-model.js";
import { prepareSourceExpenses } from "./finance-source-expenses-prepare.js";
import { FinanceSourceExpensesStore, sourceExpenseKey } from "./finance-source-expenses-store.js";
import { financeFeedQueries } from "./finances-full-feed.js";
import { contributionTransferReference } from "./contribution-inference.js";
import { normalizeInstitutionName, ownerRuleDestination, type OwnerTransferRules } from "./contribution-owner-rules.js";

type SourceAccount = { accountId: string; sourceKey: string };
type ArchiveScope = { from: string; through: string; collectedAt: string; keys: string[]; refreshAccountKeys?: Record<string,string>; snapshot?: SourceExpensesSnapshot };
export type ContributionSourceEvidence = {
    source: SourceExpensesState;
    bindings: FinanceRegisterBindings;
    canonicalReviewedReferences?: Record<string,{sourceAccountKey:string;reference:string|null}>;
    archives: ArchiveScope[];
    unavailableArchiveCount?: number;
    ownerEvidence?: {
        accounts: Map<string,string>;
        originals: Map<string, {sourceKey:string; kind:ReturnType<typeof ownerRuleDestination>; reference:string|null}>;
        pending: {sourceKey:string; date:string; currency:string; kind:ReturnType<typeof ownerRuleDestination>}[];
    };
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Called only for hash-verified successful register imports. A filtered or truncated import
 * can supply bindings but never certify full coverage or an empty goal. */
export function archiveGoalCoverage(bundle: Record<string, any>, now: Date): ArchiveScope {
    const proof = bundle.pluginEvidence;
    const plan = proof.plan;
    const pairs = Object.keys(plan.accounts).map(k => JSON.parse(k) as [string, string]);
    const keys = pairs.map(([item, account]) => sourceExpenseKey("account", item, account));
    const refreshAccountKeys = Object.fromEntries(pairs.map((pair, index) => [keys[index],hash(pair)]));
    const scope: ArchiveScope = { from:plan.from, through:plan.through, collectedAt:new Date(proof.retrievedAt).toISOString(), keys, refreshAccountKeys };
    const feed = bundle.pluginFeedEvidence;
    if (feed?.schema !== "familyhub.finances-full-feed.v1" || feed.retrievedAt !== proof.retrievedAt ||
        plan.retrievedAt !== proof.retrievedAt || hash(feed.evidence) !== feed.rawSha256) return scope;
    const native = feed.evidence.transactions;
    if (!native || hash(native.pages) !== proof.rawSha256 || !Array.isArray(native.query?.account_id?.val)) return scope;
    const query = { ...native.query, account_id:{ ...native.query.account_id, val:[...native.query.account_id.val].sort() } };
    if (!isDeepStrictEqual(query, financeFeedQueries(plan).transactions)) return scope;
    const origins: Record<string, any>[] = (feed.evidence.linkedAccounts?.institutions ?? [])
        .flatMap((institution: Record<string, any>) => institution.accounts ?? []).concat(feed.evidence.linkedAccounts?.manual_accounts ?? []);
    const accounts = pairs.map(([item, id]) => {
        const matching = origins.filter(a => a.item_id === item && a.account_id === id);
        const label = bundle.accounts.find((a: Record<string, any>) => a.accountId === plan.accounts[JSON.stringify([item,id])])?.alias;
        return matching.length === 1 ? {item_id:item, account_id:id, name:label} : null;
    });
    if (accounts.some(a => a === null) || new Set(pairs.map(pair=>pair[1])).size !== pairs.length) return scope;
    let count = 0;
    for (const {result} of native.pages) {
        if (!Array.isArray(result.items) || result.file_id != null || result.file_name != null ||
            !Number.isSafeInteger(result.result_count) || result.result_count !== result.items.length ||
            result.result_count > query.limit || (result.has_more && result.result_count === 0)) return scope;
        count += result.result_count;
    }
    const snapshot = prepareSourceExpenses({collectedAt:scope.collectedAt, accounts:accounts.filter(a=>a!==null), transactions:native}, now);
    if (snapshot.coverage.complete && snapshot.coverage.hasMore === false && snapshot.rows.length === count) scope.snapshot = snapshot;
    return scope;
}

export async function readContributionSourceEvidence(directory:string, state:FinanceState, now:Date, ownerRules?:OwnerTransferRules): Promise<ContributionSourceEvidence> {
    const archives: ArchiveScope[] = [];
    const observations = new Map<string,{sourceAccountKey:string;reference:string|null;nativeIds:Set<string>}>();
    const issuers = new Map<string,string|null>();
    const originals: NonNullable<ContributionSourceEvidence["ownerEvidence"]>["originals"] = new Map();
    const pending = new Map<string,{sourceKey:string;date:string;currency:string;kind:ReturnType<typeof ownerRuleDestination>;at:string;pending:boolean}>();
    let unreadable = 0;
    const proof = await readFinanceRegisterBindings(join(directory,"finances"), state, (bundle,bindings) => {
        if (ownerRules) {
            const feed = bundle.pluginFeedEvidence;
            if (feed?.schema === "familyhub.finances-full-feed.v1" && feed.retrievedAt === bundle.pluginEvidence.retrievedAt &&
                feed.evidence && hash(feed.evidence) === feed.rawSha256 &&
                Array.isArray(feed.evidence.transactions?.pages) && hash(feed.evidence.transactions.pages) === bundle.pluginEvidence.rawSha256) {
                for (const issuer of feed.evidence.linkedAccounts?.institutions ?? []) {
                    const names = [issuer.institution_name,issuer.name].map(normalizeInstitutionName).filter(Boolean);
                    if (!names.length) continue;
                    const name = new Set(names).size === 1 ? names[0] : null;
                    for (const account of issuer.accounts ?? []) {
                        if (typeof account.item_id !== "string" || typeof account.account_id !== "string") continue;
                        const key = sourceExpenseKey("account",account.item_id,account.account_id);
                        if (bindings.accounts[key]) issuers.set(key, issuers.has(key) && issuers.get(key)!==name ? null : name);
                    }
                }
            }
        }
        for (const page of bundle.pluginEvidence.pages) for (const row of page.result.items) {
            const nativeId = sourceExpenseKey("transaction",row.item_id,row.transaction_id,row.account_id);
            const id = bindings.transactions[nativeId];
            const sourceAccountKey = sourceExpenseKey("account",row.item_id,row.account_id);
            if (ownerRules && row.amount > 0) {
                const labels = [row.name,row.merchant_name].filter((s):s is string=>typeof s === "string");
                const kinds = labels.map(label=>ownerRuleDestination(ownerRules,label)).filter(Boolean);
                const references = new Set(labels.map(label=>contributionTransferReference(label.trim().replace(/\s+/g," ").toUpperCase())).filter(Boolean));
                const reference = references.values().next().value ?? null;
                const kind = references.size > 1 || new Set(kinds).size > 1 ? "ambiguous" : kinds[0] ?? null;
                const at = new Date(bundle.pluginEvidence.retrievedAt).toISOString();
                const seen = pending.get(nativeId);
                if (!seen || seen.at < at || (seen.at===at && row.pending)) {
                    pending.set(nativeId,{sourceKey:sourceAccountKey,date:row.date,currency:row.iso_currency_code,kind,at,pending:row.pending === true});
                }
                if (id && !row.pending) {
                    const prior = originals.get(id);
                    originals.set(id,{sourceKey:sourceAccountKey,reference,
                        kind:prior && (prior.sourceKey!==sourceAccountKey || prior.kind!==kind || prior.reference!==reference) ? "ambiguous" : kind});
                }
            }
            if (row.pending || !id) continue;
            const description = row.merchant_name || row.name;
            const reference = typeof description === "string" ? contributionTransferReference(description) : null;
            const existing = observations.get(id);
            if (!existing) observations.set(id,{sourceAccountKey,reference,nativeIds:new Set([nativeId])});
            else {
                if (existing.sourceAccountKey!==sourceAccountKey || existing.reference!==reference) existing.reference=null;
                existing.nativeIds.add(nativeId);
            }
        }
        try { archives.push(archiveGoalCoverage(bundle, now)); }
        catch { unreadable++; }
    });
    let source: SourceExpensesState = {revision:"empty",snapshots:[]};
    try { source = await new FinanceSourceExpensesStore(directory).read(now); }
    catch { unreadable++; }
    const canonicalReviewedReferences: NonNullable<ContributionSourceEvidence["canonicalReviewedReferences"]> = Object.create(null);
    const ledger = new Map(state.data?.transactions.map(t=>[t.id,t]) ?? []);
    for (const [id,{sourceAccountKey,reference,nativeIds}] of observations) {
        const matches = nativeIds.size===1 && proof.bindings.accounts[sourceAccountKey]===ledger.get(id)?.accountId &&
            [...nativeIds].every(key=>proof.bindings.transactions[key]===id);
        canonicalReviewedReferences[id]={sourceAccountKey,reference:matches?reference:null};
    }
    const ownerAccounts = new Map<string,string>();
    if (ownerRules) for (const [key,issuer] of issuers) {
        const accountId = proof.bindings.accounts[key];
        if (issuer !== normalizeInstitutionName(ownerRules.institution) || !accountId) continue;
        // A second provider identity bound to this account makes statement-only labels ambiguous.
        if (Object.values(proof.bindings.accounts).filter(value=>value===accountId).length===1) ownerAccounts.set(accountId,key);
    }
    for (const [id,original] of originals) {
        const observed = observations.get(id);
        if (!observed || observed.nativeIds.size !== 1 ||
            proof.bindings.transactions[[...observed.nativeIds][0]] !== id ||
            ownerAccounts.get(ledger.get(id)?.accountId ?? "") !== original.sourceKey) original.kind="ambiguous";
    }
    return {source, bindings:proof.bindings, archives, canonicalReviewedReferences, unavailableArchiveCount:unreadable + proof.unavailableArchiveCount,
        ...(ownerRules ? {ownerEvidence:{accounts:ownerAccounts,originals,pending:[...pending].filter(([key,row])=>row.pending &&
            !archives.some(a=>a.snapshot && a.keys.includes(row.sourceKey) && a.from<=row.date && a.through>=row.date &&
                a.collectedAt>row.at && !a.snapshot.rows.some(r=>r.sourceKey===key && r.pending))).map(([,row])=>row)}} : {})};
}

export function sourceGoalCoverage(state:FinanceState, sources:SourceAccount[], from:string, through:string,
    evidence?:ContributionSourceEvidence): boolean {
    if (!state.data || !evidence || evidence.unavailableArchiveCount || !sources.length) return false;
    const overlaps = (gap:{from:string;through:string}) => gap.from <= through && gap.through >= from;
    if (!state.transactionRefreshes && state.transactionGaps?.some(overlaps)) return false;
    const unresolved = state.transactionRefreshes?.filter(receipt => receipt.run.reasons.length && overlaps(receipt.run)) ?? [];
    const ledger = new Map(state.data.transactions.map(t=>[t.id,t]));
    return sources.every(({accountId,sourceKey}) => {
        if (evidence.bindings.accounts[sourceKey] !== accountId) return false;
        const relevant = evidence.archives.filter(a=>a.keys.includes(sourceKey) && a.from <= through && a.through >= from);
        const lastFull = relevant.filter(a=>a.snapshot && a.from <= from && a.through >= through && a.collectedAt.slice(0,10) >= through)
            .sort((a,b)=>b.collectedAt.localeCompare(a.collectedAt))[0];
        if (!lastFull) return false;
        const refreshKey = lastFull.refreshAccountKeys?.[sourceKey];
        if (unresolved.some(receipt => !refreshKey || !receipt.accountKeys.length || receipt.accountKeys.includes(refreshKey))) return false;
        const current = relevant.filter(a=>a.collectedAt >= lastFull.collectedAt)
            .sort((a,b)=>b.collectedAt.localeCompare(a.collectedAt));
        const seen = new Map<string,string>();
        for (const a of current) {
            if (!a.snapshot) return false;
            for (const other of current) {
                if (other===a || other.collectedAt!==a.collectedAt || !other.snapshot) continue;
                const overlapFrom=[a.from,other.from,from].sort().at(-1)!, overlapThrough=[a.through,other.through,through].sort()[0];
                const overlap=(s:SourceExpensesSnapshot)=>s.rows.filter(r=>r.accountSourceKey===sourceKey && r.date>=overlapFrom && r.date<=overlapThrough);
                if (!isDeepStrictEqual(overlap(a.snapshot),overlap(other.snapshot))) return false;
            }
            for (const row of a.snapshot.rows) {
                if (row.accountSourceKey !== sourceKey || row.date < from || row.date > through || row.pending) continue;
                if (current.some(newer=>newer.collectedAt>a.collectedAt && newer.from<=row.date && newer.through>=row.date)) continue;
                const saved = ledger.get(evidence.bindings.transactions[row.sourceKey]);
                if (!saved || saved.status !== "posted" || saved.accountId !== accountId ||
                    (seen.has(saved.id) && seen.get(saved.id)!==row.sourceKey) ||
                    saved.currency !== row.currency || saved.date !== row.date || saved.outflowCents !== row.outflowCents) return false;
                if (saved.description !== row.description) {
                    const original=evidence.canonicalReviewedReferences?.[saved.id], storedReference=contributionTransferReference(saved.description);
                    if (original?.sourceAccountKey!==sourceKey || !original.reference || original.reference!==contributionTransferReference(row.description) ||
                        (storedReference!==null && storedReference!==original.reference)) return false;
                }
                seen.set(saved.id,row.sourceKey);
            }
        }
        if (state.data!.transactions.some(t=>t.accountId===accountId && t.status==="posted" &&
            t.date>=from && t.date<=through && !seen.has(t.id))) return false;
        // Later saved source observations may reveal a gap. Their own complete flag has
        // no per-page cardinality, so only matching counted originals can certify them.
        return evidence.source.snapshots.every(s => !s.query.accountSourceKeys.includes(sourceKey) ||
            s.query.through < from || s.query.from > through || s.collectedAt < lastFull.collectedAt ||
            (s.coverage.complete && s.coverage.hasMore===false && !s.coverage.warningCodes.length &&
            current.some(a=>a.snapshot && a.collectedAt===s.collectedAt && a.from===s.query.from &&
                a.through===s.query.through && isDeepStrictEqual(a.snapshot.rows.filter(r=>r.accountSourceKey===sourceKey),
                    s.rows.filter(r=>r.accountSourceKey===sourceKey)))));
    });
}

export const describesReversal = (label:string) => /\b(?:reversal|reversed|voided|cancelled|canceled|annulation|contrepassation)\b/i.test(label);
export function sourceReversals(sources: SourceAccount[], today:string, evidence?:ContributionSourceEvidence) {
    const latest = new Map<string,string>();
    if (!evidence) return latest;
    const accounts = new Map(sources.filter(s=>evidence.bindings.accounts[s.sourceKey]===s.accountId).map(s=>[s.sourceKey,s.accountId]));
    const snapshots = [...evidence.source.snapshots, ...evidence.archives.flatMap(a=>a.snapshot?[a.snapshot]:[])];
    for (const snapshot of snapshots) for (const row of snapshot.rows) {
        const account = accounts.get(row.accountSourceKey);
        if (!account || row.outflowCents >= 0 || row.date > today || !describesReversal(row.description)) continue;
        const key = JSON.stringify([account,row.currency,-row.outflowCents]);
        if ((latest.get(key) ?? "") < row.date) latest.set(key,row.date);
    }
    return latest;
}

/** Only an existing stable source binding can contradict a canonical identity. */
export function contradictedSourceTransactions(state:FinanceState,sources:SourceAccount[],today:string,evidence?:ContributionSourceEvidence) {
    const uncertain = new Set<string>();
    if (!evidence || !state.data) return uncertain;
    const accounts = new Map(sources.filter(s=>evidence.bindings.accounts[s.sourceKey]===s.accountId).map(s=>[s.sourceKey,s.accountId]));
    const ledger = new Map(state.data.transactions.map(t=>[t.id,t]));
    const seen = new Map<string,string>();
    const snapshots = [...evidence.source.snapshots, ...evidence.archives.flatMap(a=>a.snapshot?[a.snapshot]:[])].sort((a,b)=>a.collectedAt.localeCompare(b.collectedAt));
    for (const snapshot of snapshots) for (const row of snapshot.rows) {
        const id=evidence.bindings.transactions[row.sourceKey], saved=ledger.get(id), account=accounts.get(row.accountSourceKey);
        if (!saved || !account || row.date>today) continue;
        if (seen.get(id)!==snapshot.collectedAt) uncertain.delete(id);
        const reference=evidence.canonicalReviewedReferences?.[id]?.reference ?? contributionTransferReference(saved.description);
        if (row.pending || saved.accountId!==account || saved.currency!==row.currency || saved.date!==row.date ||
            saved.outflowCents!==row.outflowCents || (reference!==null && reference!==contributionTransferReference(row.description))) uncertain.add(id);
        seen.set(id,snapshot.collectedAt);
    }
    return uncertain;
}
