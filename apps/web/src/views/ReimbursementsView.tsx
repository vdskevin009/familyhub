import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleDollarSign, ExternalLink } from "lucide-react";
import { dateLabel } from "../domain";
import { googleBridge } from "../google";
import { buildInvoiceHistoryCases, excludeAssignedUnmatched, filterInvoiceHistoryCases, filterReimbursementWorkflowCases, healthcareTitle, insurerEvidenceExpenseCases, mergeInvoiceItems, mergeReconciliationHistory, namedInsurerReimbursementAmount, primaryReimbursementAmount, reimbursementActionLabel, reimbursementCaseStatus, reimbursementEvidenceSources, reimbursementInvoicePdfOptions, reimbursementWorkflowStatus, reimbursementWorkflowSummary, secondaryReimbursementAmount } from "../invoice-state";
import type { InvoiceHistoryFilter, ReimbursementCaseStatus, ReimbursementInvoicePdfOption, ReimbursementPersonScope, WorkflowStatusFilter } from "../invoice-state";
import type { HubState } from "../state";
import type { MatchAssignment, ReconciliationCase, ReimbursementItem, ReimbursementWorkflowStatus, UnmatchedReimbursement } from "../types";
import { fetchInvoices, fetchBlueCrossStatus, syncBlueCross, fetchDesjardinsStatus, syncDesjardins, manualReconciliationWorkerVersion, setManualMatch, setMatchDecision, setReimbursementWorkflowStatus, setUnmatchedIgnored, testWorker, viewWorkerAttachment, workerVersionAtLeast } from "../worker";
import type { BlueCrossSyncStatus, BlueCrossSyncResult, DesjardinsSyncStatus, DesjardinsSyncResult } from "../worker";
import { SourceStatus, useOnline } from "../ui/SourceStatus";
import GmailSourceReview, { gmailSourceCaption, gmailSyncStatus } from "./GmailSourceReview";
import type { InvoiceSnapshot } from "../worker";
import ReconciliationQueue from "./ReconciliationQueue";
import { manualMatchExpenseId, manualMatchUnavailableReason } from "../reconciliation-triage";
import ClaimCard, { claimNeedsAttention } from "./ClaimCard";
import { CardSkeleton } from "../ui/CardSkeleton";
import ClaimDossier from "./ClaimDossier";
import { FilterButton, FilterChips, Notice, PageHeader, SearchField, Sheet, SkeletonList, useSessionValue, type ActiveFilter } from "../ui/primitives";
import { applicableInsurerPreview, insurerSyncMessage, insurerCollectionNeedsRefresh, insurerCoverageNotice, insurerCoverageSummary, invoiceCollectionNotice } from "../insurer-sync";
import { useMutations } from "../ui/use-mutations";
import { fetchPortalReconnect, reconnectPortal, type PortalReconnect } from "../worker";
import { requireSaved } from "../ui/mutation-queue";
import { sumKnownAmounts } from "../ui/known-amount";
import "../reimbursements-visual.css";

import { useAnimatedGoalCents } from "../ui/useAnimatedGoalCents";
const PrepareClaim = lazy(() => import("./PrepareClaim"));

type Props = { hub: HubState };
const statusCopy: Record<ReimbursementCaseStatus, string> = {
  "fully-reimbursed": "Fully reimbursed",
  "waiting-primary": "Waiting for primary",
  "waiting-secondary": "Waiting for secondary",
  "patient-balance": "Patient balance",
  "needs-attention": "Needs attention"
};

function money(value: number | null | undefined, code = "CAD"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  try { return new Intl.NumberFormat("en-CA", { style: "currency", currency: code || "CAD" }).format(value); }
  catch { return `${value.toFixed(2)} ${code || "CAD"}`; }
}

function ClaimEstimate({ value, busy, scope }: { value: number | null; busy: boolean; scope: string }) {
  if (busy) return <span className="claim-amount-skeleton" aria-label="Loading amount" role="status" />;
  return value === null ? <>-</> : <AnimatedClaimEstimate value={value} key={scope} />;
}

function AnimatedClaimEstimate({ value }: { value: number }) {
  const [scope] = useState(() => ({}));
  const cents = useAnimatedGoalCents(Math.round(value * 100), scope, "");
  return <span aria-label={money(value)}>{money(cents / 100)}</span>;
}

function SummaryAmount({ label, value, caption }: { label: string; value: ReturnType<typeof sumKnownAmounts>; caption: string }) {
  return <article><small>{label}</small><strong>{money(value.amount)}{value.unknown > 0 && value.amount !== null ? " + ?" : ""}</strong><span>{value.unknown ? `${value.unknown} amount${value.unknown === 1 ? "" : "s"} to confirm` : caption}</span></article>;
}

