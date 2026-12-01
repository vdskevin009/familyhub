import { SkeletonList } from "../ui/primitives";
import { displayFinanceError } from "../finance-error-copy";
import { useFinanceAccountHistory } from "../use-finance-account-history";
import FinanceMonthlyAccounts from "./FinanceMonthlyAccounts";
import FinancePlaidConnections from "./FinancePlaidConnections";
import { useFinanceAccountCaptures } from "../use-finance-account-captures";
import { initialAccountSelection, type MonthlyAccountSelection } from "../finance-monthly-accounts";
import ContributionsView from "./ContributionsView";
import WeeklySpending from "./WeeklySpendingDetail";
import { useDashboardContributions } from "../useDashboardContributions";
import { GoalProgressSummary } from "../ui/GoalProgressSummary";
import { contributionGaps } from "../contributions";
import FinanceRegisterSources, { RegisterProvenance } from "./FinanceRegisterSources";
import { reconcileFinanceRegister, filterFinanceRegister, transactionLabel, transactionMatchesSearch } from "../finance-register";
import { useFinanceRegisterBindings } from "../use-finance-register-bindings";
import {useSourceExpenses} from "../use-source-expenses";
import { useEffect, useMemo, useRef, useState } from "react";
import CategoryPayments, { type InlineEntry, type InlineResult } from "./CategoryPayments";
import { byAmountDescending, sortedExpenseCategories } from "../finance-order";
import FinanceTrends from "./FinanceTrends";
import { trendEntryMonth } from "../finance-trend-attribution";
import { localToday, monthEnd, spendingTrend } from "../finance-trends";
import { gapsInPeriod, transactionPeriod } from "../finance-import-coverage";
import FinanceImportNotice from "./FinanceImportNotice";
import { RefreshCw, Upload } from "lucide-react";
import type { HubState } from "../state";
import type { AppView } from "../types";
import { PageHeader, Notice, Sheet } from "../ui/primitives";
import { fetchFinances, importFinances, saveFinanceChange } from "../worker";
import { applyFinanceDelta } from "../finance-edits";
import { categoryScope, financeUndoOptions } from "../../../worker/src/finance-category-match";
import {
    expenseCategories,
    decisionCategoryAllowed,
    natures,
    summarizeSpending,
    classifiedRows,
    investmentCashFlows,
    recurringObservations,
    type ExpenseCategory,
    type Nature,
    type Evidence,
    type FinanceState,
    type FinanceDecision,
} from "../../../worker/src/finance-model";
import { benchmarkMeta, benchmarkProfiles } from "../finance-benchmarks";
import { calendarPeriod, defaultPeriod } from "../finance-periods";
import PeriodNavigator from "./PeriodNavigator";
import FinanceScope from "./FinanceScope";
import ReceivedBalanceEvolution from "./ReceivedBalanceEvolution";
import { latestBalanceObservation } from "../../../worker/src/finance-observations";
import { displayFinanceCapture, FinanceCollectionNote } from "./FinanceCollectionNote";
import FinanceSourceInventory from "./FinanceSourceInventory";
import FinanceReceivedAccounts from "./FinanceReceivedAccounts";
import { useFinanceSourceInventory } from "../use-finance-source-inventory";
import "../finance-source-inventory.css";
import InfoPopover from "../ui/InfoPopover";
import "../compact-finances.css";
import "../finance-journeys.css";
import "../finance-visual.css";
const money = (cents: number, currency = "CAD") =>
    new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(
        cents / 100,
    );
