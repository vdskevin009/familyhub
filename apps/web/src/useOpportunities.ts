import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkerConfig, SavingsState } from "./types";
import { workerRequestHeaders } from "./worker-transport";
import { fetchInvoices, fetchFinances, fetchSharedSavings, fetchSharedResearch } from "./worker";
import { fetchMortgage } from "./mortgage-api";
import { useDashboardContributions } from "./useDashboardContributions";
import { groceryRequest, loadGroceries } from "./grocery-api";
import type { GroceryPlan } from "../../worker/src/grocery-planning";
import type { OpportunityActionsSnapshot } from "../../worker/src/opportunity-actions";
import { applyOpportunityDecisions, buildOpportunityFeed, claimCoverage, dateOnly, sourceLabels, type Opportunity, type OpportunityInputs, type SourceHealth, type SourceId } from "./opportunities";

const sourceIds = Object.keys(sourceLabels) as SourceId[];
export function emptyOpportunityInputs(status: SourceHealth["status"] = "loading"): OpportunityInputs {
  return Object.fromEntries(sourceIds.map(id => [id, { id, label: sourceLabels[id], status, data: null, checkedAt: null, sourceDate: null, error: null }])) as OpportunityInputs;
}
const latestDate = (values: (string | null | undefined)[]) => values.map(dateOnly).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
function observationDate(id: SourceId, value: unknown): string | null {
  switch (id) {
    case "claims": return dateOnly((value as OpportunityInputs["claims"]["data"])?.lastSuccess);
    case "contracts": return latestDate((value as NonNullable<OpportunityInputs["contracts"]["data"]>).records.map(r => r.contract.billing?.asOf));
    case "research": return latestDate((value as NonNullable<OpportunityInputs["research"]["data"]>).jobs.flatMap(j => j.report?.offers.map(o => o.checkedAt) ?? []));
    case "finances": return dateOnly((value as OpportunityInputs["finances"]["data"])?.data?.collectedOn);
    case "groceries": return latestDate((value as GroceryPlan).prices.map(p => p.evidence.date));
    case "purchases": return latestDate((value as NonNullable<OpportunityInputs["purchases"]["data"]>).records.map(r => r.receipt.date));
    case "mortgage": return latestDate((value as NonNullable<OpportunityInputs["mortgage"]["data"]>).snapshots.map(s => s.collectedAt));
  }
}
export type OpportunityLoaders = Record<SourceId, () => Promise<unknown>>;
/** Each read settles independently. Retrieval time never substitutes for evidence time. */
export async function collectOpportunitySources(loaders: OpportunityLoaders, publish: (source: SourceHealth & { data: unknown }) => void, now = () => new Date().toISOString()) {
  return Promise.allSettled(sourceIds.map(async id => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const data = await Promise.race([loaders[id](), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("timeout")), 35_000); })]);
      if (!data || typeof data !== "object") throw new Error("invalid-source");
      const sourceDate = observationDate(id, data);
      publish({ id, label: sourceLabels[id], status: "ready", data, checkedAt: now(), sourceDate, error: null, ...(id === "claims" ? { coverage: claimCoverage(data as NonNullable<OpportunityInputs["claims"]["data"]>) } : {}) });
    } catch {
      // Remote errors may include private URLs or internal details. Keep the card message generic.
      publish({ id, label: sourceLabels[id], status: "error", data: null, checkedAt: now(), sourceDate: null, error: "Source unavailable. Check your PC and refresh." });
    } finally { if (timeout !== undefined) clearTimeout(timeout); }
  }));
}
export type OpportunityAction = "seen" | "snooze" | "dismiss" | "resolve" | "restore";
async function actionRequest(config: WorkerConfig, body?: object): Promise<OpportunityActionsSnapshot> {
  const response = await fetch(config.Endpoint.trim().replace(/\/$/, "") + "/opportunity-actions", {
    method: body ? "POST" : "GET", headers: workerRequestHeaders(config),
    ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error(response.status === 409 ? "The list changed on another device. Refresh before retrying." : response.status === 404 ? "Update your PC service to track actions." : "The action was not saved. Refresh before retrying.");
  const result = await response.json() as OpportunityActionsSnapshot;
  if (result.schema !== 1 || typeof result.revision !== "string" || !result.decisions || typeof result.decisions !== "object" || Array.isArray(result.decisions)) throw new Error("The response could not be read. No action was recorded.");
  return result;
}
export function saveOpportunityAction(config: WorkerConfig, expectedRevision: string, opportunity: Opportunity, action: OpportunityAction, options: { snoozedUntil?: string; reason?: string } = {}) {
  // One server decision governs this card and its exact reminder scope, including restore.
  return actionRequest(config, { expectedRevision, opportunityId: opportunity.id, evidenceVersion: opportunity.evidenceVersion,
    action, ...options, ...(opportunity.context ? { context: opportunity.context } : {}) });
}

const noReviews: NonNullable<SavingsState["Reviews"]> = [];
export function useOpportunities(config: WorkerConfig, reviews: SavingsState["Reviews"] = noReviews) {
  const configured = Boolean(config.Endpoint.trim() && config.ApiKey.trim());
  const [inputs, setInputs] = useState<OpportunityInputs>(() => emptyOpportunityInputs(configured ? "loading" : "unpaired"));
  const [feed, setFeed] = useState<Awaited<ReturnType<typeof buildOpportunityFeed>>>({ opportunities: [], recoverable: { amount: null, currency: "CAD", known: 0, unknown: 0 } });
  const [actions, setActions] = useState<OpportunityActionsSnapshot | null>(null), [actionError, setActionError] = useState(""), [actionBusy, setActionBusy] = useState(false);
  const [actionsLoading, setActionsLoading] = useState(configured);
  const [refreshId, setRefreshId] = useState(0), [clock, setClock] = useState(() => new Date().toISOString());
  const contributionRead = useDashboardContributions(config, refreshId);
  const [refreshing, setRefreshing] = useState(false);
  const [trackingAvailable, setTrackingAvailable] = useState(false);
  const completedRead = useRef(false);
  const active = useRef(0), actionLock = useRef(false), currentActions = useRef(actions);
  currentActions.current = actions;
  const refresh = useCallback(() => {
    if (!actionLock.current) setRefreshId(id => id + 1);
  }, []);
  useEffect(() => {
    const generation = ++active.current;
    if (!configured) return;
    const background = completedRead.current;
    setRefreshing(background);
    setActionError("");
    const loaders: OpportunityLoaders = {
      claims: () => fetchInvoices(config), contracts: () => fetchSharedSavings(config), research: () => fetchSharedResearch(config), finances: () => fetchFinances(config),
      groceries: () => groceryRequest<GroceryPlan>(config, "/groceries/planning"), purchases: () => loadGroceries(config), mortgage: () => fetchMortgage(config, AbortSignal.timeout(30_000))
    };
    const nextInputs = emptyOpportunityInputs();
    const readSources = collectOpportunitySources(loaders, source => {
      if (active.current !== generation) return;
      Object.assign(nextInputs, { [source.id]: source });
      if (!background) setInputs(previous => ({ ...previous, [source.id]: source }) as OpportunityInputs);
    });
    const actionsBeforeRead = currentActions.current;
    const readActions = actionRequest(config).then(snapshot => {
      if (active.current === generation && currentActions.current === actionsBeforeRead) { setActions(snapshot); setTrackingAvailable(true); }
    }).catch(error => {
      if (active.current !== generation || currentActions.current !== actionsBeforeRead) return;
      setTrackingAvailable(false);
      setActionError(error instanceof Error ? error.message : "Action tracking is unavailable.");
    }).finally(() => { if (active.current === generation) setActionsLoading(false); });
    void Promise.all([readSources, readActions]).then(() => {
      if (active.current !== generation) return;
      if (background) setInputs(previous => {
        // A failed ledger refresh keeps its last read available to the chart with an explicit error status.
        const finances = nextInputs.finances.status === "error" && previous.finances.data
          ? { ...nextInputs.finances, data: previous.finances.data, sourceDate: previous.finances.sourceDate }
          : nextInputs.finances;
        return { ...nextInputs, finances };
      });
      completedRead.current = true;
      setClock(new Date().toISOString());
      setRefreshing(false);
    });
    return () => { if (active.current === generation) active.current++; };
  }, [config.Endpoint, config.ApiKey, configured, refreshId]);
  useEffect(() => {
    let cancelled = false;
    void buildOpportunityFeed(inputs, clock, reviews).then(result => { if (!cancelled) setFeed(result); }).catch(() => {
      if (!cancelled) {
        // A malformed projection must not create an all-clear or retain unqualified totals.
        setFeed({ opportunities: [], recoverable: { amount: null, currency: "CAD", known: 0, unknown: 0 } });
        setActionError("Some evidence could not be read. Refresh the sources before making a decision.");
      }
    });
    return () => { cancelled = true; };
  }, [inputs, clock, reviews]);
  useEffect(() => {
    const interval = setInterval(() => setClock(new Date().toISOString()), 60_000);
    return () => clearInterval(interval);
  }, []);
  const setAction = useCallback(async (opportunity: Opportunity, action: OpportunityAction, options: { snoozedUntil?: string; reason?: string } = {}) => {
    if (actionLock.current) return false;
    const snapshot = currentActions.current;
    if (!snapshot || !configured || !trackingAvailable) { setActionError("Reconnect your PC to save this action."); return false; }
    actionLock.current = true; setActionBusy(true); setActionError("");
    const generation = active.current;
    try {
      const result = await saveOpportunityAction(config, snapshot.revision, opportunity, action, options);
      if (generation === active.current) { currentActions.current = result; setActions(result); return true; }
      return false;
    } catch (error) {
      if (generation === active.current) setActionError(error instanceof Error ? error.message : "Action not confirmed. Refresh before retrying.");
      return false;
    } finally {
      // A refresh/config change discards the response, but must still release the single in-flight action.
      actionLock.current = false; setActionBusy(false);
    }
  }, [config.Endpoint, config.ApiKey, configured, trackingAvailable]);
  const sources: SourceHealth[] = sourceIds.map(id => { const { data: _data, ...source } = inputs[id]; return source; });
  const visible = useMemo(() => actionsLoading ? { opportunities: [], allOpportunities: [] } : applyOpportunityDecisions(feed.opportunities, actions?.decisions ?? {}, clock), [feed.opportunities, actions, actionsLoading, clock]);
  return { ...visible, ...contributionRead, finances: inputs.finances.data, refreshing: refreshing || contributionRead.contributionsRefreshing, sources, loading: actionsLoading || sources.some(s => s.status === "loading"), refresh, configured, connected: sources.some(s => s.status === "ready"), recoverable: feed.recoverable,
    observedAt: null, actions, setAction, actionBusy, actionError, actionsAvailable: trackingAvailable };
}