function dateValue(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

function dossierDate(value: string | null | undefined) {
  const date = new Date((value?.slice(0, 10) || "") + "T12:00:00Z");
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-CA", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date) : "Date to confirm";
}

function unmatchedReason(item: UnmatchedReimbursement): string {
  if (item.Reason === "ambiguous-match") return "More than one expense could match this reimbursement. FamilyHub left it unmatched.";
  if (item.Reason === "missing-insurer") return "The insurer could not be identified confidently.";
  if (item.Reason === "needs-review") return "The imported document needs classification review before matching.";
  return "No healthcare expense could be matched confidently.";
}

function reimbursementAmount(item: ReimbursementItem): number | null {
  return item.ReimbursedAmount ?? item.DetectedAmount ?? null;
}

export default function ReimbursementsView({ hub }: Props) {
  const [preparingExpense, setPreparingExpense] = useState("");
  const [preparingInsurer, setPreparingInsurer] = useState<"blue-cross" | "desjardins">();
  const [reviewingExpense, setReviewingExpense] = useState("");
  const [busy, setBusy] = useState(() => Boolean(hub.worker.Endpoint.trim() && hub.worker.ApiKey.trim()));
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [invoiceNotice, setInvoiceNotice] = useState<string | null>(null);
  const [gmailSnapshot, setGmailSnapshot] = useState<InvoiceSnapshot | null>(null);
  const [messageKey, setMessageKey] = useState("");
  const closeSources = () => { setSourcesOpen(false); setMessageKey(""); };
  const [lastSuccess, setLastSuccess] = useState("");
  const [savingId, setSavingId] = useState("");
  const [savedMessage, setSavedMessage] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(() => new URLSearchParams(location.search).get("sources") === "1");
  const [linkedRecord, setLinkedRecord] = useState(() => new URLSearchParams(location.search).get("record"));
  const linkedQueue = new URLSearchParams(location.search).get("queue") === "unmatched";
  const [reconnects, setReconnects] = useState<Partial<Record<"bluecross" | "desjardins", PortalReconnect>>>({});
  const reconnectStarting = useRef(false);
  const refreshedApply = useRef("");
  const reconnectBusy = Object.values(reconnects).some(job => job?.state === "running");
  const [query, setQuery] = useSessionValue("claims.query", "", (value): value is string => typeof value === "string");
  const refreshEpoch = useRef(0);
  const activeConnection = useRef<{ worker: HubState["worker"] } | null>(null);
  const [selectedClaimIds, setSelectedClaimIds] = useState<Set<string>>(() => new Set());
  const [bulkIgnoring, setBulkIgnoring] = useState(false);
  const [savedFilters, setSavedFilters] = useSessionValue<InvoiceHistoryFilter[]>("claims.details", [], (value): value is InvoiceHistoryFilter[] => Array.isArray(value) && value.every(item => ["fully-reimbursed", "not-fully-reimbursed", "primary", "secondary"].includes(item)));
  const filters = useMemo(() => new Set(savedFilters), [savedFilters]);
  const setFilters = (next: Set<InvoiceHistoryFilter> | ((previous: Set<InvoiceHistoryFilter>) => Set<InvoiceHistoryFilter>)) => setSavedFilters(previous => [...(typeof next === "function" ? next(new Set(previous)) : next)]);
  const [personScope, setPersonScope] = useSessionValue<ReimbursementPersonScope>("claims.person", "all", (value): value is ReimbursementPersonScope => ["all", "Kevin", "Jasmine", "Nathan"].includes(value as string));
  const [workflowFilter, setWorkflowFilter] = useSessionValue<WorkflowStatusFilter>("claims.workflow", "open", (value): value is WorkflowStatusFilter => ["all", "open", "closed", "ignore"].includes(value as string));
  const [sourceFilter, setSourceFilter] = useSessionValue<"all" | "email" | "blue-cross" | "desjardins">("claims.source", "all", (value): value is "all" | "email" | "blue-cross" | "desjardins" => ["all", "email", "blue-cross", "desjardins"].includes(value as string));
  const [startDate, setStartDate] = useSessionValue("claims.startDate", "", (value): value is string => typeof value === "string");
  const [endDate, setEndDate] = useSessionValue("claims.endDate", "", (value): value is string => typeof value === "string");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [workerVersion, setWorkerVersion] = useState("");
  const [screen, setScreen] = useSessionValue<"claims" | "reconcile">("claims.screen", "claims", (value): value is "claims" | "reconcile" => value === "claims" || value === "reconcile");
  const [blueCrossStatus, setBlueCrossStatus] = useState<BlueCrossSyncStatus | null>(null);
  const [blueCrossResult, setBlueCrossResult] = useState<BlueCrossSyncResult | null>(null);
  const [blueCrossBusy, setBlueCrossBusy] = useState(false);
  const [desjardinsStatus, setDesjardinsStatus] = useState<DesjardinsSyncStatus | null>(null);
  const [desjardinsResult, setDesjardinsResult] = useState<DesjardinsSyncResult | null>(null);
  const [desjardinsBusy, setDesjardinsBusy] = useState(false);
  const paired = Boolean(hub.worker.Endpoint.trim() && hub.worker.ApiKey.trim());
  const manualActionsAvailable = !workerVersion || workerVersionAtLeast(workerVersion, manualReconciliationWorkerVersion);

  function currentConnection() {
    const connection = activeConnection.current;
    return connection && connection.worker.Endpoint === hub.worker.Endpoint && connection.worker.ApiKey === hub.worker.ApiKey ? connection : null;
  }

  async function refresh(quiet = false) {
    const connection = currentConnection();
    if (!paired || !connection) return;
    const epoch = ++refreshEpoch.current;
    const invoiceRequest = fetchInvoices(hub.worker);
    if (!quiet) {
      setBusy(true); setRefreshError("");
      const isCurrent = () => epoch === refreshEpoch.current && connection === activeConnection.current;
      void fetchBlueCrossStatus(hub.worker).then(status => { if (isCurrent()) setBlueCrossStatus(status); }).catch(() => {});
      void fetchDesjardinsStatus(hub.worker).then(status => { if (isCurrent()) setDesjardinsStatus(status); }).catch(() => {});
    }
    try {
      const snapshot = await invoiceRequest;
      if (epoch !== refreshEpoch.current || connection !== activeConnection.current) return;
      hub.setReimbursements(previous => {
        const items = mergeInvoiceItems(previous.Items, snapshot.items);
        return {
          ...previous,
          SchemaVersion: 2,
          Items: items,
          Reconciliations: mergeReconciliationHistory(previous.Reconciliations ?? [], snapshot.reconciliations, items),
          CleanupSuggestions: snapshot.cleanupSuggestions,
          ImportantMail: snapshot.importantMail,
          LearningDecisions: snapshot.learning.decisions,
          UnmatchedReimbursements: snapshot.unmatchedReimbursements,
          IgnoredUnmatchedReimbursements: snapshot.ignoredUnmatchedReimbursements,
          AgentReviews: snapshot.agentReviews ?? [],
          IgnoredExpenses: snapshot.ignoredExpenses ?? [],
          InvoiceCoverage: snapshot.coverage
        };
      });
      setLastSuccess(snapshot.lastSuccess || "");
      setInvoiceNotice(invoiceCollectionNotice(snapshot));
      setGmailSnapshot(snapshot);
    } catch (err) {
      if (epoch !== refreshEpoch.current || connection !== activeConnection.current) return;
      if (quiet) throw err;
      setRefreshError(err instanceof Error ? err.message : "The PC results could not be refreshed.");
    } finally { if (epoch === refreshEpoch.current && connection === activeConnection.current) setBusy(false); }
  }

  const { pending, pendingFor, queue } = useMutations({
    refresh: () => refresh(true),
    saved: count => setSavedMessage(`${count === 1 ? "Change" : `${count} changes`} saved on the PC.`),
    error: message => setError(message)
  });

  async function saveChange(key: string, label: string, action: () => Promise<{ saved: boolean }>) {
    if (!paired || bulkIgnoring) return false;
    // Invalidate an older read before a mutation, without guessing financial facts.
    if (!queue.busy) { ++refreshEpoch.current; setBusy(false); }
    setError(""); setSavedMessage("");
    return queue.enqueue(key, label, async () => requireSaved(await action()));
  }

  useEffect(() => {
    let stopped = false;
    activeConnection.current = paired ? { worker: hub.worker } : null;
    setGmailSnapshot(null); setMessageKey(""); setInvoiceNotice(null);
    setWorkerVersion(""); setBlueCrossStatus(null); setDesjardinsStatus(null); setLastSuccess("");
    setBlueCrossBusy(false); setDesjardinsBusy(false);
    if (!paired) { setBusy(false); setRefreshError(""); setInvoiceNotice(null); return; }
    void refresh();
    void testWorker(hub.worker).then(health => { if (!stopped) setWorkerVersion(health.version || ""); }).catch(() => { if (!stopped) setWorkerVersion(""); });
    return () => { stopped = true; activeConnection.current = null; ++refreshEpoch.current; };
  }, [paired, hub.worker.Endpoint, hub.worker.ApiKey]);

  const portalBusy = reconnectBusy || blueCrossStatus?.state === "syncing" || desjardinsStatus?.state === "syncing";

  async function runBlueCrossSync(apply: boolean) {
    const connection = currentConnection();
    if (!paired || !connection || blueCrossBusy || desjardinsBusy || portalBusy) return;
    setBlueCrossBusy(true); setError(""); setBlueCrossResult(null);
    try {
      const result = await syncBlueCross(hub.worker, apply);
      if (connection !== activeConnection.current) return;
      setBlueCrossResult(result);
      if (insurerCollectionNeedsRefresh(result, apply)) await refreshAppliedClaims();
      if (connection !== activeConnection.current) return;
      const status = await fetchBlueCrossStatus(hub.worker);
      if (connection === activeConnection.current) setBlueCrossStatus(status);
    } catch (err) { if (connection === activeConnection.current) setError(err instanceof Error ? err.message : "Blue Cross sync failed."); }
    finally { if (connection === activeConnection.current) setBlueCrossBusy(false); }
  }

  async function runDesjardinsSync(apply: boolean) {
    const connection = currentConnection();
    if (!paired || !connection || blueCrossBusy || desjardinsBusy || portalBusy) return;
    setDesjardinsBusy(true); setError(""); setDesjardinsResult(null);
    try {
      const result = await syncDesjardins(hub.worker, apply);
      if (connection !== activeConnection.current) return;
      setDesjardinsResult(result);
      if (insurerCollectionNeedsRefresh(result, apply)) await refreshAppliedClaims();
      if (connection !== activeConnection.current) return;
      const status = await fetchDesjardinsStatus(hub.worker);
      if (connection === activeConnection.current) setDesjardinsStatus(status);
    } catch (err) { if (connection === activeConnection.current) setError(err instanceof Error ? err.message : "Desjardins sync failed."); }
    finally { if (connection === activeConnection.current) setDesjardinsBusy(false); }
  }

  async function refreshAppliedClaims() {
    try { await refresh(true); }
    catch { throw new Error("Changes are saved on the PC, but the app could not reload them. Use Refresh saved claims; do not apply again."); }
  }

  async function reconnect(insurer: "bluecross" | "desjardins") {
    const connection = currentConnection();
    if (!connection || reconnectStarting.current || portalBusy || blueCrossBusy || desjardinsBusy) return;
    reconnectStarting.current = true;
    setError("");
    if (insurer === "bluecross") setBlueCrossResult(null); else setDesjardinsResult(null);
    try {
      const job = await reconnectPortal(hub.worker, insurer);
      if (connection === activeConnection.current) setReconnects(previous => ({ ...previous, [insurer]: job }));
    } catch (err) { if (connection === activeConnection.current) setError(err instanceof Error ? err.message : "Could not open insurer sign-in."); }
    finally { reconnectStarting.current = false; }
  }

  useEffect(() => {
    if (!paired || !workerVersionAtLeast(workerVersion, "2.14.0")) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let collecting = false;
      try {
        const [bc, dj, bcStatus, djStatus] = await Promise.all([
          fetchPortalReconnect(hub.worker, "bluecross"), fetchPortalReconnect(hub.worker, "desjardins"),
          fetchBlueCrossStatus(hub.worker), fetchDesjardinsStatus(hub.worker)
        ]);
        if (stopped) return;
        collecting = [bc.state, dj.state].includes("running") || [bcStatus.state, djStatus.state].includes("syncing");
        setReconnects({ bluecross: bc, desjardins: dj });
        setBlueCrossStatus(bcStatus); setDesjardinsStatus(djStatus);
        const applied = [bcStatus.lastAppliedAt, djStatus.lastAppliedAt].filter(Boolean).join("|");
        if (applied && refreshedApply.current !== applied) {
          try {
            await refreshAppliedClaims();
            if (!stopped) refreshedApply.current = applied;
          } catch (err) { if (!stopped) setError((err as Error).message); }
        }
      } catch { /* Retain the current job until the PC can be reached again. Never resubmit. */ }
      if (!stopped) timer = setTimeout(() => void poll(), collecting ? 3000 : 30000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [paired, workerVersion, hub.worker.Endpoint, hub.worker.ApiKey]);

  async function decideMatch(assignment: MatchAssignment, decision: "confirmed" | "rejected") {
    await saveChange(`match:${assignment.ReimbursementDocumentId}`, decision === "confirmed" ? "Confirm match" : "Reject match",
      () => setMatchDecision(hub.worker, assignment.ReimbursementDocumentId, assignment.ExpenseDocumentId, decision));
  }
  async function matchUnmatched(item: ReconciliationCase, reimbursementId: string, confirmedServiceDate?: string) {
    const expenseId = manualMatchExpenseId(item);
    const current = hub.reimbursements.Reconciliations?.find(entry => !entry.PreviouslyFound
      && expenseId && (entry.ExpenseDocumentId === expenseId || entry.ExpenseDocumentIds?.includes(expenseId)));
    const reimbursement = hub.reimbursements.Items.find(entry => entry.Id === reimbursementId);
    if (confirmedServiceDate && current?.ServiceDate) { setError("This invoice already has a service date. Refresh before linking."); return false; }
    const reviewed = current && confirmedServiceDate ? { ...current, ServiceDate: confirmedServiceDate } : current;
    const unavailable = reviewed && reimbursement ? manualMatchUnavailableReason(reimbursement, reviewed) : "This expense is no longer current. Refresh and select it again.";
    if (!expenseId || unavailable) { setError(unavailable || "Select a current expense."); return false; }
    return saveChange(`manual-match:${reimbursementId}`, confirmedServiceDate ? "Confirm date and link" : "Match", () => setManualMatch(hub.worker, reimbursementId, expenseId, confirmedServiceDate));
  }
  async function changeUnmatchedIgnored(reimbursementId: string, ignored: boolean) {
    return saveChange(`unmatched-ignore:${reimbursementId}`, ignored ? "Ignore" : "Restore", () => setUnmatchedIgnored(hub.worker, reimbursementId, ignored));
  }

  async function openInvoicePdf(option: ReimbursementInvoicePdfOption) {
    if (option.Source !== "worker" || savingId) return;
    const source = invoiceById.get(option.ItemId);
    if (!source) { setError("Invoice source is no longer available. Refresh and try again."); return; }
    const key = `pdf:${option.ItemId}:${option.AttachmentIndex}`;
    setSavingId(key); setError(""); setSavedMessage("");
    try {
      await viewWorkerAttachment(hub.worker, source, option.AttachmentIndex);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invoice PDF could not be opened. Try again while the PC worker is online.");
    } finally { setSavingId(""); }
  }

  function workflowExpenseId(item: ReconciliationCase): string | null {
    return item.ExpenseDocumentId || item.ExpenseDocumentIds?.[0] || item.DocumentIds[0] || null;
  }

  async function ignoreSelectedClaims(items: ReconciliationCase[]) {
    if (!paired || bulkIgnoring || queue.busy) return;
    const targets = items.filter(item => workflowExpenseId(item) && reimbursementWorkflowStatus(item) !== "ignore" && selectedClaimIds.has(item.Id));
    if (!targets.length || !window.confirm(`Ignore ${targets.length} selected claims? Their evidence is kept and you can restore them from the Ignored filter.`)) return;
    ++refreshEpoch.current; setBusy(false);
    setBulkIgnoring(true); setError(""); setSavedMessage("");
    let saved = 0;
    try {
      // Enqueue the complete visible selection. Partial failures do not erase the remaining selection.
      await Promise.all(targets.map(item => queue.enqueue(`workflow:${workflowExpenseId(item)}`, "Ignore", async () => {
        const expenseId = workflowExpenseId(item)!;
        requireSaved(item.InferredFromInsurer && !item.InsurerEvidencePair ? await setUnmatchedIgnored(hub.worker, expenseId, true) : await setReimbursementWorkflowStatus(hub.worker, expenseId, "ignore"));
        saved++;
        setSelectedClaimIds(previous => { const next = new Set(previous); next.delete(item.Id); return next; });
      })));
      if (saved !== targets.length) setError(`${saved} of ${targets.length} claims were ignored. Unconfirmed changes remain selected; check the connection and refresh before retrying.`);
    } finally { setBulkIgnoring(false); }
  }

  async function changeWorkflow(item: ReconciliationCase, status: ReimbursementWorkflowStatus | "automatic") {
    const expenseId = workflowExpenseId(item);
    if (!expenseId) return;
    if (item.InferredFromInsurer && !item.InsurerEvidencePair && status !== "ignore" && status !== "automatic") {
      setError("This insurer-only claim supports Automatic or Ignore until an original expense is available."); return;
    }
    await saveChange(`workflow:${expenseId}`, status[0].toUpperCase() + status.slice(1), () => item.InferredFromInsurer && !item.InsurerEvidencePair
      ? setUnmatchedIgnored(hub.worker, expenseId, status === "ignore")
      : setReimbursementWorkflowStatus(hub.worker, expenseId, status));
  }

  const model = useMemo(() => {
    const byId = new Map(hub.reimbursements.Items.map(item => [item.Id, item]));
    const ignoredCases = (hub.reimbursements.IgnoredExpenses ?? []).map(item => ({
      ...item,
      WorkflowStatus: item.WorkflowStatus ?? "ignore" as const,
      WorkflowOrigin: item.WorkflowOrigin ?? "manual" as const
    }));
    const baseCases = [...(hub.reimbursements.Reconciliations ?? []), ...ignoredCases];
    const inferenceSources = [...(hub.reimbursements.UnmatchedReimbursements ?? []), ...(hub.reimbursements.IgnoredUnmatchedReimbursements ?? [])]
      .filter((item, index, all) => all.findIndex(candidate => candidate.DocumentId === item.DocumentId) === index);
    const inferredCases = insurerEvidenceExpenseCases(baseCases, inferenceSources, hub.reimbursements.Items);
    const inferredSourceIds = new Set(inferredCases.flatMap(item => item.DocumentIds));
    const cases = buildInvoiceHistoryCases([...baseCases, ...inferredCases], hub.reimbursements.Items);
    const unmatched = excludeAssignedUnmatched(hub.reimbursements.UnmatchedReimbursements ?? [], cases)
      .filter(result => !inferredSourceIds.has(result.DocumentId))
      .map(result => ({ result, item: byId.get(result.DocumentId) }))
      .filter((entry): entry is { result: UnmatchedReimbursement; item: ReimbursementItem } => Boolean(entry.item))
      .sort((a, b) => dateValue(b.item.ServiceDate || b.item.StatementDate || b.item.ReceivedAt)
        - dateValue(a.item.ServiceDate || a.item.StatementDate || a.item.ReceivedAt));
    const ignoredUnmatched = (hub.reimbursements.IgnoredUnmatchedReimbursements ?? [])
      .map(result => ({ result, item: byId.get(result.DocumentId) }))
      .filter((entry): entry is { result: UnmatchedReimbursement; item: ReimbursementItem } => Boolean(entry.item))
      .sort((a, b) => dateValue(b.item.ServiceDate || b.item.StatementDate || b.item.ReceivedAt)
        - dateValue(a.item.ServiceDate || a.item.StatementDate || a.item.ReceivedAt));
    return { cases, unmatched, ignoredUnmatched };
  }, [hub.reimbursements.Items, hub.reimbursements.Reconciliations, hub.reimbursements.IgnoredExpenses, hub.reimbursements.UnmatchedReimbursements, hub.reimbursements.IgnoredUnmatchedReimbursements]);

  const reviews = new Map((hub.reimbursements.AgentReviews ?? []).map(review => [review.key, review]));
  const invoiceById = useMemo(() => new Map(hub.reimbursements.Items.map(item => [item.Id, item])), [hub.reimbursements.Items]);
  const ignoredSourceIds = useMemo(() => new Set((hub.reimbursements.IgnoredUnmatchedReimbursements ?? []).map(item => item.DocumentId)), [hub.reimbursements.IgnoredUnmatchedReimbursements]);
  const scopedCases = useMemo(() => filterReimbursementWorkflowCases(model.cases, personScope, "all"), [model.cases, personScope]);
  const scopedUnmatched = useMemo(() => model.unmatched.filter(({ item }) => personScope === "all" || item.Member === personScope), [model.unmatched, personScope]);
  const scopedIgnoredUnmatched = useMemo(() => model.ignoredUnmatched.filter(({ item }) => personScope === "all" || item.Member === personScope), [model.ignoredUnmatched, personScope]);

  const scopeSummaries = useMemo(() => {
    const scopes: ReimbursementPersonScope[] = ["all", "Kevin", "Jasmine", "Nathan"];
    return new Map(scopes.map(scope => [scope, reimbursementWorkflowSummary(model.cases, scope)]));
  }, [model.cases]);

  const workflowCounts = useMemo(() => ({
    open: scopedCases.filter(item => reimbursementWorkflowStatus(item) === "open").length,
    closed: scopedCases.filter(item => reimbursementWorkflowStatus(item) === "closed").length,
    ignore: scopedCases.filter(item => reimbursementWorkflowStatus(item) === "ignore").length
  }), [scopedCases]);

  const workflowScopedCases = useMemo(() => filterReimbursementWorkflowCases(model.cases, personScope, workflowFilter),
    [model.cases, personScope, workflowFilter]);

  const finance = useMemo(() => {
    const cad = workflowScopedCases.filter(item => !item.PreviouslyFound && reimbursementWorkflowStatus(item) !== "ignore" && (item.Currency || "CAD") === "CAD");
    return {
      totalPaid: sumKnownAmounts(cad.map(item => item.OriginalAmount)),
      desjardins: sumKnownAmounts(cad.map(item => namedInsurerReimbursementAmount(item, "Desjardins", invoiceById))),
      blueCross: sumKnownAmounts(cad.map(item => namedInsurerReimbursementAmount(item, "Blue Cross", invoiceById))),
      outstanding: sumKnownAmounts(cad.map(item => item.PotentialRemaining)),
      attention: workflowScopedCases.filter(item => reimbursementWorkflowStatus(item) === "open" && reimbursementCaseStatus(item) === "needs-attention").length
        + (workflowFilter === "open" || workflowFilter === "all" ? scopedUnmatched.length : 0)
    };
  }, [workflowScopedCases, workflowFilter, scopedUnmatched, invoiceById]);

  const filterCounts = useMemo(() => ({
    fully: scopedCases.filter(item => reimbursementCaseStatus(item) === "fully-reimbursed").length,
    outstanding: scopedCases.filter(item => reimbursementCaseStatus(item) !== "fully-reimbursed").length,
    primary: scopedCases.filter(item => (primaryReimbursementAmount(item) ?? 0) > 0).length,
    secondary: scopedCases.filter(item => (secondaryReimbursementAmount(item) ?? 0) > 0).length,
    email: scopedCases.filter(item => reimbursementEvidenceSources(item, invoiceById).includes("Email")).length,
    blueCross: scopedCases.filter(item => reimbursementEvidenceSources(item, invoiceById).includes("Blue Cross")).length,
    desjardins: scopedCases.filter(item => reimbursementEvidenceSources(item, invoiceById).includes("Desjardins")).length
  }), [invoiceById, scopedCases]);

  const activeFilterCount = filters.size
    + (workflowFilter === "open" ? 0 : 1)
    + (sourceFilter === "all" ? 0 : 1)
    + (startDate ? 1 : 0)
    + (endDate ? 1 : 0);
  const workflowLabel = workflowFilter === "all"
    ? "All"
    : workflowFilter[0].toUpperCase() + workflowFilter.slice(1);
  const workflowVisibleCount = workflowFilter === "open"
    ? workflowCounts.open
    : workflowFilter === "closed"
      ? workflowCounts.closed
      : workflowFilter === "ignore"
        ? workflowCounts.ignore
        : scopedCases.length;

  const filteredCases = useMemo(() => {
    if (linkedRecord) return model.cases.filter(item => item.Id === linkedRecord || item.DocumentIds.includes(linkedRecord));
    const history = filterInvoiceHistoryCases(workflowScopedCases, filters);
    const source = sourceFilter === "email" ? "Email" : sourceFilter === "blue-cross" ? "Blue Cross" : sourceFilter === "desjardins" ? "Desjardins" : null;
    return history.filter(item => {
      if (source && !reimbursementEvidenceSources(item, invoiceById).includes(source)) return false;
      if (query.trim() && ![healthcareTitle(item), item.Member, item.ServiceType, item.ServiceDate, item.Summary].filter(Boolean).join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) return false;
      const serviceDay = item.ServiceDate?.slice(0, 10)
        || invoiceById.get(item.DocumentIds[0])?.ReceivedAt?.slice(0, 10)
        || "";
      if (startDate && (!serviceDay || serviceDay < startDate)) return false;
      if (endDate && (!serviceDay || serviceDay > endDate)) return false;
      return true;
    });
  }, [endDate, filters, invoiceById, query, sourceFilter, startDate, workflowScopedCases, linkedRecord, linkedQueue, model.cases]);

  const priorityGroups = useMemo(() => {
    if (linkedRecord || workflowFilter !== "open") return [{ label: "", items: filteredCases }];
    const needsAttention = filteredCases.filter(claimNeedsAttention);
    return [{ label: "Needs attention", items: needsAttention }, { label: "In progress", items: filteredCases.filter(item => !claimNeedsAttention(item)) }]
      .filter(group => group.items.length > 0);
  }, [filteredCases, linkedRecord, workflowFilter]);
  const selectableVisibleCases = useMemo(() => filteredCases.filter(item =>
    reimbursementWorkflowStatus(item) !== "ignore" && Boolean(workflowExpenseId(item))),
    [filteredCases]);
  const selectedVisibleCount = selectableVisibleCases.filter(item => selectedClaimIds.has(item.Id)).length;
  const allVisibleSelected = selectableVisibleCases.length > 0 && selectedVisibleCount === selectableVisibleCases.length;

  useEffect(() => {
    const visible = new Set(selectableVisibleCases.map(item => item.Id));
    setSelectedClaimIds(previous => new Set([...previous].filter(id => visible.has(id))));
  }, [selectableVisibleCases.map(item => item.Id).join("|")]);

  const scopeLabel = personScope === "all" ? "All family" : personScope;

  function selectScope(scope: ReimbursementPersonScope) {
    setLinkedRecord(null);
    setQuery("");
    setPersonScope(scope);
    setWorkflowFilter("open");
    setSourceFilter("all");
    setStartDate(""); setEndDate("");
    setFilters(new Set<InvoiceHistoryFilter>());
    setFiltersOpen(false);
  }

  function toggleFilter(filter: InvoiceHistoryFilter) {
    setFilters(previous => {
      const next = new Set(previous);
      if (next.has(filter)) next.delete(filter);
      else next.add(filter);
      return next;
    });
  }

  function resetFilters() { setFilters(new Set<InvoiceHistoryFilter>()); setWorkflowFilter("open"); setSourceFilter("all"); setStartDate(""); setEndDate(""); setQuery(""); }
  const detailLabels: Record<InvoiceHistoryFilter, string> = { "fully-reimbursed": "Fully reimbursed", "not-fully-reimbursed": "Not fully reimbursed", primary: "Primary paid", secondary: "Secondary paid" };
  const activeChips: ActiveFilter[] = [
    ...(sourceFilter !== "all" ? [{ id: "source", label: sourceFilter === "email" ? "Email" : sourceFilter === "blue-cross" ? "Blue Cross" : "Desjardins", clear: () => setSourceFilter("all") }] : []),
    ...(startDate ? [{ id: "start", label: `From ${startDate}`, clear: () => setStartDate("") }] : []),
    ...(endDate ? [{ id: "end", label: `Through ${endDate}`, clear: () => setEndDate("") }] : []),
    ...[...filters].map(filter => ({ id: filter, label: detailLabels[filter], clear: () => toggleFilter(filter) }))
  ];

  const preparingNextInsurer = hub.reimbursements.Reconciliations?.find(entry => entry.ExpenseDocumentId === preparingExpense || entry.ExpenseDocumentIds?.includes(preparingExpense))?.NextInsurer;
  const linkedCase = linkedRecord ? filteredCases[0] : undefined;
  const linkedExpenseId = linkedCase ? workflowExpenseId(linkedCase) : null;
  const reviewingCase = model.cases.find(item => workflowExpenseId(item) === reviewingExpense);
  const dossierRevision = (item?: ReconciliationCase) => JSON.stringify([lastSuccess, item, item?.DocumentIds.map(id => invoiceById.get(id))]);
  const insurerFor = (item?: ReconciliationCase) => item?.NextInsurer === "Desjardins" ? "desjardins" as const : item?.NextInsurer === "Blue Cross" ? "blue-cross" as const : undefined;
  function beginPreparation(expenseId: string, insurer?: "blue-cross" | "desjardins") {
    setReviewingExpense(""); setPreparingInsurer(insurer); setPreparingExpense(expenseId);
  }
  function returnToList() {
    setLinkedRecord(null);
    const url = new URL(location.href); url.searchParams.delete("record"); url.searchParams.delete("queue");
    history.replaceState(null, "", url);
  }
  const coverageWarnings = ([["Desjardins", desjardinsStatus], ["Blue Cross", blueCrossStatus]] as const).flatMap(([name, status]) => {
    const now = Date.now(), message = insurerCoverageNotice(status, now); return message ? [{ name, status, message, summary: insurerCoverageSummary(status, now) }] : [];
  });
  const online=useOnline();
  const indicator=(id:string,read:boolean,warning:boolean,checking=false)=>({
    id,status:!paired?"unpaired":busy||checking?"loading":refreshError||!read?"error":"ready",coverage:{complete:!warning}
  });
  const claimSources=[
    indicator("gmail",!!gmailSnapshot,!!invoiceNotice||gmailSnapshot?.coverage?.complete===false,!!gmailSnapshot?.busy),
    indicator("blue-cross",!!blueCrossStatus,coverageWarnings.some(w=>w.name==="Blue Cross"),blueCrossBusy),
    indicator("desjardins",!!desjardinsStatus,coverageWarnings.some(w=>w.name==="Desjardins"),desjardinsBusy)
  ];
  const gmailCaption = gmailSnapshot && gmailSourceCaption(gmailSnapshot);
  const gmailStatus = gmailSnapshot
    ? gmailCaption === "Source details" ? gmailSyncStatus(gmailSnapshot) : gmailCaption
    : paired ? "Status unavailable" : "PC unpaired";
  const blueCrossWarning = coverageWarnings.find(entry => entry.name === "Blue Cross");
  const desjardinsWarning = coverageWarnings.find(entry => entry.name === "Desjardins");
  const coveragePanel = coverageWarnings.length > 0 && <section className="collection-coverage coverage-overview" aria-label="Insurer collection coverage">
    <details><summary><AlertTriangle size={18} aria-hidden="true" /><span><strong>{coverageWarnings.length} source{coverageWarnings.length === 1 ? "" : "s"} to review</strong><small>{coverageWarnings.map(entry => `${entry.name}: ${entry.summary}`).join(" · ")}</small></span></summary>
      {coverageWarnings.map(({ name, status, message }) => <div className="collection-warning" key={name} role="status"><div><strong>{name}</strong><p>{message}</p><small>{status?.lastSuccess ? `Last complete read: ${new Date(status.lastSuccess).toLocaleString("en-CA")}` : "No complete read confirmed"}</small></div></div>)}
    </details><button type="button" className="text-action" onClick={() => setSourcesOpen(true)} aria-haspopup="dialog">Review Sources</button>
  </section>;
  return <div className={`view-stack reimbursement-app-view${linkedRecord ? " reimbursement-dossier-view" : ""}`}>
    {preparingExpense && <Suspense fallback={<SkeletonList label="Loading claim preparation" />}><PrepareClaim key={preparingExpense} expenseId={preparingExpense}
      initialInsurer={preparingInsurer || (preparingNextInsurer === "Desjardins" ? "desjardins" : preparingNextInsurer === "Blue Cross" ? "blue-cross" : undefined)}
      config={hub.worker} onClose={() => setPreparingExpense("")} /></Suspense>}
    <Sheet open={Boolean(reviewingExpense)} onClose={() => setReviewingExpense("")} title="Reimbursement details" className="claims-review-sheet" description={reviewingCase ? `${reviewingCase.Member} · ${healthcareTitle(reviewingCase)}` : "Evidence and preparation"}>
      {reviewingExpense && <ClaimDossier key={reviewingExpense + ":" + reviewingCase?.NextInsurer} expenseId={reviewingExpense} initialInsurer={insurerFor(reviewingCase)} config={hub.worker} remaining={reviewingCase?.PotentialRemaining} sourceRevision={dossierRevision(reviewingCase)} preparationAllowed={Boolean(reviewingCase && reimbursementWorkflowStatus(reviewingCase) === "open" && !reviewingCase.InferredFromInsurer)} onPrepare={insurer => beginPreparation(reviewingExpense, insurer)} />}
    </Sheet>
    <PageHeader title={linkedRecord ? "Reimbursement" : "Claims"} subtitle={linkedCase ? `${healthcareTitle(linkedCase)} · ${linkedCase.Member === "unknown" ? "Member to confirm" : linkedCase.Member} · ${dossierDate(linkedCase.ServiceDate)}` : paired ? lastSuccess ? `Updated ${new Date(lastSuccess).toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit" })}` : "Saved results" : "Saved on this device"}>
      <SourceStatus claims sources={claimSources} online={online} checking={paired && (busy || claimSources.some(s=>s.status==="loading"))} configured={paired} onOpen={()=>setSourcesOpen(true)}/>
    </PageHeader>

    <Sheet open={sourcesOpen} onClose={closeSources} title={messageKey ? "Message summary" : "Sources & sync"} className="claims-review-sheet claims-sources-sheet">
      <div className="source-tools">
      <details className="claims-source-details" data-source="gmail">
        <summary hidden={Boolean(messageKey)}>Gmail <span>{gmailStatus}</span></summary>
        {!messageKey && gmailSnapshot?.lastSuccess && <small>Last complete read: {new Date(gmailSnapshot.lastSuccess).toLocaleString("en-CA")}</small>}
        {!messageKey && gmailSnapshot?.lastAttempt && <small>Last attempt: {new Date(gmailSnapshot.lastAttempt).toLocaleString("en-CA")}</small>}
      {sourcesOpen && paired && gmailSnapshot && <GmailSourceReview key={hub.worker.Endpoint}
        worker={hub.worker} snapshot={gmailSnapshot} selected={messageKey} select={setMessageKey}
        updated={next => { setGmailSnapshot(next); setInvoiceNotice(invoiceCollectionNotice(next)); }}
        refreshClaims={() => refresh(true)} blocked={busy || pending.length > 0 || blueCrossBusy || desjardinsBusy || portalBusy} />}
      </details>
      {!messageKey && <>
      {refreshError && <Notice error>{refreshError}</Notice>}
      {error && <Notice error onDismiss={() => setError("")}>{error}</Notice>}

    <details className="claims-source-details" data-source="bluecross">
      <summary>Blue Cross <span>{blueCrossBusy ? "Updating…" : blueCrossWarning?.summary || (blueCrossStatus?.lastSuccess ? "Complete read recorded" : "Status unverified")}</span></summary>
      {blueCrossWarning?.message && <p className="claims-source-warning">{blueCrossWarning?.message}</p>}
    <section className="bluecross-sync" aria-label="Blue Cross portal sync">
      <button type="button" className="button secondary compact-button" disabled={!paired || pending.length > 0 || blueCrossBusy || desjardinsBusy || portalBusy || !!workerVersion && !workerVersionAtLeast(workerVersion, "2.9.0")}
        onClick={() => void runBlueCrossSync(false)}>{blueCrossBusy ? "Updating Blue Cross…" : "Retry / update Blue Cross"}</button>
      {applicableInsurerPreview(blueCrossStatus, blueCrossResult) &&
        <button type="button" className="button secondary compact-button" disabled={blueCrossBusy || desjardinsBusy || portalBusy || pending.length > 0} onClick={() => void runBlueCrossSync(true)}>Apply Blue Cross</button>}
      <small>{blueCrossStatus?.loginConfigured === true ? "Automatic sign-in configured on PC" : blueCrossStatus?.loginConfigured === false ? "Automatic sign-in not configured" : ""}</small>
      <small role="status">{insurerSyncMessage(blueCrossStatus, blueCrossResult, blueCrossBusy)}</small>
      {blueCrossStatus?.lastSuccess && <small>Last complete read: {new Date(blueCrossStatus.lastSuccess).toLocaleString("en-CA")}</small>}
      {blueCrossStatus?.lastAttempt && <small>Last attempt: {new Date(blueCrossStatus.lastAttempt).toLocaleString("en-CA")}</small>}
      <details><summary>Sign-in options</summary>
      <button type="button" className="button secondary compact-button" disabled={!paired || !workerVersionAtLeast(workerVersion, "2.14.0") || pending.length > 0 || blueCrossBusy || desjardinsBusy || portalBusy} onClick={() => void reconnect("bluecross")}>Reconnect Blue Cross on PC</button>
      {reconnects.bluecross?.state === "running" && <small role="status">Complete sign-in and any verification in the Blue Cross window on your PC. The preview continues automatically; you can reopen this panel to check progress.</small>}
      {reconnects.bluecross?.state === "error" && <small role="alert">{reconnects.bluecross?.error}</small>}
      </details>
    </section>
    </details>

    <details className="claims-source-details" data-source="desjardins">
      <summary>Desjardins <span>{desjardinsBusy ? "Updating…" : desjardinsWarning?.summary || (desjardinsStatus?.lastSuccess ? "Complete read recorded" : "Status unverified")}</span></summary>
      {desjardinsWarning?.message && <p className="claims-source-warning">{desjardinsWarning?.message}</p>}
    <section className="bluecross-sync" aria-label="Desjardins portal sync">
      <button type="button" className="button secondary compact-button" disabled={!paired || pending.length > 0 || blueCrossBusy || desjardinsBusy || portalBusy || !!workerVersion && !workerVersionAtLeast(workerVersion, "2.10.0")}
        onClick={() => void runDesjardinsSync(false)}>{desjardinsBusy ? "Updating Desjardins…" : "Retry / update Desjardins"}</button>
      {desjardinsStatus?.applicable && applicableInsurerPreview(desjardinsStatus, desjardinsResult) && desjardinsStatus.previewAt && Date.now() - Date.parse(desjardinsStatus.previewAt) < 24 * 60 * 60_000 &&
        <button type="button" className="button secondary compact-button" disabled={blueCrossBusy || desjardinsBusy || portalBusy || pending.length > 0} onClick={() => void runDesjardinsSync(true)}>Apply Desjardins</button>}
      <small>{desjardinsStatus?.loginConfigured === true ? "Automatic sign-in configured on PC" : desjardinsStatus?.loginConfigured === false ? "Automatic sign-in not configured" : ""}</small>
      <small role="status">{insurerSyncMessage(desjardinsStatus, desjardinsResult, desjardinsBusy)}</small>
      {desjardinsStatus?.lastSuccess && <small>Last complete read: {new Date(desjardinsStatus.lastSuccess).toLocaleString("en-CA")}</small>}
      {desjardinsStatus?.lastRecoveryAt && <small>Selected payments recovered: {desjardinsStatus.recoveredRows} · {new Date(desjardinsStatus.lastRecoveryAt).toLocaleString("en-CA")}. Full-history coverage remains separate.</small>}
      {desjardinsStatus?.lastAttempt && <small>Last attempt: {new Date(desjardinsStatus.lastAttempt).toLocaleString("en-CA")}</small>}
      <details><summary>Sign-in options</summary>
      <button type="button" className="button secondary compact-button" disabled={!paired || !workerVersionAtLeast(workerVersion, "2.14.0") || pending.length > 0 || blueCrossBusy || desjardinsBusy || portalBusy} onClick={() => void reconnect("desjardins")}>Reconnect Desjardins on PC</button>
      {reconnects.desjardins?.state === "running" && <small role="status">Complete sign-in and any verification in the Desjardins window on your PC. The preview continues automatically; you can reopen this panel to check progress.</small>}
      {reconnects.desjardins?.state === "error" && <small role="alert">{reconnects.desjardins?.error}</small>}
      </details>
    </section>
    </details>

      <details className="claims-source-details"><summary>More options</summary>
      <p>Saved records appear in DJ/BC. Claims may move to Closed; only unmatched records enter To reconcile.</p>
      <button type="button" className="button secondary" disabled={!paired || busy || pending.length > 0 || bulkIgnoring} onClick={() => { setSourcesOpen(false); void refresh(); }}>Refresh saved claims</button>
        <details className="data-coverage"><summary>Set up automatic sign-in</summary><p>On the PC, run <code>scripts/Set-InsurerLogin.ps1</code> from the worker folder with its existing DataDirectory. Enter your login only in the masked local prompts. The same tool can replace or delete it. Worker 2.16.0 or later is required.</p><p>Update then tries one sign-in when the saved session expires. If verification is requested, use Reconnect on PC; collection continues after you finish signing in.</p></details>
        <details className="data-coverage"><summary>Invoice-search coverage</summary><p>{hub.reimbursements.InvoiceCoverage?.complete
          ? "Potential invoice search completed since June 1, 2025 for connected accounts. Scanned images and unreadable attachments may still need review."
          : "Historical collection since June 1, 2025 is not yet confirmed complete. Run the PC collection to resume it."} Insurance coverage is not confirmed by a receipt.</p></details>
      </details>
        {!paired && <p className="privacy-note">Connect your PC in More → Settings and tools to refresh or update sources. Saved records remain available offline.</p>}
      </>}
      </div>
    </Sheet>

    {refreshError && <div className="claims-refresh-error" role="status"><span>{model.cases.length || model.unmatched.length ? "Showing saved claims" : "Could not refresh claims"}</span><button type="button" className="text-action" onClick={() => void refresh()}>Try again</button></div>}
    {error && <Notice error onDismiss={() => setError("")}>{error}</Notice>}
    {workerVersion && !manualActionsAvailable && <div className="banner error" role="status"><AlertTriangle size={17} />PC worker {workerVersion} is outdated for manual reimbursement matching. Update/restart the FamilyHub worker to {manualReconciliationWorkerVersion} or later, then refresh this page.</div>}
    {savedMessage && <Notice success onDismiss={() => setSavedMessage("")}>{savedMessage}</Notice>}

    {linkedRecord && <div className="claim-dossier-return"><button type="button" className="text-action" onClick={returnToList}>Back to list</button><small>Filters saved</small></div>}
    {linkedRecord && !busy && !filteredCases.length && !model.unmatched.some(entry => entry.item.Id === linkedRecord) && <Notice>This claim is no longer available or has been matched since the link was created.</Notice>}
    {!linkedRecord && <section className="reimbursement-mode-tabs" aria-label="Claims workspace">
      <button type="button" className={(linkedRecord ? !linkedQueue || filteredCases.length > 0 : screen === "claims") ? "active" : ""} aria-pressed={linkedRecord ? !linkedQueue || filteredCases.length > 0 : screen === "claims"} onClick={() => { setLinkedRecord(null); setScreen("claims"); }}>
        Claims
      </button>
      <button type="button" className={(linkedRecord ? linkedQueue && !filteredCases.length : screen === "reconcile") ? "active" : ""} aria-pressed={linkedRecord ? linkedQueue && !filteredCases.length : screen === "reconcile"} onClick={() => { setLinkedRecord(null); setScreen("reconcile"); }}>
        To reconcile {!busy && <span>{model.unmatched.length}</span>}
      </button>
    </section>}

    {(linkedRecord ? !linkedQueue || filteredCases.length > 0 : screen === "claims") ? <>
    {!linkedRecord && <section className="claims-compact-controls" aria-label="Filter reimbursement history">
      <label className="claims-member"><span className="sr-only">Family member</span>
        <select value={personScope} onChange={event => selectScope(event.target.value as ReimbursementPersonScope)}>
          {(["all", "Kevin", "Jasmine", "Nathan"] as const).map(scope => <option key={scope} value={scope}>{scope === "all" ? "All family" : scope}</option>)}
        </select>
      </label>
      <FilterButton count={activeFilterCount + (query.trim() ? 1 : 0)} onClick={() => setFiltersOpen(true)} />
      <FilterChips filters={activeChips} onReset={resetFilters} />
    </section>}
    {!linkedRecord && <div className="claim-scope-summary">
    <details className="reimbursement-totals">
      <summary>
        <span><small>Potential to recover</small><strong><ClaimEstimate busy={busy} scope={personScope}
          value={scopeSummaries.get(personScope)!.knownAmounts || !scopeSummaries.get(personScope)!.open ? scopeSummaries.get(personScope)!.potentiallyRecoverable : null} />{!busy && scopeSummaries.get(personScope)!.unknownAmounts > 0 ? " + ?" : ""}</strong><small>{scopeLabel} · estimate, not guaranteed{!busy && scopeSummaries.get(personScope)!.unknownAmounts > 0 ? " · partial" : ""}</small></span>
        <span className="totals-disclosure">Totals <span aria-hidden="true">⌄</span></span>
      </summary>
      <section className="reimbursement-summary" aria-label={`${scopeLabel} reimbursement summary`}>
        <p className="privacy-note">Potential to recover is the outstanding balance, not payment history. Saved insurer records: <a href="?view=desjardins">Desjardins history</a> · <a href="?view=blue-cross">Blue Cross history</a>. Completed claims are in Closed or All.</p>
        <p className="privacy-note">Known CAD balances across all open claims in this family scope, including claims with a date to confirm. Search and detail filters do not change this total. Eligibility is not guaranteed. Ambiguous payment links are excluded until resolved.{scopeSummaries.get(personScope)!.unknownAmounts > 0 ? ` ${scopeSummaries.get(personScope)!.unknownAmounts} amounts still need confirmation.` : ""}</p>
        <p className="privacy-note">The figures below cover the {workflowLabel.toLowerCase()} workflow for {scopeLabel}; they are not totals for the entire insurer history.</p>
        <SummaryAmount label="Total expenses" value={finance.totalPaid} caption={scopeLabel} />
        <SummaryAmount label="Desjardins" value={finance.desjardins} caption="reimbursed" />
        <SummaryAmount label="Blue Cross" value={finance.blueCross} caption="reimbursed" />
        <SummaryAmount label="Remaining balance" value={finance.outstanding} caption={`${workflowLabel.toLowerCase()} workflow`} />
        <article className={finance.attention ? "summary-attention" : ""}><small>Needs attention</small><strong>{finance.attention}</strong><span>items</span></article>
      </section>
    </details>
    </div>}

    <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filter claims" className="claims-review-sheet"
      footer={<><button type="button" className="button secondary" onClick={resetFilters}>Reset</button><button type="button" className="button" onClick={() => setFiltersOpen(false)}>Show {filteredCases.length} claims</button></>}>
      <div className="filter-groups">
        <SearchField value={query} onChange={setQuery} label="Search claims" placeholder="Search claims…" />
        <div className="reimbursement-filter-group">
          <small>Workflow</small>
          <div className="reimbursement-filter-chips">
            <button type="button" className={`filter-chip ${workflowFilter === "open" ? "active" : ""}`} aria-pressed={workflowFilter === "open"} onClick={() => setWorkflowFilter("open")}>Open <span>{workflowCounts.open}</span></button>
            <button type="button" className={`filter-chip ${workflowFilter === "closed" ? "active" : ""}`} aria-pressed={workflowFilter === "closed"} onClick={() => setWorkflowFilter("closed")}>Closed <span>{workflowCounts.closed}</span></button>
            <button type="button" className={`filter-chip ${workflowFilter === "ignore" ? "active" : ""}`} aria-pressed={workflowFilter === "ignore"} onClick={() => setWorkflowFilter("ignore")}>Ignore <span>{workflowCounts.ignore}</span></button>
            <button type="button" className={`filter-chip ${workflowFilter === "all" ? "active" : ""}`} aria-pressed={workflowFilter === "all"} onClick={() => setWorkflowFilter("all")}>All <span>{scopedCases.length}</span></button>
          </div>
        </div>
        <div className="reimbursement-filter-group">
          <small>Sources</small>
          <div className="reimbursement-filter-chips">
            <button type="button" className={`filter-chip ${sourceFilter === "all" ? "active" : ""}`} onClick={() => setSourceFilter("all")}>All <span>{scopedCases.length}</span></button>
            <button type="button" className={`filter-chip ${sourceFilter === "email" ? "active" : ""}`} onClick={() => setSourceFilter("email")}>Email <span>{filterCounts.email}</span></button>
            <button type="button" className={`filter-chip ${sourceFilter === "blue-cross" ? "active" : ""}`} onClick={() => setSourceFilter("blue-cross")}>Blue Cross <span>{filterCounts.blueCross}</span></button>
            <button type="button" className={`filter-chip ${sourceFilter === "desjardins" ? "active" : ""}`} onClick={() => setSourceFilter("desjardins")}>Desjardins <span>{filterCounts.desjardins}</span></button>
          </div>
        </div>
        <div className="reimbursement-filter-group">
          <small>Service date</small>
          <div className="claims-date-range">
            <label><span>Start date</span><input type="date" value={startDate} max={endDate || undefined} onChange={event => setStartDate(event.target.value)} /></label>
            <label><span>End date</span><input type="date" value={endDate} min={startDate || undefined} onChange={event => setEndDate(event.target.value)} /></label>
            {(startDate || endDate) && <button type="button" className="mini-button subtle" onClick={() => { setStartDate(""); setEndDate(""); }}>Clear dates</button>}
          </div>
        </div>
        <div className="reimbursement-filter-group">
          <small>Reimbursement detail</small>
          <div className="reimbursement-filter-chips">
            <button type="button" className={`filter-chip ${filters.has("fully-reimbursed") ? "active" : ""}`} aria-pressed={filters.has("fully-reimbursed")} onClick={() => toggleFilter("fully-reimbursed")}>
              Fully reimbursed <span>{filterCounts.fully}</span>
            </button>
            <button type="button" className={`filter-chip ${filters.has("not-fully-reimbursed") ? "active" : ""}`} aria-pressed={filters.has("not-fully-reimbursed")} onClick={() => toggleFilter("not-fully-reimbursed")}>
              Not fully reimbursed <span>{filterCounts.outstanding}</span>
            </button>
            <button type="button" className={`filter-chip ${filters.has("primary") ? "active" : ""}`} aria-pressed={filters.has("primary")} onClick={() => toggleFilter("primary")}>
              Primary <span>{filterCounts.primary}</span>
            </button>
            <button type="button" className={`filter-chip ${filters.has("secondary") ? "active" : ""}`} aria-pressed={filters.has("secondary")} onClick={() => toggleFilter("secondary")}>
              Secondary <span>{filterCounts.secondary}</span>
            </button>
          </div>
        </div>
      </div>
    </Sheet>

    {linkedCase && linkedExpenseId && !linkedCase.InferredFromInsurer && reimbursementWorkflowStatus(linkedCase) === "open" && <ClaimDossier key={linkedCase.Id + ":" + linkedCase.NextInsurer} expenseId={linkedExpenseId} initialInsurer={insurerFor(linkedCase)} config={hub.worker} remaining={linkedCase.PotentialRemaining} sourceRevision={dossierRevision(linkedCase)} preparationAllowed onPrepare={insurer => beginPreparation(linkedExpenseId, insurer)} />}
    {linkedRecord && paired && <details className="claim-dossier-coverage"><summary>{coverageWarnings.length ? `${coverageWarnings.length} collection${coverageWarnings.length === 1 ? "" : "s"} to review` : "Collection status and freshness"}</summary>{coveragePanel}<p>Check Sources for recent collection dates and coverage.</p></details>}
    <section className="reimbursement-history" aria-labelledby="reimbursement-history-title" aria-busy={busy && !linkedRecord}>
      <div className="reimbursement-history-heading">
        <h2 id="reimbursement-history-title">{busy && !linkedRecord ? "Loading claims" : workflowFilter === "open" && !linkedRecord ? "Open claims" : workflowFilter === "closed" && !linkedRecord ? "Closed claims" : `${filteredCases.length} claims`}{!busy && workflowFilter !== "open" && <span> · Newest first</span>}</h2>
        {selectableVisibleCases.length > 0 && <button type="button" className="text-action" disabled={!paired || bulkIgnoring || pending.length > 0} onClick={() => { setSelecting(value => !value); setSelectedClaimIds(new Set()); }}>{selecting ? "Done" : "Select"}</button>}
      </div>
      {selecting && selectableVisibleCases.length > 0 && <div className="claims-bulk-actions" role="toolbar" aria-label="Bulk claim actions">
        <label className="claims-select-all">
          <input type="checkbox" checked={allVisibleSelected}
            onChange={() => setSelectedClaimIds(allVisibleSelected ? new Set() : new Set(selectableVisibleCases.map(item => item.Id)))} />
          <span>{allVisibleSelected ? "Clear visible" : "Select all visible"}</span>
        </label>
        {selectedVisibleCount > 0 && <>
          <span className="claims-selected-count">{selectedVisibleCount} selected</span>
          <button type="button" className="mini-button danger" disabled={!paired || bulkIgnoring || pending.length > 0 || busy}
            onClick={() => void ignoreSelectedClaims(selectableVisibleCases)}>
            {bulkIgnoring ? "Ignoring…" : `Ignore selected (${selectedVisibleCount})`}
          </button>
        </>}
      </div>}

      {busy && !linkedRecord && <div className="claims-loading-cards" aria-label="Loading claim cards" role="status">
        {(filteredCases.length ? priorityGroups : [{ label: "", items: [null, null, null] }]).map(({ label, items }, group) =>
          <div key={group} className="claims-list-group" aria-hidden="true">
            {label && <div className="claims-group-heading"><span className="claim-amount-skeleton" /></div>}
            {items.map((_, index) => <div key={index} className="surface claims-loading-card"><CardSkeleton layout="details" /></div>)}
          </div>)}
      </div>}
      {!busy && !model.cases.length && <div className="empty-state reimbursement-empty"><CircleDollarSign size={30} /><strong>No healthcare expenses yet</strong><span>Run the PC collection after importing invoices and insurer statements.</span></div>}
      {!busy && !!model.cases.length && !filteredCases.length && <div className="empty-state reimbursement-empty"><strong>No invoices match these filters</strong><span>Change the workflow, person or source filters to continue the review.</span></div>}

      <div className="expense-list" hidden={busy && !linkedRecord}>
        {priorityGroups.map(({ label, items }) => <div className="claims-list-group" key={label}>
          {label && <div className="claims-group-heading"><h3>{label}</h3><span>{items.length} {items.length === 1 ? "claim" : "claims"}</span></div>}
          {items.map(item => <ClaimCard key={item.Id} compact={!linkedRecord} item={item} invoiceById={invoiceById} unmatched={model.unmatched}
          paired={paired} manualActionsAvailable={manualActionsAvailable} busy={bulkIgnoring}
          savingId={pending[0]?.key || savingId} selecting={selecting} selected={selectedClaimIds.has(item.Id)}
          pending={pendingFor(`workflow:${workflowExpenseId(item)}`)}
          toggleSelected={() => setSelectedClaimIds(previous => { const next = new Set(previous); if (next.has(item.Id)) next.delete(item.Id); else next.add(item.Id); return next; })}
          operationError={error} operationMessage={savedMessage}
          allCases={model.cases} ignoredSourceIds={ignoredSourceIds}
          unmatchedSourceIds={new Set((hub.reimbursements.UnmatchedReimbursements || []).map(source => source.DocumentId))}
          reviewExplanation={reviews.get(`case:${item.DocumentIds[0]}`)?.explanation}
          changeWorkflow={changeWorkflow} decideMatch={decideMatch} matchUnmatched={matchUnmatched}
          changeUnmatchedIgnored={changeUnmatchedIgnored} openInvoicePdf={openInvoicePdf} reviewDossier={!linkedRecord ? setReviewingExpense : undefined} prepareClaim={workerVersionAtLeast(workerVersion, "2.12.0") ? beginPreparation : undefined} />)}
        </div>)}
      </div>
      {!linkedRecord && !busy && workflowFilter === "open" && workflowCounts.closed > 0 && <button type="button" className="text-action claims-history-link" onClick={() => setWorkflowFilter("closed")}>View closed claims</button>}
      {!linkedRecord && !busy && workflowFilter === "closed" && <button type="button" className="text-action claims-history-link" onClick={() => setWorkflowFilter("open")}>Back to open claims</button>}
    </section>

    </> : busy && !linkedRecord ? <div className="claims-loading-cards" role="status" aria-label="Loading reconciliation queue"><div className="surface claims-loading-card"><CardSkeleton layout="details" /></div></div> : <ReconciliationQueue
      items={hub.reimbursements.Items}
      cases={model.cases}
      unmatched={linkedRecord ? model.unmatched.filter(entry => entry.item.Id === linkedRecord) : scopedUnmatched}
      ignoredUnmatched={linkedRecord ? [] : scopedIgnoredUnmatched}
      personScope={linkedRecord ? "all" : personScope}
      paired={paired}
      manualActionsAvailable={manualActionsAvailable}
      busy={busy || bulkIgnoring}
      savingId={pending[0]?.key || savingId}
      operationError={error} operationMessage={savedMessage}
      onPersonScopeChange={selectScope}
      onMatch={matchUnmatched}
      onIgnore={changeUnmatchedIgnored}
      openPdf={openInvoicePdf}
    />}
  </div>;
}