const displayDate = (s: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(s)
        ? new Date(s + "T12:00:00Z").toLocaleDateString("en-CA")
        : s;
function Sources({ sources }: { sources: Evidence[] }) {
    return (
        <details className="finance-evidence">
            <summary>Sources and evidence</summary>
            {sources.map((s, i) => (
                <p key={i}>
                    <strong>{s.name}</strong>
                    {s.record ? ` · ligne ${s.record}` : ""}
                    {s.page ? ` · page ${s.page}` : ""}
                    {s.detail && <span>{s.detail}</span>}
                    {s.sha256 && <code>SHA-256 : {s.sha256}</code>}
                </p>
            ))}
        </details>
    );
}
function Bars({
    values,
    onSelect,
    currency = "CAD",
    scale,
    signed = values.some(value => value.cents !== null && value.cents < 0),
}: {
    values: { id: string; label: string; cents: number | null; note?: string }[];
    onSelect?: (id: string) => void;
    currency?: string;
    scale?: number;
    signed?: boolean;
}) {
    const max = scale ?? Math.max(1, ...values.map((v) => Math.abs(v.cents ?? 0)));
    return (
        <>
        {signed && <p className="finance-signed-legend" aria-hidden="true"><span>Refunds</span><span>0</span><span>Spending</span></p>}
        <ul className={`finance-bars${signed ? " finance-bars-signed" : ""}`}>
            {values.map((v) => (
                <li key={v.id}>
                    <button
                        type="button"
                        data-finance-bar={v.id}
                        disabled={!onSelect}
                        onClick={() => onSelect?.(v.id)}
                    >
                        <span className="finance-bar-label">
                            <span>
                                {v.label}
                                {v.note && <small>{v.note}</small>}
                            </span>
                            <strong>{v.cents === null ? "Not established" : money(v.cents, currency)}</strong>
                        </span>
                        <span className="finance-bar-track" aria-hidden="true">
                            {v.cents !== null && <span
                                className={v.cents < 0 ? "negative" : ""}
                                style={{
                                    width:
                                        (Math.abs(v.cents) / max) * (signed ? 50 : 100) + "%",
                                    ...(signed ? { left: `${v.cents < 0 ? 50 - Math.abs(v.cents) / max * 50 : 50}%` } : {}),
                                }}
                            />}
                        </span>
                    </button>
                </li>
            ))}
        </ul>
        </>
    );
}
function Benchmarks({
    state,
    from,
    to,
    account,
    currency,
}: {
    state: FinanceState;
    from: string;
    to: string;
    account: string;
    currency: string;
}) {
    const [profileId, setProfile] = useState("families");
    const profile = benchmarkProfiles.find((p) => p.id === profileId)!;
    const summary = summarizeSpending(state, from, to, account);
    const complete =
        currency === "CAD" &&
        !gapsInPeriod(state.transactionGaps, from, to).length &&
        summary.months.length > 0 &&
        summary.months.every((m) => m.full) &&
        !account &&
        summary.unreviewedCount === 0 &&
        summary.reviewCount === 0;
    return (
        <section className="surface view-stack">
            <h2>Spending benchmarks</h2>
            <label>
                Reference population
                <select
                    value={profileId}
                    onChange={(e) => setProfile(e.target.value)}
                >
                    {benchmarkProfiles.map((p) => (
                        <option key={p.id} value={p.id}>
                            {p.label}
                        </option>
                    ))}
                </select>
            </label>
            <p>
                {benchmarkMeta.year} annual averages divided by 12, in 2023 dollars. Revised on {benchmarkMeta.released}. These are descriptive benchmarks, not budget targets.
            </p>
            <p className="muted">
                The survey does not give figures specifically for two adults and a 15-month-old in North or West Vancouver. {profile.geography} ·{" "}
                {profile.population}. Figures are not adjusted for inflation or household size.
            </p>
            <div className="finance-benchmark-head">
                <span>Category</span>
                <span>Monthly benchmark</span>
                <span>Your monthly average</span>
            </div>
            {profile.values.map((v) => {
                const own = summary.categories.find((c) => c.key === v.key);
                const comparable =
                    complete &&
                    own &&
                    own.count > 0 &&
                    v.annual !== null &&
                    !["health", "recreation"].includes(v.key);
                return (
                    <div className="finance-benchmark-row" key={v.key}>
                        <span>{v.label}</span>
                        <strong>
                            {v.annual === null
                                ? "Unavailable (F)"
                                : money((v.annual * 100) / 12)}
                        </strong>
                        <span>
                            {comparable
                                ? money(own.cents / summary.months.length)
                                : "Comparison unavailable"}
                        </span>
                    </div>
                );
            })}
            {!complete && (
                <p className="muted">
                    A personal comparison needs full months, all accounts and reviewed transactions. Categories must match the survey definitions.
                </p>
            )}
            <details>
                <summary>Definitions, limitations and sources</summary>
                <div className="view-stack">
                    <p>
                        The average includes households with no spending in the category. It is not a median or a cost per child. Groups are not combined.
                    </p>
                    <p>
                        Housing includes energy, the principal residence and other accommodation. Transportation includes net vehicle purchases and travel. Child care and communications are already included in household operations. Energy and water are already included in housing. Do not add these rows together.
                    </p>
                    <p>
                        Groceries exclude non-food items; restaurant spending excludes alcohol. A supermarket description does not establish what was purchased. Health and recreation need further reconciliation for refunds and included services. Values marked F are too unreliable to publish.
                    </p>
                    <p>
                        Mortgage payments retain both principal and interest. Taxes, investments, transfers and contributions are not current consumption in the survey. No overall ratio is calculated.
                    </p>
                    <p>
                        <a href={profile.url} target="_blank" rel="noreferrer">
                            Statistics Canada · Table {profile.table}
                        </a>{" "}
                        ·{" "}
                        <a
                            href={benchmarkMeta.methodology}
                            target="_blank"
                            rel="noreferrer"
                        >
                            Methodology
                        </a>{" "}
                        ·{" "}
                        <a
                            href={benchmarkMeta.revision}
                            target="_blank"
                            rel="noreferrer"
                        >
                            Revision
                        </a>
                    </p>
                    <ul>
                        {profile.values.map((v) => (
                            <li key={v.key}>
                                {v.sourceCategory} :{" "}
                                {v.annual === null ? "F" : `${v.annual} CAD/an`}{" "}
                                ({v.vector})
                            </li>
                        ))}
                    </ul>
                </div>
            </details>
        </section>
    );
}
export default function FinancesView({
    hub,
    onNavigate,
    onOpenTarget,
    initialTab,
}: {
    hub: HubState;
    initialTab?: "contributions";
    onNavigate: (view: AppView) => void;
    onOpenTarget?: (href: string) => void;
}) {
    const sourceInventory = useFinanceSourceInventory(hub.worker);
    const accountCaptures = useFinanceAccountCaptures(hub.worker);
    const plaidScope = useMemo(() => crypto.randomUUID(), [hub.worker.Endpoint, hub.worker.ApiKey]);
    const accountHistory = useFinanceAccountHistory(hub.worker);
    const [accountSelection, setAccountSelection] = useState<MonthlyAccountSelection>(initialAccountSelection);
    useEffect(() => { setAccountSelection(initialAccountSelection); }, [hub.worker.Endpoint, hub.worker.ApiKey]);
    const [historicalAccountsOpen, setHistoricalAccountsOpen] = useState<boolean | null>(null);
    const sourceExpenses = useSourceExpenses(hub.worker);
    const [state, setState] = useState<FinanceState | null>(null),
        [tab, setTab] = useState<"expenses" | "investments" | "trends" | "contributions" | "weekly">(() => {
            const query = new URLSearchParams(location.search);
            if (query.has("record")) return "expenses";
            if (initialTab) return initialTab;
            const linked = query.get("tab");
            if (linked === "weekly" || linked === "trends" || linked === "contributions" || linked === "investments" || linked === "expenses") return linked;
            return query.has("from") ? "expenses" : "investments";
        });
    const [weeklyRefresh, setWeeklyRefresh] = useState(0);
    const [registerReadFailed, setRegisterReadFailed] = useState(false);
    const goals = useDashboardContributions(hub.worker, weeklyRefresh, tab === "weekly");
    const goalScope = useMemo(() => ({}), [hub.worker.Endpoint, hub.worker.ApiKey]);
    const [trendMonth, setTrendMonth] = useState(trendEntryMonth);
    const [operationsOpen, setOperationsOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    function openImport() { setError(""); setImportOpen(true); }
    function switchSpending(view: "expenses" | "weekly") {
        if (tab === view) return;
        setTab(view); setOperationsOpen(false); setCategoryPayments(null);
        const url = new URL(location.href);
        url.searchParams.set("tab", view);
        url.searchParams.delete("record");
        history.replaceState(history.state, "", url);
    }
    const [operationSort, setOperationSort] = useState<"date" | "amount">("date");
    function showOperations() { setOperationsOpen(true); requestAnimationFrame(() => document.getElementById("finance-operations-title")?.focus()); }
    function closeOperations() { setOperationsOpen(false); requestAnimationFrame(() => document.getElementById("finance-open-operations")?.focus()); }
    const [error, setError] = useState(""),
        [message, setMessage] = useState(""),
        [busy, setBusy] = useState(false),
        [loading, setLoading] = useState(false);
    const [currency, setCurrency] = useState("CAD");
    const [operationScope, setOperationScope] = useState<"expenses" | "excluded">("expenses");
    const [from, setFrom] = useState(""),
        [to, setTo] = useState(""),
        [account, setAccount] = useState(""),
        [category, setCategory] = useState(""),
        [search, setSearch] = useState(""),
        [reviewOnly, setReviewOnly] = useState(false),
        [page, setPage] = useState(0);
    const [editing, setEditing] = useState<string | null>(null),
        [decision, setDecision] = useState<FinanceDecision>({
            nature: "expense",
            category: "other",
            note: "",
            updatedAt: "",
        });
    const [categoryPayments, setCategoryPayments] = useState<ExpenseCategory | null>(null);
    const savingDecision = useRef(false);
    const inlineAttempt = useRef<{ intent: string; requestId: string; input: object } | null>(null);
    const categoryQueue = useRef<string[] | null>(null);
    const [allSameName, setAllSameName] = useState(false), [staleDraft, setStaleDraft] = useState(false);
    const attempt = useRef<{ intent: string; requestId: string } | null>(null);
    const categoryTrigger = useRef<HTMLElement | null>(null);
    function openCategory(category: ExpenseCategory) {
        categoryTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setCategoryPayments(category);
    }
    function closeCategory() {
        setCategoryPayments(null);
        requestAnimationFrame(() => {
            // A saved category can move out of the leading five; return to it without focusing a hidden control.
            const current = tab === "expenses" ? [...document.querySelectorAll<HTMLButtonElement>(".finance-expense-charts [data-finance-bar]")].find(el => el.dataset.financeBar === categoryPayments) : null;
            if (current) {
                const disclosure = current.closest<HTMLDetailsElement>(".finance-more-categories");
                if (disclosure) disclosure.open = true;
                current.focus();
            } else if (categoryTrigger.current?.isConnected && categoryTrigger.current.getClientRects().length) categoryTrigger.current.focus();
            else (document.querySelector<HTMLElement>(tab === "trends" ? "#trends-month-title, .trend-months button.selected" : ".finance-expense-charts [data-finance-bar]") ?? document.querySelector<HTMLElement>(".finance-category-total button"))?.focus();
        });
    }
    const [bundle, setBundle] = useState<unknown>(null),
        [preview, setPreview] = useState<Awaited<
            ReturnType<typeof importFinances>
        > | null>(null),
        [investmentAccount, setInvestmentAccount] = useState("");
    const [investmentDetail, setInvestmentDetail] = useState(false);
    function openInvestment(id: string) {
        setInvestmentAccount(id); setInvestmentDetail(true);
        requestAnimationFrame(() => document.getElementById("investment-detail-title")?.focus());
    }
    function closeInvestment() {
        if (data && selected && !latestBalanceObservation(data, selected.id)) setHistoricalAccountsOpen(true);
        setInvestmentDetail(false);
        requestAnimationFrame(() => [...document.querySelectorAll<HTMLButtonElement>("[data-investment-account]")].find(el => el.dataset.investmentAccount === selected?.id)?.focus());
    }
    const paired = Boolean(hub.worker.Endpoint && hub.worker.ApiKey);
    const openedLink = useRef(false);
    const initialize = (s: FinanceState) => {
        setRegisterReadFailed(false);
        setState(s);
        if (s.data && !from) {
            const observed = transactionPeriod(s, localToday())!;
            const period = observed.to > s.data.scope.to ? calendarPeriod(Number(observed.to.slice(0, 4)), Number(observed.to.slice(5, 7))) : defaultPeriod(s.data.scope);
            setFrom(period.from); setTo(period.to);
        }
        if (!openedLink.current && s.data) {
            openedLink.current = true;
            const query = new URLSearchParams(location.search), record = query.get("record");
            if (record) {
                const row = s.data.transactions.find(r => r.id === record);
                if (row) { const period = calendarPeriod(Number(row.date.slice(0, 4)), Number(row.date.slice(5, 7))); setFrom(period.from); setTo(period.to); setCurrency(row.currency); openDecision(record, s); }
                else setMessage("The linked transaction is not in the loaded sources.");
            }
            if (!record && query.get("tab") === "investments") { setInvestmentAccount(query.get("account") ?? ""); setInvestmentDetail(Boolean(query.get("account"))); }
            const start = query.get("from"), end = query.get("to");
            if (start && end && /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start <= end && Date.parse(end) - Date.parse(start) < 366 * 86400000) { setFrom(start); setTo(end); setTrendMonth(start.slice(0,7)); }
            const linkedCurrency = query.get("currency");
            if (linkedCurrency && s.data.transactions.some(row => row.currency === linkedCurrency)) setCurrency(linkedCurrency);
        }
    };
    useEffect(() => {
        let cancelled = false;
        openedLink.current = false;
        setRegisterReadFailed(false);
        setState(null);
        setError("");
        if (!paired) return;
        setLoading(true);
        void fetchFinances(hub.worker)
            .then((s) => {
                if (!cancelled) initialize(s);
            })
            .catch((e) => {
                if (!cancelled) { setRegisterReadFailed(true); setError(displayFinanceError(e.message)); }
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [hub.worker.Endpoint, hub.worker.ApiKey]);
    useEffect(
        () => setPage(0),
        [from, to, account, currency, category, search, reviewOnly, operationScope, operationSort],
    );
    async function refresh() {
        if (tab === "weekly") setWeeklyRefresh(id => id + 1);
        setMessage("");
        setLoading(true);
        setError("");
        void sourceInventory.reload();
        void accountCaptures.reload();
        void accountHistory.reload();
        void sourceExpenses.reload();
        bindingRead.reload();
        try {
            initialize(await fetchFinances(hub.worker));
            setMessage("Saved data was reloaded from the PC. No new bank connection was made.");
        } catch (e) {
            setRegisterReadFailed(true);
            setError(displayFinanceError((e as Error).message));
        } finally {
            setLoading(false);
        }
    }
    async function readImport(file?: File) {
        if (!file) return;
        setError("");
        setPreview(null);
        setBundle(null);
        if (file.size > 20_000_000) {
            setError("The file is too large. The limit is 20 MB.");
            return;
        }
        setBusy(true);
        try {
            const input = JSON.parse(await file.text());
            const result = await importFinances(
                hub.worker,
                input,
                state?.revision ?? "empty",
            );
            setBundle(input);
            setPreview(result);
        } catch (e) {
            setError(displayFinanceError((e as Error).message));
        } finally {
            setBusy(false);
        }
    }
    async function applyImport() {
        if (!bundle || !preview) return;
        setBusy(true);
        setError("");
        try {
            const result = await importFinances(
                hub.worker,
                bundle,
                preview.revision ?? state?.revision ?? "empty",
                true,
            );
            if (result.state) initialize(result.state);
            setMessage(
                result.alreadyImported
                    ? "This file has already been imported."
                    : preview.balanceObservations ? `${preview.balanceObservations} received balances saved. History was kept.` : `${result.added} transactions added to your PC. Original sources were kept.`,
            );
            setBundle(null);
            setPreview(null);
            setImportOpen(false);
        } catch (e) {
            setError(displayFinanceError((e as Error).message));
        } finally {
            setBusy(false);
        }
    }
    async function saveDecision(next = false) {
        if (!editing || !state || savingDecision.current || staleDraft) return;
        savingDecision.current = true;
        setBusy(true);
        setError("");
        let confirmed = false;
        // Preserve the original review order even if saving changes a row's category.
        const queue = categoryQueue.current;
        // Both Save and Save & Next use the same bulk decision and atomic worker write.
        // Skip the entire explicitly affected group when advancing: otherwise the category
        // drill-down could immediately reopen a row just saved by this bulk operation.
        const bulkScope = allSameName ? categoryScope(state, editing, decision, classified) : null;
        const affectedIds = new Set(bulkScope?.affected.map(row => row.id) ?? [editing]);
        const ids = queue ?? rows.map(row => row.id);
        const currentIndex = ids.indexOf(editing);
        const candidates = queue
            ? ids.slice(currentIndex + 1)
            : [...ids.slice(currentIndex + 1), ...ids.slice(0, Math.max(currentIndex, 0))];
        try {
            setMessage("");
            const input = { kind: "decision", id: editing, decision, allSameName, ...(bulkScope ? { expectedCount: bulkScope.affected.length } : {}) };
            const intent = JSON.stringify(input);
            if (attempt.current?.intent !== intent) attempt.current = { intent, requestId: crypto.randomUUID() };
            const requestId = attempt.current.requestId;
            const result = await saveFinanceChange(hub.worker, { ...input, requestId, expectedRevision: state.revision });
            if (result.operation?.id !== requestId || !result.revision || !Array.isArray(result.history)) throw new Error("Your PC did not confirm the save.");
            confirmed = true;
            const saved = result.refreshRequired ? await fetchFinances(hub.worker) : applyFinanceDelta(state, result, requestId);
            setState(saved);
            attempt.current = null;
            const present = new Set(saved.data?.transactions.map(row => row.id) ?? []);
            const following = next ? candidates.find(id => present.has(id) && !affectedIds.has(id) && (queue !== null || !saved.decisions[id])) : undefined;
            if (following) openDecision(following, saved, queue ?? undefined); else setEditing(null);
            setMessage(result.operation.count === 1 ? "Decision saved on your PC." : `${result.operation.count} decisions saved on your PC.`);
        } catch (e) {
            setError(displayFinanceError((e as Error).message));
            if (confirmed || (e as Error & { status?: number }).status === 409) setStaleDraft(true);
            if (confirmed) setMessage("Decision saved. Reload from your PC before continuing.");
        } finally {
            savingDecision.current = false;
            setBusy(false);
        }
    }
    async function saveInline(entries: InlineEntry[], sameName: boolean, progress: (done: string[]) => void): Promise<InlineResult> {
        if (!state || savingDecision.current) return { done: [], error: "A save is already in progress." };
        savingDecision.current = true; setBusy(true); setError(""); setMessage("");
        let current = state, confirmed = false;
        const done = new Set<string>();
        try {
            if (sameName) {
                const categories = new Map<string, ExpenseCategory>();
                for (const entry of entries) {
                    const group = categoryScope(current, entry.id, { ...entry, note: current.decisions[entry.id]?.note ?? "", updatedAt: "" });
                    for (const row of group.affected) {
                        if (categories.has(row.id) && categories.get(row.id) !== entry.category) throw new Error("Two selections with the same name have different categories. Pick one category or turn off matching by name.");
                        categories.set(row.id, entry.category);
                    }
                }
            }
            const grouped = new Set<string>();
            for (const entry of entries) {
                if (done.has(entry.id)) continue;
                confirmed = false;
                const decision: FinanceDecision = { nature: entry.nature, category: entry.category, note: current.decisions[entry.id]?.note ?? "", updatedAt: "" };
                const group = sameName && !grouped.has(entry.id) ? categoryScope(current, entry.id, decision) : null;
                const input = { kind: "decision", id: entry.id, decision, allSameName: Boolean(group), ...(group ? { expectedCount: group.affected.length } : {}) };
                const intent = JSON.stringify({ entry, sameName, note: decision.note });
                if (inlineAttempt.current?.intent !== intent) inlineAttempt.current = { intent, requestId: crypto.randomUUID(), input };
                // Preserve the exact failed payload as well as its ID, even after an earlier
                // same-name step fulfilled peers and changed this step's derived scope.
                const requestId = inlineAttempt.current.requestId;
                const result = await saveFinanceChange(hub.worker, { ...inlineAttempt.current.input, expectedRevision: current.revision, requestId });
                if (result.operation?.id !== requestId || !result.revision || !Array.isArray(result.history)) throw new Error("Your PC did not confirm the save. Try the same selection again.");
                confirmed = true;
                current = result.refreshRequired ? await fetchFinances(hub.worker) : applyFinanceDelta(current, result, requestId);
                const affected = current.decisionHistory.filter(e => e.operationId === requestId).map(e => e.id);
                if (!affected.length) throw new Error("Decision confirmed. Refresh the history before continuing.");
                affected.forEach(id => {
                    grouped.add(id);
                    const requested = entries.find(e => e.id === id), saved = current.decisions[id];
                    if (!requested || (saved?.nature === requested.nature && saved.category === requested.category)) done.add(id);
                });
                setState(current); inlineAttempt.current = null; progress([...done]);
                if (result.refreshRequired) throw new Error("Newer decisions were kept. Refresh and review the rest of the batch. No older decisions were reapplied.");
            }
            return { done: [...done] };
        } catch (e) {
            return { done: [...done], error: (confirmed ? "Save confirmed. Refresh decisions before continuing. " : "") + displayFinanceError((e as Error).message), stale: confirmed || (e as Error & { status?: number }).status === 409 };
        } finally { savingDecision.current = false; setBusy(false); }
    }
    async function reloadInline() {
        const saved = await fetchFinances(hub.worker);
        setState(saved); inlineAttempt.current = null; attempt.current = null; setStaleDraft(false);
    }
    const data = state?.data;
    const bindingRead = useFinanceRegisterBindings(hub.worker, state?.revision);
    const emptyState = useMemo<FinanceState>(()=>({schema:1,revision:"empty",data:null,importedAt:null,decisions:{},decisionHistory:[],imports:[]}),[]);
    const unified = useMemo(()=>reconcileFinanceRegister(state ?? emptyState, sourceExpenses.snapshots, bindingRead.value?.bindings),[state,emptyState,sourceExpenses.snapshots,bindingRead.value]);
    const unifiedResult = useMemo(()=>filterFinanceRegister(unified,{from,to,currency,accountId:account,search,category:category as ExpenseCategory || undefined,reviewOnly}),[unified,from,to,currency,account,search,category,reviewOnly]);
    const sourceThrough = sourceExpenses.snapshots.at(-1)?.query.through;
    const sourceAccountOptions = useMemo(()=>[...new Map(sourceExpenses.snapshots.flatMap(s=>s.accounts.map(a=>[a.sourceKey,a] as const))).values()].filter(a=>!unified.accountBindings[a.sourceKey]).map(a=>({id:`source:${a.sourceKey}`,name:`${a.name} · Needs reconciliation`})),[sourceExpenses.snapshots,unified.accountBindings]);
    const filterData = useMemo(() => {
        const observed = state && transactionPeriod(state, localToday());
        const starts=[...(observed ? [observed.from]:[]),...sourceExpenses.snapshots.map(s=>s.query.from)].sort();
        const ends=[...(observed ? [observed.to]:[]),...sourceExpenses.snapshots.map(s=>s.query.through)].sort();
        return {...(data ?? {collectedOn:"",transactions:[],activities:[],pendingCount:0,holdings:[],performance:[],gics:[],feeReports:[],coverage:[],limits:[]}),accounts:data?.accounts ?? [],scope:{from:starts[0] ?? from,to:ends.at(-1) ?? to}};
    },[state,data,sourceExpenses.snapshots,from,to]);
    useEffect(()=>{if(!from && sourceThrough){const p=calendarPeriod(Number(sourceThrough.slice(0,4)),Number(sourceThrough.slice(5,7)));setFrom(p.from);setTo(p.to);}},[sourceThrough,from]);
    const classified = useMemo(() => state ? classifiedRows(state) : [], [state]);
    const trendToday = localToday();
    const trend = useMemo(() => tab === "trends" && state?.data && trendMonth ? spendingTrend(state, trendMonth, account, currency, trendToday) : null, [tab, state, trendMonth, account, currency, trendToday]);
    const scope = useMemo(() => state && editing ? categoryScope(state, editing, decision, classified) : null, [state, editing, decision, classified]);
    const undoOptions = useMemo(() => state ? financeUndoOptions(state) : [], [state]);
    const summary = useMemo(
        () =>
            state
                ? summarizeSpending(state, from, to, account, currency, classified.filter(r => (!category || r.category === category) && (!reviewOnly || !r.reviewed) && transactionMatchesSearch(r, search)))
                : null,
        [state, from, to, account, currency, classified, category, reviewOnly, search],
    );
    const includedIds = new Set(summary?.included.map(r => r.id));
    const rows =
        ((operationScope === "expenses" ? summary?.included : summary?.rows.filter(r => !includedIds.has(r.id))) ?? [])
            .filter(
                (r) =>
                    (!category || r.category === category) &&
                    (!reviewOnly || !r.reviewed) &&
                    transactionMatchesSearch(r, search),
            )
            .sort(operationSort === "amount" ? byAmountDescending : (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)) ?? [];
    const editRow = classified.find((r) => r.id === editing);
    function openDecision(id: string, saved = state, queueIds?: string[]) {
        if (!saved) return;
        const row = classifiedRows(saved).find(r => r.id === id);
        if (!row) return;
        categoryQueue.current = queueIds ?? null;
        setEditing(id); setError("");
        setAllSameName(false); setStaleDraft(false); attempt.current = null;
        setDecision({ nature: row.nature, category: row.category, note: saved.decisions[id]?.note ?? "", updatedAt: "" });
    }
    async function reloadDecision() {
        if (savingDecision.current || busy) return;
        setBusy(true);
        setError("");
        try { const saved = await fetchFinances(hub.worker); setState(saved); attempt.current = null; if (editing) openDecision(editing, saved, categoryQueue.current ?? undefined); else setStaleDraft(false); setMessage("Saved data was reloaded from the PC. No new bank connection was made."); }
        catch (e) { setError(displayFinanceError((e as Error).message)); }
        finally { setBusy(false); }
    }
    async function undoChange(id: string, bubble = false) {
        if (!state || savingDecision.current || staleDraft) return;
        savingDecision.current = true; setBusy(true); setError("");
        setMessage("");
        let confirmed = false;
        try {
            const intent = JSON.stringify({ kind: "undo", undoOf: id });
            if (attempt.current?.intent !== intent) attempt.current = { intent, requestId: crypto.randomUUID() };
            const requestId = attempt.current.requestId;
            const result = await saveFinanceChange(hub.worker, { kind: "undo", undoOf: id, expectedRevision: state.revision, requestId });
            if (result.operation?.id !== requestId || !result.revision || !Array.isArray(result.history)) throw new Error("Your PC did not confirm the undo.");
            confirmed = true;
            setState(result.refreshRequired ? await fetchFinances(hub.worker) : applyFinanceDelta(state, result, requestId));
            attempt.current = null; setMessage(`${result.operation.count} previous decisions restored.`);
        } catch (e) {
            setError(displayFinanceError((e as Error).message));
            if (confirmed || (e as Error & { status?: number }).status === 409) setStaleDraft(true);
            if (confirmed) setMessage("Undo saved. Refresh before continuing.");
            if (bubble) throw e;
        } finally { savingDecision.current = false; setBusy(false); }
    }
    const investmentAccounts =
        data?.accounts ?? [];
    const selected =
        investmentAccounts.find((a) => a.id === investmentAccount) ??
        investmentAccounts.find((a) => a.type === "brokerage") ??
        investmentAccounts[0];
    const holdings =
            data?.holdings
                .filter((h) => h.accountId === selected?.id)
                .sort((a, b) => b.asOf.localeCompare(a.asOf)) ?? [],
        latest = holdings[0];
    const selectedObservation = data && selected ? latestBalanceObservation(data, selected.id) : undefined;
    const activities =
        data?.activities.filter(
            (a) =>
                a.accountId === selected?.id && a.date >= from && a.date <= to,
        ) ?? [];
    const flows = investmentCashFlows(activities),
        performance = data?.performance
            .filter((p) => p.accountId === selected?.id)
            .sort((a, b) => b.to.localeCompare(a.to))[0],
        gic = data?.gics
            .filter((g) => g.accountId === selected?.id)
            .sort((a, b) => b.issueDate.localeCompare(a.issueDate))[0];
    const recurring = recurringObservations(summary?.rows ?? []);
    const expenseValues = summary?.categories.filter(c => c.count).sort((a, b) => b.cents - a.cents).map(c => ({ id: c.key, label: expenseCategories[c.key], cents: c.cents })) ?? [];
    const expenseScale = Math.max(1, ...expenseValues.map(c => Math.abs(c.cents)));
    const expenseGaps = from && to ? gapsInPeriod(state?.transactionGaps, from, to) : state?.transactionGaps ?? [];
    const observedMonths = new Set(summary?.rows.map(row => row.date.slice(0, 7)));
    const partialMonth = (month: string) => !observedMonths.has(month) ||
        gapsInPeriod(expenseGaps, month + "-01", monthEnd(month)).length > 0;
    return (
        <section className={`view-stack finance-view${tab === "expenses" && operationsOpen ? " finance-operations-open" : ""}`}>
            <PageHeader
                title="Finances"
            >
                {tab !== "contributions" && <button
                    className="button secondary"
                    disabled={!paired || busy || loading}
                    onClick={() => void refresh()}
                    aria-label={loading ? "Loading" : "Refresh"}
                >
                    <RefreshCw size={16} />
                    <span className="finance-refresh-label">{loading ? "Loading…" : "Refresh"}</span>
                </button>}
            </PageHeader>
            <nav className="segment-tabs finance-tabs" aria-label="Finances">
                {([["investments", "Accounts"], ["expenses", "Spending"], ["trends", "Trends"], ["contributions", "Contributions"]] as const).map(([id,label]) => {
                    const active = tab === id || (tab === "weekly" && id === "expenses");
                    return <button type="button" key={id} aria-current={active ? "page" : undefined} className={active ? "active" : ""} onClick={() => {
                        if (tab === "weekly") {
                            const href = "?view=finances&tab=" + id;
                            if (onOpenTarget) onOpenTarget(href); else location.assign(href);
                            return;
                        }
                        if (id === "trends" && tab === "expenses" && from) setTrendMonth(from.slice(0,7));
                        setTab(id); setOperationsOpen(false); setCategoryPayments(null);
                    }}>{label}</button>;
                })}
            </nav>
            {(tab === "weekly" || (tab === "expenses" && !operationsOpen)) && <div className="segment-tabs finance-spending-period" role="group" aria-label="Spending period">
                <button type="button" className={tab === "expenses" ? "active" : ""} aria-pressed={tab === "expenses"} onClick={() => switchSpending("expenses")}>Monthly</button>
                <button type="button" className={tab === "weekly" ? "active" : ""} aria-pressed={tab === "weekly"} onClick={() => switchSpending("weekly")}>Weekly</button>
            </div>}
            {tab === "contributions" && <ContributionsView worker={hub.worker} embedded />}
            {paired && tab === "expenses" && <FinanceImportNotice gaps={expenseGaps} />}
            {paired && tab === "trends" && !trend && <FinanceImportNotice gaps={state?.transactionGaps ?? []} />}

            {error && !importOpen && <Notice error>{error}</Notice>}
            {message && (
                <Notice onDismiss={() => setMessage("")}>{message}</Notice>
            )}
            {staleDraft && !editing && <button className="button secondary" disabled={busy} onClick={() => void reloadDecision()}>Reload decisions from the PC</button>}
            {!paired && (
                <div className="surface view-stack">
                    <h2>Access your finances on your PC</h2>
                    <p>
                        Pair your PC to read your private history. Financial data is not stored on the public site.
                    </p>
                    <button
                        className="button"
                        onClick={() => onNavigate("more")}
                    >
                        Open PC connection settings
                    </button>
                </div>
            )}
            {paired && tab !== "contributions" && tab !== "investments" && tab !== "weekly" && !loading && !data && !error && (
                <div className="surface">
                    <h2>No imported history</h2>
                    <p>
                        Import a verified transaction file to get started.
                    </p>
                    <button type="button" className="button secondary" onClick={openImport}>Import file</button>
                </div>
            )}

            {paired && tab === "expenses" && <div className="finance-register-status" role="status">
                {sourceExpenses.status === "error" ? "Some collections are unavailable. The register shown is partial." : sourceExpenses.status === "loading" ? "Loading saved collections." : ""}
                {bindingRead.status === "unsupported" && sourceExpenses.snapshots.length>0 && <p>Update the worker to recognize archived matches. Source transactions still need reconciliation.</p>}
                {bindingRead.status === "error" && <p>Matches are unavailable. No identities are assumed.</p>}
            </div>}
            {paired && tab === "expenses" && !data && sourceExpenses.snapshots.length>0 && <section className="surface view-stack"><h2>Transaction register</h2><p>No subtotal is available: the historical register has no reconciled transactions.</p><FinanceScope data={filterData} additionalAccounts={sourceAccountOptions} currencies={sourceExpenses.snapshots.flatMap(s=>s.rows.map(r=>r.currency))} range={{from,to}} onPeriod={range=>{setFrom(range.from);setTo(range.to);}} account={account} currency={currency} onAccount={setAccount} onCurrency={setCurrency}/><label>Search for a transaction<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label><FinanceRegisterSources result={unifiedResult}/></section>}
            {paired && tab === "investments" && !investmentDetail && <FinancePlaidConnections key={plaidScope} config={hub.worker} onCapture={capture => {
                const currencies = capture.snapshot.accounts.flatMap(account => account.balance ? [account.balance.currency] : []);
                const currency = currencies.includes("CAD") ? "CAD" : currencies[0] ?? "CAD";
                setAccountSelection({ month: capture.snapshot.collectedAt.slice(0, 7), versionId: capture.id, accountId: "", currency });
                void accountCaptures.reload();
            }} />}
            {paired && tab === "investments" && !investmentDetail && <FinanceMonthlyAccounts read={accountCaptures} history={accountHistory} historicalAccountIds={data?.accounts.filter(a => a.type !== "credit-card").map(a => a.id) ?? []} selection={accountSelection} onSelection={setAccountSelection} onOpenHistorical={openInvestment} legacy={<FinanceReceivedAccounts data={data ?? null} inventory={sourceInventory} onOpen={openInvestment} historicalOpen={historicalAccountsOpen} onHistoricalOpen={setHistoricalAccountsOpen} />} />}
            {tab === "weekly" && <>
                {paired && data && <FinanceScope data={filterData} additionalAccounts={sourceAccountOptions} currencies={sourceExpenses.snapshots.flatMap(s => s.rows.map(r => r.currency))}
                    account={account} currency={currency} onAccount={setAccount} onCurrency={setCurrency} onPeriod={range => { setFrom(range.from); setTo(range.to); }} />}
                    <WeeklySpending loading={loading && !state} state={state ?? emptyState} accountId={account} currency={currency} register={unified}
                        scopeKey={goalScope} refreshing={loading || sourceExpenses.status === "loading" || bindingRead.status === "loading"}
                        registerReadFailed={registerReadFailed} sourcesUnavailable={registerReadFailed || sourceExpenses.status !== "ready" || bindingRead.status !== "ready" || Boolean(bindingRead.value?.unavailableArchiveCount)}>
                        {paired && <section className="weekly-context" aria-label="Contribution goals"><h3>Contribution goals</h3>
                            {goals.contributions?.plans.map(plan => <GoalProgressSummary key={plan.kind} variant="compact" plan={plan}
                                evaluatedOn={goals.contributions!.evaluatedOn} hasImportGap={contributionGaps(plan, goals.contributions!).length > 0}
                                scopeKey={goalScope} onOpen={() => onNavigate("contributions")} />)}
                            {goals.contributionsStatus === "error" && <p role="status">{goals.contributions ? "Could not refresh the goals. Showing the last received values." : "Contribution goals are unavailable."}</p>}
                            {goals.contributionsStatus === "loading" && !goals.contributions && <SkeletonList label="Loading contribution goals" count={1} />}
                            {goals.contributionsStatus === "ready" && goals.contributions?.plans.length === 0 && <p>No contribution goals were returned.</p>}
                        </section>}
                        <nav aria-label="Related household areas" className="weekly-destinations">
                            <button type="button" onClick={() => onNavigate("reimbursements")}>Reimbursements</button>
                            <button type="button" onClick={() => onNavigate("projects")}>Projects</button>
                        </nav>
                    </WeeklySpending>
            </>}
            {tab !== "weekly" && tab !== "contributions" && data && state && summary && (
                <>
                    {tab === "investments" ? investmentDetail && <details className="finance-journey-controls"><summary>Activity period: {from} au {to}</summary><PeriodNavigator range={{ from, to }} scope={data.scope} onChange={range => { setFrom(range.from); setTo(range.to); }} /></details> :
                        <FinanceScope data={filterData} additionalAccounts={sourceAccountOptions} currencies={sourceExpenses.snapshots.flatMap(s=>s.rows.map(r=>r.currency))} range={tab === "expenses" ? { from, to } : undefined} monthFilter={tab === "trends" ? { value: trendMonth, onChange: setTrendMonth } : undefined} onImport={tab === "expenses" ? openImport : undefined} onPeriod={range => { setFrom(range.from); setTo(range.to); }} account={account} currency={currency} onAccount={setAccount} onCurrency={setCurrency} />}
                    {tab !== "trends" && from > to && (
                        <Notice error>
                            The start date must be before the end date.
                        </Notice>
                    )}
                    {tab === "trends" && trend ? <FinanceTrends state={state} trend={trend} account={account} currency={currency} onMonth={setTrendMonth} onCategory={openCategory} unresolvedCount={filterFinanceRegister(unified,{from:trend.from,to:trend.to,currency,accountId:account}).unresolved.length} /> : tab === "expenses" ? (
                        <>
                            <div className="finance-chart-grid finance-expense-charts">
                                <section className="surface view-stack">
                                    <div className="finance-totals compact-finance-totals finance-category-total"><div>
                                        <span>{expenseGaps.length || unifiedResult.hasUnreconciledSources || bindingRead.value?.unavailableArchiveCount ? "Net spending (partial)" : "Net spending"} · {currency}</span><strong>{summary.included.length ? money(summary.totalCents, currency) : "Not established"}</strong><InfoPopover title="How spending is calculated">
                                        <p className="muted">
                                Transfers, card payments, income and investments are excluded based on their proposed or confirmed classification. Principal and interest are not split. Each view shows one currency without conversion. Automatic categories remain provisional.
                            </p>
                                        <p>Refunds are deducted. Totals use transaction dates. The annual view shows partial months and gaps without estimating a full year.</p>
                                        <p>{summary.reviewCount} transactions to review · {summary.unreviewedCount} unconfirmed suggestions.</p>
                                        <p>These are transactions in the selected period, not an available bank balance.</p>
                                    </InfoPopover></div></div>
                                    {summary.included.length>0 && <p className="finance-total-formula">{money(summary.included.filter(r => r.outflowCents > 0).reduce((sum, r) => sum + r.outflowCents, 0), currency)} spent − {money(-summary.included.filter(r => r.outflowCents < 0).reduce((sum, r) => sum + r.outflowCents, 0), currency)} refunded</p>}
                                    <button id="finance-open-operations" className="button secondary finance-operations-link" onClick={showOperations}>View transactions</button>
                                    <h2>Where is the money going?</h2>
                                    {summary.included.length ? (
                                        <>
                                            <Bars currency={currency} values={expenseValues.slice(0, 5)} scale={expenseScale} signed={expenseValues.some(value => value.cents < 0)} onSelect={key => openCategory(key as ExpenseCategory)} />
                                            {expenseValues.length > 5 && <details className="finance-more-categories"><summary>Other categories ({expenseValues.length - 5})</summary>
                                                <Bars currency={currency} values={expenseValues.slice(5)} scale={expenseScale} signed={expenseValues.some(value => value.cents < 0)} onSelect={key => openCategory(key as ExpenseCategory)} />
                                            </details>}
                                        </>
                                    ) : (
                                        <p>
                                            No posted spending matches this filter.
                                        </p>
                                    )}
                                </section>
                                <details className="finance-journey-disclosure"><summary>Monthly trends</summary>
                                <section className="surface view-stack">
                                    <div className="compact-heading"><h2>Monthly trends</h2><InfoPopover title="Monthly trends"><p>Partial months are not extrapolated. No transactions shown does not establish that there was no spending.</p></InfoPopover></div>
                                    <Bars
                                        currency={currency}
                                        onSelect={(month) => { const period = calendarPeriod(Number(month.slice(0, 4)), Number(month.slice(5, 7))); setFrom(period.from); setTo(period.to); }}
                                        values={summary.months.map((m) => ({
                                            id: m.month,
                                            label: m.month,
                                            cents: partialMonth(m.month) && !summary.included.some(r => r.date.startsWith(m.month)) ? null : m.cents,
                                            note: m.full && !partialMonth(m.month)
                                                ? "Full period observed"
                                                : "Partial period or limited coverage",
                                        }))}
                                    />

                                </section>
                                </details>
                            </div>
                            <details className="finance-journey-disclosure"><summary>Categorized savings and investments</summary>
                            <section className="surface view-stack finance-savings-flow" aria-label="Categorized savings and investments">
                                <h2>Savings and investments</h2>
                                {summary.savings.count > 0 ? <>
                                    <div className="finance-totals">
                                        <div><small>Categorized outflows · {currency}</small><strong>{expenseGaps.length && !summary.savings.outgoingCents ? "Not established" : money(summary.savings.outgoingCents, currency)}</strong></div>
                                        <div><small>Categorized inflows · {currency}</small><strong>{expenseGaps.length && !summary.savings.incomingCents ? "Not established" : money(summary.savings.incomingCents, currency)}</strong></div>
                                    </div>
                                    <p>Only explicitly categorized bank activity is shown here, separately from spending. The two sides of a transfer are not added together. Brokerage activity remains separate. These amounts are not household net savings or investment returns.</p>
                                    {summary.savings.months.length > 1 && <details><summary>Monthly activity</summary><div className="finance-chart-grid">
                                        <div><h3>Categorized outflows</h3><Bars currency={currency} values={summary.savings.months.map(m => ({ id: m.month, label: m.month, cents: partialMonth(m.month) && !m.outgoingCents ? null : m.outgoingCents, note: m.full && !partialMonth(m.month) ? "Full period observed" : "Partial coverage" }))} onSelect={month => { const p = calendarPeriod(Number(month.slice(0, 4)), Number(month.slice(5, 7))); setFrom(p.from); setTo(p.to); }} /></div>
                                        <div><h3>Categorized inflows</h3><Bars currency={currency} values={summary.savings.months.map(m => ({ id: m.month, label: m.month, cents: partialMonth(m.month) && !m.incomingCents ? null : m.incomingCents, note: m.full && !partialMonth(m.month) ? "Full period observed" : "Partial coverage" }))} onSelect={month => { const p = calendarPeriod(Number(month.slice(0, 4)), Number(month.slice(5, 7))); setFrom(p.from); setTo(p.to); }} /></div>
                                    </div></details>}
                                    <button className="button secondary" onClick={() => openCategory("savings-investments")}>View categorized transactions</button>
                                </> : <p>No transactions were explicitly categorized as savings or investments in this period. Choose “Savings and investments” when categorizing a transaction. No category is assigned automatically.</p>}
                            </section>
                            </details>
                            <details className="finance-journey-disclosure finance-operations-panel" open={operationsOpen} onToggle={event => { if (event.currentTarget.open !== operationsOpen) { if (event.currentTarget.open) showOperations(); else setOperationsOpen(false); } }}><summary>View transactions and categories ({rows.length})</summary>
                            <section className="surface view-stack">
                                <button className="button secondary finance-operations-back" onClick={closeOperations}>Back to spending</button><h2 id="finance-operations-title" tabIndex={-1}>Transactions</h2><label>Sort transactions<select value={operationSort} onChange={event => setOperationSort(event.target.value as "date" | "amount")}><option value="date">Date, newest first</option><option value="amount">Amount, highest first</option></select></label>
                                {undoOptions.length > 0 && <details className="finance-edit-history">
                                    <summary>Recent changes</summary>
                                    <p className="muted">The last 10 changes. Undo restores earlier decisions for the whole group only if none of its transactions has changed since.</p>
                                    <ul>{undoOptions.map(op => <li key={op.id}>
                                        <span>{op.count} {op.count === 1 ? "transaction" : "transactions"} · {new Date(op.at).toLocaleString("en-CA")}{!op.canUndo && <small>Already undone or edited since</small>}</span>
                                        <button className="button secondary" type="button" disabled={busy || staleDraft || !op.canUndo} onClick={() => void undoChange(op.id)} aria-label={`Undo change to ${op.count} ${op.count === 1 ? "transaction" : "transactions"} on ${new Date(op.at).toLocaleString("en-CA")}`}>Undo</button>
                                    </li>)}</ul>
                                    {busy && <p role="status">Saving change…</p>}
                                </details>}
                                <label>Transactions shown<select aria-label="Transactions shown" value={operationScope} onChange={event => { const next = event.target.value as "expenses" | "excluded"; setOperationScope(next); if (next === "expenses" && category === "savings-investments") setCategory(""); }}>
                                    <option value="expenses">Spending, net of refunds</option><option value="excluded">Excluded from spending</option>
                                </select></label>
                                {operationScope === "excluded" && <p className="muted">Card payments, transfers, investments and other transactions are excluded from spending. Amounts stay separate. Each transaction retains its source and can still be recategorized.</p>}
                                <button className="button secondary" disabled={!rows.some(r => !r.reviewed)} onClick={() => { const row = rows.find(r => !r.reviewed); if (row) openDecision(row.id); }}>Categorize transactions</button>
                                <div className="finance-filters">
                                    <label>
                                        Category
                                        <select
                                            aria-label="Category"
                                            value={category}
                                            onChange={(e) => { setCategory(e.target.value); if (e.target.value === "savings-investments") setOperationScope("excluded"); }}
                                        >
                                            <option value="">
                                                All categories
                                            </option>
                                            {sortedExpenseCategories.map(([k, v]) => (
                                                <option key={k} value={k}>
                                                    {v}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label>
                                        Search
                                        <input
                                            type="search"
                                            value={search}
                                            onChange={(e) =>
                                                setSearch(e.target.value)
                                            }
                                        />
                                    </label>
                                </div>
                                <label className="finance-check">
                                    <input
                                        type="checkbox"
                                        checked={reviewOnly}
                                        onChange={(e) =>
                                            setReviewOnly(e.target.checked)
                                        }
                                    />
                                    Unconfirmed suggestions only
                                </label>
                                <p className="muted">
                                    {rows.length} transaction(s) {operationScope === "expenses" ? "included in spending" : "excluded from spending"}, {operationSort === "date" ? "by date, newest first" : "by amount, highest first"}. Description-based rules are suggestions. Review purchases that contain a mix of items.
                                </p>
                                <div className="finance-register">
                                    {rows
                                        .slice(page * 20, page * 20 + 20)
                                        .map((r) => (
                                            <button
                                                className="finance-service"
                                                key={r.id}
                                                onClick={() => openDecision(r.id)}
                                            >
                                                <span>
                                                    <strong>
                                                        {transactionLabel(r)}
                                                    </strong>
                                                    <small>
                                                        {displayDate(r.date)} ·{" "}
                                                        {
                                                            data.accounts.find(
                                                                (a) =>
                                                                    a.id ===
                                                                    r.accountId,
                                                            )?.name
                                                        }
                                                    </small>
                                                    <small>
                                                        {
                                                            expenseCategories[
                                                                r.category
                                                            ]
                                                        }{" "}
                                                        · {natures[r.nature]} ·{" "}
                                                        {r.reviewed
                                                            ? "Confirmed"
                                                            : "Suggestion"}
                                                    </small>
                                                    <small className="finance-edit-label">{r.reviewed ? "Edit category" : "Categorize"}</small>
                                                </span>
                                                <strong>
                                                    {money(
                                                        -r.outflowCents,
                                                        r.currency,
                                                    )}
                                                </strong>
                                            </button>
                                        ))}
                                </div>
                                <FinanceRegisterSources result={unifiedResult} />
                                {!rows.length && (
                                    <p>
                                        No transactions match the filters.
                                    </p>
                                )}
                                <div className="row-actions">
                                    <button
                                        className="button secondary"
                                        disabled={page === 0}
                                        onClick={() => setPage(page - 1)}
                                    >
                                        Previous
                                    </button>
                                    <span>
                                        {page + 1} /{" "}
                                        {Math.max(
                                            1,
                                            Math.ceil(rows.length / 20),
                                        )}
                                    </span>
                                    <button
                                        className="button secondary"
                                        disabled={
                                            (page + 1) * 20 >= rows.length
                                        }
                                        onClick={() => setPage(page + 1)}
                                    >
                                        Next
                                    </button>
                                </div>
                            </section>
                            </details>
                            <details className="finance-journey-disclosure"><summary>Spending benchmarks</summary>
                            <Benchmarks
                                state={state}
                                from={from}
                                to={to}
                                account={account}
                                currency={currency}
                            />
                            </details>
                            <details className="finance-journey-disclosure"><summary>Recurring services and charges</summary>
                            <section className="surface view-stack">
                                <h2>Items to review</h2>
                                <p>
                                    Recurring fees, subscriptions and communications charges. Check the bill, plan and included services before concluding that a price increased or a charge is a duplicate.
                                </p>
                                {recurring.length ? (
                                    <div className="finance-register">
                                        {recurring.slice(0, 8).map((r) => (
                                            <button
                                                className="finance-service"
                                                key={r.latest.id}
                                                onClick={() => {
                                                    setCategory(
                                                        r.latest.category,
                                                    );
                                                    setSearch(
                                                        r.latest.description,
                                                    );
                                                    setAccount(
                                                        r.latest.accountId,
                                                    );
                                                }}
                                            >
                                                <span>
                                                    <strong>
                                                        {transactionLabel(r.latest)}
                                                    </strong>
                                                    <small>
                                                        {r.count} debits observed ·{" "}
                                                        {
                                                            data.accounts.find(
                                                                (a) =>
                                                                    a.id ===
                                                                    r.latest
                                                                        .accountId,
                                                            )?.name
                                                        }
                                                    </small>
                                                    <small>
                                                        {r.previous.date} :{" "}
                                                        {money(
                                                            r.previous
                                                                .outflowCents,
                                                            r.previous.currency,
                                                        )}{" "}
                                                        → {r.latest.date} :{" "}
                                                        {money(
                                                            r.latest
                                                                .outflowCents,
                                                            r.latest.currency,
                                                        )}
                                                    </small>
                                                </span>
                                                <span>
                                                    <strong>
                                                        {r.changeCents > 0
                                                            ? "Possible increase"
                                                            : r.changeCents < 0
                                                              ? "Observed decrease"
                                                              : "Stable amount"}
                                                    </strong>
                                                    <small>
                                                        {money(
                                                            r.totalCents,
                                                            r.latest.currency,
                                                        )}{" "}
                                                        during the period
                                                    </small>
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                ) : (
                                    <p>
                                        No repeated descriptions of this type were found in this period. Description changes may hide recurring charges.
                                    </p>
                                )}
                                <button
                                    className="button secondary"
                                    onClick={() => onNavigate("savings")}
                                >
                                    View services and contracts
                                </button>
                                <p className="muted">
                                    Past spending is not potential savings. No contracts are cancelled or changed.
                                </p>
                            </section>
                            </details>
                        </>
                    ) : (
                        <>
                            {selected && investmentDetail && (
                                <section className="surface view-stack">
                                    <div className="compact-heading"><button type="button" className="button secondary" onClick={closeInvestment}>Back to accounts</button><InfoPopover title="Observed value"><p>The value retains its source date and currency. Activity during the period is separate from the account balance. No returns or contribution room are estimated.</p></InfoPopover></div>
                                    <h2 id="investment-detail-title" tabIndex={-1}>{selected.name}</h2>
                                    <div className="finance-totals investment-summary"><div><small>{selectedObservation ? `Balance received on ${displayFinanceCapture(selectedObservation.capturedAt)}` : `Historical value · ${latest?.asOf ?? selected.asOf}`}</small><strong>{selectedObservation ? money(selectedObservation.balanceCents, selectedObservation.currency) : latest ? money(latest.totalCents, latest.currency) : selected.balanceCents === null ? "Missing value" : money(selected.balanceCents, selected.currency)}</strong></div></div>
                                    {selectedObservation && <p>{selectedObservation.sourceAsOf ? `Bank date: ${displayDate(selectedObservation.sourceAsOf)}` : "Bank date unknown. The receipt timestamp does not establish when the bank updated the balance."}</p>}
                                    {data.balanceObservations?.some(o => o.accountId === selected.id) && <details className="finance-journey-disclosure"><summary>Received balance history</summary>
                                        <p>Retained historical value: {latest ? money(latest.totalCents, latest.currency) : selected.balanceCents === null ? "unknown" : money(selected.balanceCents, selected.currency)} · {latest?.asOf ?? selected.asOf}.</p>
                                        <p className="muted">This historical bank value is separate from the received balances below.</p>
                                        <ReceivedBalanceEvolution key={selected.id + ":" + selected.currency} observations={data.balanceObservations ?? []} accountId={selected.id} currency={selected.currency} />
                                    </details>}
                                    <Sources
                                        sources={[
                                            selectedObservation?.source ?? latest?.source ?? selected.source,
                                        ]}
                                    />
                                    <details className="finance-journey-disclosure"><summary>Holdings and amounts</summary>
                                    {latest ? (
                                        <>
                                            <h3>
                                                Holdings breakdown as of{" "}
                                                {latest.asOf}
                                            </h3>
                                            <Bars
                                                currency={latest.currency}
                                                values={[
                                                    ...latest.positions.map(
                                                        (p, i) => ({
                                                            id: String(i),
                                                            label: p.name,
                                                            cents: p.marketCents,
                                                            note: p.symbol,
                                                        }),
                                                    ),
                                                    {
                                                        id: "cash",
                                                        label: "Cash",
                                                        cents: latest.cashCents,
                                                    },
                                                ]}
                                            />
                                            <p className="muted">
                                                Observed values in{" "}
                                                {latest.currency}, without live prices. Holdings are shown by security without inferring market categories.
                                            </p>
                                            <details>
                                                <summary>
                                                    Reported quantities and prices
                                                </summary>
                                                {latest.positions.map(
                                                    (p, i) => (
                                                        <p key={i}>
                                                            {p.symbol} ·{" "}
                                                            {p.quantity} units
                                                            · price {p.price}{" "}
                                                            {latest.currency} ·
                                                            book cost{" "}
                                                            {p.bookCents ===
                                                            null
                                                                ? "unknown"
                                                                : money(
                                                                      p.bookCents,
                                                                      latest.currency,
                                                                  )}
                                                        </p>
                                                    ),
                                                )}
                                            </details>
                                        </>
                                    ) : (
                                        <p>
                                            No detailed holdings were imported for this account.
                                        </p>
                                    )}
                                    </details>
                                    {gic && (
                                        <div className="finance-maturity">
                                            <h3>
                                                GIC maturity:{" "}
                                                {gic.maturityDate}
                                            </h3>
                                            <p>
                                                Capital{" "}
                                                {money(
                                                    gic.principalCents,
                                                    gic.currency,
                                                )}{" "}
                                                · reported rate {gic.annualRate}%
                                                · issued {gic.issueDate}.
                                                Check renewal instructions before maturity. No instructions are changed here.
                                            </p>
                                            <Sources sources={[gic.source]} />
                                        </div>
                                    )}
                                    <h3>Investment activity in this period</h3>
                                    {activities.length ? (
                                        <>
                                            <div className="finance-totals">
                                                <div>
                                                    <small>
                                                        Identified contributions
                                                        (CONT)
                                                    </small>
                                                    <strong>
                                                        {money(
                                                            flows.contributionsCents,
                                                            selected.currency,
                                                        )}
                                                    </strong>
                                                </div>
                                                <div>
                                                    <small>
                                                        Identified transfers
                                                    </small>
                                                    <strong>
                                                        {money(
                                                            flows.transfersCents,
                                                            selected.currency,
                                                        )}
                                                    </strong>
                                                </div>
                                                <div>
                                                    <small>
                                                        Identified grants
                                                    </small>
                                                    <strong>
                                                        {money(
                                                            flows.grantsCents,
                                                            selected.currency,
                                                        )}
                                                    </strong>
                                                </div>
                                                <div>
                                                    <small>
                                                        Direct fees charged
                                                    </small>
                                                    <strong>
                                                        {money(
                                                            flows.feesCents,
                                                            selected.currency,
                                                        )}
                                                    </strong>
                                                </div>
                                            </div>
                                            <InfoPopover title="How investment activity is calculated">
                                            <p className="muted">
                                                Contributions, transfers and grants are not returns. Trades and reinvestments are not added to contributions. Internal fund fees are unverified, so this is not the full cost.
                                            </p>
                                            </InfoPopover>
                                            <details>
                                                <summary>
                                                    Activity history (
                                                    {activities.length})
                                                </summary>
                                                <div className="finance-activity-list">
                                                    {activities
                                                        .slice()
                                                        .sort((a, b) =>
                                                            b.date.localeCompare(
                                                                a.date,
                                                            ),
                                                        )
                                                        .map((a) => (
                                                            <div key={a.id}>
                                                                <strong>
                                                                    {a.date} ·{" "}
                                                                    {a.action} ·{" "}
                                                                    {money(
                                                                        a.netCashCents,
                                                                        a.currency,
                                                                    )}
                                                                </strong>
                                                                <p>
                                                                    {
                                                                        a.description
                                                                    }
                                                                </p>
                                                                <small>
                                                                    Settlement:{" "}
                                                                    {a.settleDate ||
                                                                        "unknown"}
                                                                </small>
                                                                <Sources
                                                                    sources={
                                                                        a.sources
                                                                    }
                                                                />
                                                            </div>
                                                        ))}
                                                </div>
                                            </details>
                                        </>
                                    ) : (
                                        <p>
                                            No investment activity is available for the period. Contributions and fees are not assumed to be zero.
                                        </p>
                                    )}
                                    <details className="finance-journey-disclosure"><summary>Historical values</summary>
                                    <h3>Historical values</h3>
                                    {performance?.trend.length ? (
                                        <>
                                            <Bars
                                                currency={selected.currency}
                                                values={performance.trend
                                                    .filter(
                                                        (p) =>
                                                            p.date >= from &&
                                                            p.date <= to,
                                                    )
                                                    .map((p) => ({
                                                        id: p.date,
                                                        label: p.date,
                                                        cents: p.balanceCents,
                                                    }))}
                                            />
                                            <p className="muted">
                                                Values shown by the portal, including contributions and withdrawals. Source period{" "}
                                                {performance.from} to{" "}
                                                {performance.to}.{" "}
                                                {performance.method === "Méthode non documentée" ? "Method not documented" : performance.method}. Returns are not recalculated.
                                            </p>
                                        </>
                                    ) : (
                                        <p>
                                            There is not enough historical data to measure performance. Current balances and contributions alone cannot establish returns.
                                        </p>
                                    )}
                                    </details>
                                    {data.feeReports
                                        .filter(
                                            (r) => r.accountId === selected.id,
                                        )
                                        .map((r, i) => (
                                            <details key={i}>
                                                <summary>
                                                    Fee report {r.from} to{" "}
                                                    {r.to} :{" "}
                                                    {money(
                                                        r.totalCents,
                                                        r.currency,
                                                    )}
                                                </summary>
                                                <p>
                                                    {r.description}. This report is not added to the debits to avoid double-counting.
                                                </p>
                                                <Sources sources={[r.source]} />
                                            </details>
                                        ))}
                                    <details className="finance-journey-disclosure"><summary>Items to check</summary>
                                    <h3>Review notes</h3>
                                    <p>
                                        {flows.feesCents > 0
                                            ? `Visible fees total ${money(flows.feesCents, selected.currency)} during the period. Check the annual statement and internal fund fees for the full cost before comparing options with equivalent risk.`
                                            : "Complete the fee and valuation dates before comparing options."}{" "}
                                        Confirm contribution room and grant eligibility with official sources. No personal limit is inferred from this history.
                                    </p>
                                    </details>
                                </section>
                            )}
                        </>
                    )}
                </>
            )}
            <CategoryPayments category={categoryPayments} open={Boolean(categoryPayments) && !editing} summary={tab === "trends" ? trend?.summary ?? null : summary} state={state} onSave={saveInline} onReload={reloadInline} onUndo={id => undoChange(id, true)} accounts={data?.accounts ?? []} account={account} currency={currency} from={tab === "trends" ? trend?.from ?? "" : from} to={tab === "trends" ? trend?.to ?? "" : to} onClose={closeCategory} onEdit={(id, queueIds) => openDecision(id, state, queueIds)} />
            {paired && tab !== "weekly" && tab !== "contributions" && tab !== "trends" && state && data && !(tab === "investments" && !investmentDetail) && <FinanceCollectionNote state={state} />}
            {paired && tab !== "weekly" && tab !== "contributions" && tab !== "trends" && !(tab === "investments" && !investmentDetail) && <details className="surface finance-source-panel">
                <summary>{sourceInventory.status === "ready" && sourceInventory.snapshot ? `${sourceInventory.snapshot.accounts.length} unreconciled accounts and other data` : "Accounts and other source data"}</summary>
                <div role="status">{sourceInventory.status === "loading" ? "Loading the inventory saved on your PC…" : sourceInventory.status === "unsupported" ? "Update the worker on your PC to view the source inventory. The register is still available." : sourceInventory.status === "error" ? "Source inventory unavailable. Refresh to reload from your PC. The existing register was kept." : ""}</div>
                {sourceInventory.status === "ready" && <FinanceSourceInventory snapshot={sourceInventory.snapshot} />}
            </details>}
            <Sheet open={importOpen} onClose={() => { if (!busy) setImportOpen(false); }} title="Import file" className="finance-import">
                    <div className="view-stack">
                        {error && <Notice error>{error}</Notice>}
                        <p>
                            Import a verified TD preparation file. Review the preview before saving. Decisions remain separate from source data. This does not access the bank or move money.
                        </p>
                        <FinanceImportNotice gaps={state?.transactionGaps ?? []} />
                        <label className="button secondary file-button">
                            <Upload size={16} />
                            Select JSON import file
                            <input
                                type="file"
                                accept=".json,application/json"
                                disabled={busy || loading}
                                onChange={(e) => {
                                    void readImport(e.target.files?.[0]);
                                    e.target.value = "";
                                }}
                            />
                        </label>
                        {preview && (
                            <div role="status">
                                <p>
                                    {preview.alreadyImported
                                        ? "File already imported."
                                        : preview.balanceObservations ? `${preview.balanceObservations} balances received · history unchanged` : `${preview.added} new transactions · ${preview.possibleDuplicates} possible duplicates · ${preview.from} to ${preview.to}`}
                                </p>
                                {!preview.alreadyImported && (
                                    <button
                                        className="button"
                                        disabled={busy}
                                        onClick={() => void applyImport()}
                                    >
                                        Confirm import on your PC
                                    </button>
                                )}
                            </div>
                        )}
                        {data && (
                            <>
                                <p>
                                    {data.accounts.length} accounts ·{" "}
                                    {data.transactions.length} bank transactions · {data.activities.length}{" "}
                                    investment transactions · {data.pendingCount}{" "}
                                    pending transactions excluded. Imported on{" "}
                                    {state?.importedAt}. Requested period:{" "}
                                    {data.scope.from} to {data.scope.to}.
                                </p>
                                <div className="finance-register">
                                    {data.coverage.map((c) => (
                                        <div
                                            className="finance-coverage"
                                            key={c.accountId}
                                        >
                                            <strong>
                                                {
                                                    data.accounts.find(
                                                        (a) =>
                                                            a.id ===
                                                            c.accountId,
                                                    )?.name
                                                }
                                            </strong>
                                            <span>
                                                {c.earliest ??
                                                    "No activity"}{" "}
                                                — {c.latest ?? "date unknown"}
                                            </span>
                                            {c.warning && <p>{c.warning}</p>}
                                        </div>
                                    ))}
                                </div>
                                <p className="muted">
                                    Dates describe the available records and do not establish complete coverage. Original files and their fingerprints are archived on the PC.
                                </p>
                                <details>
                                    <summary>
                                        Limitations recorded during collection
                                    </summary>
                                    <ul>
                                        {data.limits.map((l, i) => (
                                            <li key={i}>{l}</li>
                                        ))}
                                    </ul>
                                </details>
                            </>
                        )}
                    </div>
            </Sheet>
            <Sheet
                open={Boolean(editing)}
                onClose={() => !busy && setEditing(null)}
                title="Review transaction"
            >
                {editRow && (
                    <form
                        className="view-stack finance-decision-form"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void saveDecision();
                        }}
                    >
                        <p>
                            <strong>{transactionLabel(editRow)}</strong>
                            <br />
                            {editRow.date} ·{" "}
                            {money(editRow.outflowCents, editRow.currency)}
                        </p>
                        <p className="muted">
                            {editRow.reason}. The amount and source stay unchanged.
                        </p>
                        {editRow.displayDescription && editRow.displayDescription !== editRow.description &&
                            <p className="muted">Categories and name matching use the original description, “{editRow.description}”.</p>}
                        <label>
                            Transaction type
                            <select
                                aria-label="Transaction type"
                                disabled={busy || staleDraft}
                                value={decision.nature}
                                onChange={(e) =>
                                    setDecision({
                                        ...decision,
                                        nature: e.target.value as Nature,
                                    })
                                }
                            >
                                {Object.entries(natures).map(([k, v]) => (
                                    <option
                                        key={k}
                                        value={k}
                                        disabled={
                                            !decisionCategoryAllowed(decision.category, k) ||
                                            (k === "refund" &&
                                                editRow.outflowCents >= 0) ||
                                            (k === "expense" &&
                                                editRow.outflowCents < 0)
                                        }
                                    >
                                        {v}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Category
                            <select
                                aria-label="Category"
                                disabled={busy || staleDraft}
                                value={decision.category}
                                onChange={(e) =>
                                    setDecision({
                                        ...decision,
                                        category: e.target.value as ExpenseCategory,
                                        nature: decisionCategoryAllowed(e.target.value, decision.nature) ? decision.nature : "investment",
                                    })
                                }
                            >
                                {sortedExpenseCategories.map(
                                    ([k, v]) => (
                                        <option key={k} value={k}>
                                            {v}
                                        </option>
                                    ),
                                )}
                            </select>
                        </label>
                        {scope && scope.key && scope.matching > 1 && <div className="finance-bulk-choice">
                            <label><input type="checkbox" checked={allSameName} disabled={busy || staleDraft} onChange={e => setAllSameName(e.target.checked)} />Apply the category to all transactions with the same name</label>
                            <p id="finance-bulk-scope" aria-live="polite">{scope.affected.length} {scope.affected.length === 1 ? "transaction" : "transactions"} {allSameName ? "to save" : "eligible"} out of {scope.matching} with the same name across all available history, accounts and currencies. The current filters do not limit this action.</p>
                            <details><summary>Scope and safeguards</summary><p className="muted">Only the category is copied to other transactions. Their types, notes and amounts are kept. Transfers and card payments remain excluded from spending. Spaces and letter case are ignored; digits, accents and punctuation must match. Confirmed decisions in this category are kept.</p></details>
                            {scope.incompatible > 0 && <p>{scope.incompatible} {scope.incompatible === 1 ? "transaction excluded" : "transactions excluded"} : this category is incompatible with their transaction type. Other confirmed decisions in this category are kept.</p>}
                        </div>}
                        {decision.category === "savings-investments" && <p className="muted">Excluded from spending. Choose Transfer for a movement between accounts, Investment or contribution for a contribution, or Needs review if unsure. Inflows and outflows stay separate. Returns are not calculated.</p>}
                        {decision.category === "groceries" && <p className="muted">Check the receipt for mixed purchases of food and other items. The merchant suggestion does not establish what was in the purchase.</p>}
                        {decision.category === "pets" && <p className="muted">Pet food, vet care, medication, grooming and insurance. Confirm the purchase type against the receipt, not just the merchant name.</p>}
                        <details className="finance-decision-note"><summary>Note and audit</summary>                        <label>
                            Decision note
                            <textarea
                                maxLength={1000}
                                disabled={busy || staleDraft}
                                value={decision.note}
                                onChange={(e) =>
                                    setDecision({
                                        ...decision,
                                        note: e.target.value,
                                    })
                                }
                            />
                        </label></details>
                        <Sources sources={editRow.sources} />
                        <RegisterProvenance observations={unified.provenance.get(editRow.id) ?? []}/>
                        <div className="finance-decision-actions">
                            <button className="button" type="submit" disabled={busy || staleDraft} aria-describedby={allSameName ? "finance-bulk-scope" : undefined}>
                                {busy
                                    ? "Saving…"
                                    : allSameName ? `Save ${scope?.affected.length ?? 1} transactions` : "Save decision"}
                            </button>
                            <button className="button secondary" type="button" disabled={busy || staleDraft} aria-describedby={allSameName ? "finance-bulk-scope" : undefined} onClick={() => void saveDecision(true)}>{allSameName ? `Save and next (${scope?.affected.length ?? 1} transactions)` : "Save and next"}</button>
                        </div>
                        {categoryPayments && <button className="button secondary" type="button" disabled={busy} onClick={() => setEditing(null)}>Back to category payments</button>}
                        {staleDraft && <button className="button secondary" type="button" disabled={busy} onClick={() => void reloadDecision()}>Reload the decision from your PC and replace this draft</button>}
                        {busy && <p role="status">{staleDraft ? "Refreshing from your PC…" : "Saving on your PC…"}</p>}
                        {message && staleDraft && <Notice>{message}</Notice>}
                        {error && !importOpen && <Notice error>{error}</Notice>}
                    </form>
                )}
            </Sheet>
        </section>
    );
}
