import { validTransactionGaps } from "./finance-import-coverage";
import { ACCOUNT_HISTORY_CAPABILITY, validateFinanceAccountHistory, type FinanceAccountHistory } from "../../worker/src/finance-account-history-model";
import { validateFinanceAccountCapturesState, type FinanceAccountCapturesState } from "../../worker/src/finance-account-captures-model";
import { SOURCE_EXPENSES_CAPABILITY, validateSourceExpenses, validateSourceExpensesState, type SourceExpensesState, type SourceExpensesImportResult } from "../../worker/src/finance-source-expenses-model";
import { rememberMailSources, mailSourcePolicyWarning } from "./mail-source-policy";
import { AgentReview, CleanupSuggestion, ReconciliationCase, ReimbursementItem, ReimbursementWorkflowStatus, ResearchWatch, UnmatchedReimbursement, WorkerConfig, WorkerTask, WorkerTaskType } from "./types";
import { workerRequestHeaders } from "./worker-transport";
import { SOURCE_INVENTORY_CAPABILITY, validateFinanceSourceInventory, validateFinanceSourceInventoryState, type FinanceSourceInventoryState, type SourceInventoryImportResult } from "../../worker/src/finance-source-inventory-model";
import type { PublicBaseline, SavingsJob } from "./savings";
import type { SavingsContract } from "./savings";
import type { SharedLibrary, SharedDocument } from "../../worker/src/savings-sharing-model";
export type SharedResearch = { jobs: SavingsJob[]; schedule: { enabled?: boolean; at?: string; timeZone?: string } | null; daily: { attemptedAt?: string; completedAt?: string; outcome?: string; results?: { outcome: string }[] } | null };
export function fetchSharedResearch(config: WorkerConfig): Promise<SharedResearch> { return request(config, "/savings/research"); }
export async function fetchNotifications(config: WorkerConfig): Promise<import("../../worker/src/notification-library").NotificationSnapshot> {
  const health = await testWorker(config);
  if (!workerVersionAtLeast(health.version, "2.24.0")) throw new Error("Notifications require PC service 2.24.0 or later. Saved data and categories remain available.");
  return request(config, "/notifications?actionAlerts=1&projectPrices=1");
}
export const updateNotifications = (config: WorkerConfig, body: object) => request<import("../../worker/src/notification-library").NotificationSnapshot>(config, "/notifications?actionAlerts=1&projectPrices=1", { method: "POST", body: JSON.stringify(body) });
export function fetchSharedSavings(config: WorkerConfig): Promise<SharedLibrary> { return request(config, "/savings/contracts"); }
export function fetchSharedSavingsDocument(config: WorkerConfig, id: string): Promise<SharedDocument> { return request(config, `/savings/documents/${encodeURIComponent(id)}`); }
async function requireInsuranceSupport(config: WorkerConfig, contracts: SavingsContract[]) {
  if (!contracts.some(c => c.insuranceReference)) return;
  const health = await request<{ capabilities?: string[] }>(config, "/health");
  if (!health.capabilities?.includes("insurance-reference-v1")) throw new Error("Update the PC service to keep insurance records. No contract has been changed.");
}
export async function importSharedSavings(config: WorkerConfig, contracts: SavingsContract[], documents: SharedDocument[]): Promise<SharedLibrary> {
  await requireInsuranceSupport(config, contracts);
  return request(config, "/savings/contracts/import", { method: "POST", body: JSON.stringify({ contracts, documents }) });
}
export async function updateSharedSavings(config: WorkerConfig, contract: SavingsContract, expectedRevision: string, documents: SharedDocument[]): Promise<SharedLibrary> {
  await requireInsuranceSupport(config, [contract]);
  return request(config, `/savings/contracts/${encodeURIComponent(contract.id)}`, { method: "POST", body: JSON.stringify({ contract, expectedRevision, documents }) });
}

export async function startSavingsResearch(config: WorkerConfig, body: { contractId: string; baselineKey: string; baseline: PublicBaseline }): Promise<SavingsJob> {
  const health = await testWorker(config);
  if (!workerVersionAtLeast(health.version, "2.19.0")) throw new Error("Savings research needs PC worker 2.19.0 or later. Update and restart the existing PC worker; saved contracts remain available.");
  return request(config, "/savings/research", { method: "POST", body: JSON.stringify(body) });
}
export async function fetchSavingsResearch(config: WorkerConfig, id: string): Promise<SavingsJob> {
  return request(config, `/savings/research/${encodeURIComponent(id)}`);
}

export const manualReconciliationWorkerVersion = "2.8.0";
export const bulkDocumentWorkerVersion = "2.11.0";
export type ClaimPreparation = {
  expenseId: string; insurer: "blue-cross" | "desjardins"; portalUrl: string; blocked: boolean; submitAllowed: false;
  preparationUrl?: string;
  readiness?: import("../../worker/src/claim-readiness").ClaimReadiness;
  originalAmountEvidence?: { source: string; confidence: string };
  coordination?: { required: boolean; ready: boolean; primaryInsurer: string | null; message: string | null; importedStatementAvailable?: boolean; ownerConfirmationRevision?: number;
    ownerConfirmation?: { insurer: "desjardins" | "blue-cross"; amount: number; reason: string; at: string; revision: number; provenance: "owner-confirmed" } | null };
  fields: { patient: string | null; provider: string | null; practitioner: string | null; serviceDate: string | null; originalAmount: number | null; service: string | null; invoiceNumber: string | null; otherInsurance?: string | null; otherInsurancePaid?: number | null };
  otherInsurer?: string; currency?: string | null; reviewableWarnings?: string[];
  missing: string[]; conflicts: string[];
  attachments: { documentId: string; attachmentId: string; name: string }[];
  sourceEmails: { account: string; messageId: string }[];
  duplicate: { status: string; scope: string; checkedAt: string; records: { id: string; reference: string | null; service: string | null; status: string }[] };
};
export type ClaimStep = { status: string; revision: string; submitAllowed: false; portalStage?: "expense-summary" | "claim-kind" | "member-home";
  authReason?: string;
  confirmedPractitioner?: { scope: string; value: string | null; revision: number };
  confirmedIllness?: { scope: string; value: string | null; revision: number; source: "invoice" | "default" | null; defaultScope: string; defaultValue: string | null; defaultRevision: number }; answerWarning?: string;
  serviceChoices?: { available: boolean; scopeComplete: boolean; warning: string | null };
  fields: { key: string; label: string; type: string; kind: string | null; suggested: string | null; suggestionSource?: string; suggestionReason?: string; optional?: boolean; options: { value: string; label: string }[] }[] };
export type ClaimVerification = { revision: string; readyForManualNext: boolean; scope: string;
  preparedForReview?: boolean;
  expenseSummary?: { matches: boolean; patient: string; benefit: string; practitioner: string; service: string | null; date: string | null; amount: string | null; illness?: string;
    duration?: string | null; otherInsurancePaid?: string | null; remaining?: string | null; accident?: string | null; governmentReimbursement?: string | null; privateInsuranceClaim?: string | null; otherInsurance?: string | null; reimbursementMethod?: string | null } | null;
  receiptRequirement?: "not-requested-before-confirmation" | "requested"; finalConfirmationManual?: boolean;
  receiptCopiesEquivalent?: boolean;
  desjardinsReview?: ClaimVerification["expenseSummary"];
  receiptUploadAvailable?: boolean;
  fields: { key: string; label: string; value: string; optionLabel?: string; actual: string | null; status: "match" | "mismatch" | "unreadable" | "not-filled" }[];
  attachment: { name: string; status: "verified" | "unverified" | "failed"; selected?: boolean; blocked?: boolean } | null };
export type PreparedClaim = { preparation: ClaimPreparation; sessionId?: string; step: ClaimStep; verification?: ClaimVerification; warning?: string; submitAllowed: false };
export async function claimAction<T>(config: WorkerConfig, action: "window" | "coordination-answer" | "practitioner-answer" | "retry-receipt" | "invoice-answer" | "validate" | "prepare" | "resume" | "correct" | "preview" | "open" | "inspect" | "fill" | "close" | "forget-service-choices" | "suggest-service" | "verify" | "confirm-adjudication", body: object): Promise<T> {
  if (action !== "close") {
    const health = await testWorker(config);
    if (action === "practitioner-answer" && !workerVersionAtLeast(health.version, "2.26.8")) throw new Error("Invoice-specific practitioner answers need the updated PC worker.");
    if (action === "retry-receipt" && !workerVersionAtLeast(health.version, "2.26.6")) throw new Error("Receipt recovery needs the updated PC worker. Do not retry through another action.");
    if (action === "invoice-answer" && !workerVersionAtLeast(health.version, "2.26.2")) throw new Error("Saving invoice-specific answers requires PC worker 2.26.2 or later.");
    if (!workerVersionAtLeast(health.version, "2.26.0")) {
      throw new Error(`Your PC worker is ${health.version || "an older version"}. Autonomous claim preparation requires worker 2.26.0 or later. Update and restart the existing FamilyHub worker, then reopen this panel.`);
    }
  }
  // Saved-session login, dependent portal postbacks and receipt verification can
  // legitimately outlast the old three-minute client deadline. Never replay a
  // preparation request when its response is lost: the PC may still be working.
  const preparesPortal = ["prepare", "resume", "correct", "open", "fill", "retry-receipt"].includes(action);
  try {
    return await request<T>(config, `/claim-preparation/${action}`, { method: "POST", body: JSON.stringify(body) }, preparesPortal ? 15 * 60_000 : 180_000);
  } catch (error) {
    if (preparesPortal && error instanceof Error && error.message.startsWith("Cannot reach your FamilyHub PC.")) {
      throw new Error("The preparation response was not received. Your PC may still be preparing the claim or attaching its receipt. Check the existing insurer window before continuing; do not restart preparation or upload the receipt again. No final submission was requested.");
    }
    throw error;
  }
}

export function workerVersionAtLeast(version: string, minimum: string): boolean {
  const parse = (value: string) => value.split(".").map(part => Number.parseInt(part, 10) || 0);
  const current = parse(version);
  const required = parse(minimum);
  for (let index = 0; index < Math.max(current.length, required.length); index++) {
    const left = current[index] ?? 0;
    const right = required[index] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

async function requireManualReconciliationWorker(config: WorkerConfig): Promise<void> {
  const health = await testWorker(config);
  if (!workerVersionAtLeast(health.version, manualReconciliationWorkerVersion)) {
    throw new Error(`Your PC worker is ${health.version || "an older version"}. Manual Match / Ignore requires worker ${manualReconciliationWorkerVersion} or later. Update and restart the FamilyHub worker on the PC, then refresh.`);
  }
}

function endpoint(config: WorkerConfig, path: string): string {
  const base = config.Endpoint.trim().replace(/\/$/, "");
  if (!base) throw new Error("Configure the FamilyHub worker endpoint first.");
  return base + path;
}

function headers(config: WorkerConfig): HeadersInit {
  if (!config.ApiKey.trim()) throw new Error("Enter the worker pairing key.");
  return workerRequestHeaders(config);
}

async function request<T>(config: WorkerConfig, path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  const url = endpoint(config, path);
  const requestHeaders = { ...headers(config), ...(init.headers ?? {}) };
  let response: Response;
  try { response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    ...init,
    headers: requestHeaders
  }); } catch {
    throw new Error("Cannot reach your FamilyHub PC. Check that the PC service and HTTPS connection are running, then verify the endpoint in More → Settings and tools → Local AI. Temporary tunnel addresses change after a restart. Saved results remain available. Refresh before retrying an unconfirmed change.");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw Object.assign(new Error(body.error || `Worker request failed (${response.status}).`), { status: response.status });
  }
  return await response.json() as T;
}

export async function fetchFinances(config: WorkerConfig) {
    const state = await request<import("../../worker/src/finance-model").FinanceState>(config, "/finances", {headers:{Accept:"application/vnd.familyhub.weekly+json"}});
    if (!validTransactionGaps(state.transactionGaps)) throw new Error("Transaction coverage could not be verified.");
    return state;
}
export async function fetchFinanceRegisterBindings(config: WorkerConfig): Promise<import("../../worker/src/finance-register-bindings").FinanceRegisterProof | null> {
  const health = await request<{ capabilities?: string[] }>(config, "/health");
  if (!health.capabilities?.includes("finance-register-bindings-v1")) return null;
  const result = await request<import("../../worker/src/finance-register-bindings").FinanceRegisterProof>(config, "/finances/register-bindings");
  if (!result || result.capability !== "finance-register-bindings-v1" || typeof result.ledgerRevision !== "string" || !Number.isSafeInteger(result.unavailableArchiveCount) || result.unavailableArchiveCount < 0 || !result.bindings) throw new Error("Match not confirmed.");
  for (const kind of ["accounts", "transactions"] as const) {
    const map = result.bindings[kind];
    if (!map || typeof map !== "object" || Array.isArray(map) || Object.keys(map).length > 30000 || Object.entries(map).some(([key, value]) => !/^fsi_[a-f0-9]{64}$/.test(key) || typeof value !== "string" || !/^[a-zA-Z0-9:_-]{1,160}$/.test(value))) throw new Error("Invalid match identifiers.");
  }
  return result;
}
async function hasFinanceSourceInventory(config: WorkerConfig): Promise<boolean> {
  const health = await request<{ capabilities?: string[] }>(config, "/health");
  return Array.isArray(health.capabilities) && health.capabilities.includes(SOURCE_INVENTORY_CAPABILITY);
}
async function readFinanceSourceInventory(config: WorkerConfig): Promise<FinanceSourceInventoryState> {
  const body = await request<{ capability?: unknown; state?: unknown }>(config, "/finance/source-inventory");
  if (!body || Object.keys(body).sort().join(",") !== "capability,state" || body.capability !== SOURCE_INVENTORY_CAPABILITY) throw new Error("Source inventory not confirmed by the PC.");
  return validateFinanceSourceInventoryState(body.state);
}
/** null means an older worker, not a known empty inventory. Never cache private evidence in the PWA. */
export async function fetchFinanceSourceInventory(config: WorkerConfig): Promise<FinanceSourceInventoryState | null> {
  return await hasFinanceSourceInventory(config) ? readFinanceSourceInventory(config) : null;
}
export async function importFinanceSourceInventory(config: WorkerConfig, value: unknown, expectedRevision: string, apply = false): Promise<SourceInventoryImportResult> {
  if (!await hasFinanceSourceInventory(config)) throw new Error("Update the PC service to save source inventory. Nothing was imported.");
  const snapshot = validateFinanceSourceInventory(value);
  if (!(expectedRevision === "empty" || /^[a-f0-9]{64}$/.test(expectedRevision))) throw new Error("Source inventory revision required.");
  const result = await request<SourceInventoryImportResult>(config, "/finance/source-inventory", { method: "POST", body: JSON.stringify({ capability: SOURCE_INVENTORY_CAPABILITY, snapshot, expectedRevision, apply }) });
  const uncertain = () => new Error(apply ? "Saving the inventory was not confirmed. Reload the PC data before retrying. Nothing is imported automatically." : "Inventory preview not confirmed. Nothing was imported.");
  if (!result || Object.keys(result).sort().join(",") !== "alreadyImported,applied,capability,expectedRevision,proposedRevision,snapshot,state"
    || result.capability !== SOURCE_INVENTORY_CAPABILITY || result.applied !== apply || result.expectedRevision !== expectedRevision
    || typeof result.proposedRevision !== "string" || !/^[a-f0-9]{64}$/.test(result.proposedRevision)
    || result.alreadyImported !== (result.proposedRevision === expectedRevision)) throw uncertain();
  try {
    if (JSON.stringify(validateFinanceSourceInventory(result.snapshot)) !== JSON.stringify(snapshot)) throw uncertain();
    if (apply) {
      const state = validateFinanceSourceInventoryState(result.state);
      if (state.revision !== result.proposedRevision || JSON.stringify(state.snapshot) !== JSON.stringify(snapshot)) throw uncertain();
      // Independent GET verifies durable readback. Lost/invalid responses never replay POST.
      const readback = await readFinanceSourceInventory(config);
      if (readback.revision !== state.revision || JSON.stringify(readback.snapshot) !== JSON.stringify(snapshot)) throw uncertain();
      return { ...result, snapshot, state: readback };
    }
    if (result.state !== null) throw uncertain();
  } catch { throw uncertain(); }
  return { ...result, snapshot, state: null };
}
async function hasSourceExpenses(config: WorkerConfig): Promise<boolean> {
  const health = await request<{ capabilities?: string[] }>(config, "/health");
  return Array.isArray(health.capabilities) && health.capabilities.includes(SOURCE_EXPENSES_CAPABILITY);
}
async function readSourceExpenses(config: WorkerConfig): Promise<SourceExpensesState> {
  const body = await request<{ capability?: unknown; state?: unknown }>(config, "/finance/source-expenses");
  if (!body || Object.keys(body).sort().join(",") !== "capability,state" || body.capability !== SOURCE_EXPENSES_CAPABILITY) throw new Error("Source spending not confirmed by the PC.");
  return validateSourceExpensesState(body.state);
}
/** null means an older worker, not a known empty inventory. Never cache private evidence in the PWA. */
export async function fetchSourceExpenses(config: WorkerConfig): Promise<SourceExpensesState | null> {
  return await hasSourceExpenses(config) ? readSourceExpenses(config) : null;
}
export async function importSourceExpenses(config: WorkerConfig, value: unknown, expectedRevision: string, apply = false): Promise<SourceExpensesImportResult> {
  if (!await hasSourceExpenses(config)) throw new Error("Update the PC service to save source spending. Nothing was imported.");
  const snapshot = validateSourceExpenses(value);
  if (!(expectedRevision === "empty" || /^[a-f0-9]{64}$/.test(expectedRevision))) throw new Error("Source spending revision required.");
  const result = await request<SourceExpensesImportResult>(config, "/finance/source-expenses", { method: "POST", body: JSON.stringify({ capability: SOURCE_EXPENSES_CAPABILITY, snapshot, expectedRevision, apply }) });
  const uncertain = () => new Error(apply ? "Saving source spending was not confirmed. Reload the PC data before retrying. Nothing is imported automatically." : "Source spending preview not confirmed. Nothing was imported.");
  if (!result || Object.keys(result).sort().join(",") !== "alreadyImported,applied,capability,expectedRevision,proposedRevision,snapshot,state"
    || result.capability !== SOURCE_EXPENSES_CAPABILITY || result.applied !== apply || result.expectedRevision !== expectedRevision
    || typeof result.proposedRevision !== "string" || !/^[a-f0-9]{64}$/.test(result.proposedRevision)
    || result.alreadyImported !== (result.proposedRevision === expectedRevision)) throw uncertain();
  try {
    if (JSON.stringify(validateSourceExpenses(result.snapshot)) !== JSON.stringify(snapshot)) throw uncertain();
    if (apply) {
      const state = validateSourceExpensesState(result.state);
      if (state.revision !== result.proposedRevision || !state.snapshots.some(saved => JSON.stringify(saved) === JSON.stringify(snapshot))) throw uncertain();
      // Independent GET verifies durable readback. Lost/invalid responses never replay POST.
      const readback = await readSourceExpenses(config);
      if (readback.revision !== state.revision || JSON.stringify(readback.snapshots) !== JSON.stringify(state.snapshots)) throw uncertain();
      return { ...result, snapshot, state: readback };
    }
    if (result.state !== null) throw uncertain();
  } catch { throw uncertain(); }
  return { ...result, snapshot, state: null };
}
export async function saveFinanceChange(config: WorkerConfig, body: object) {
  try { return await request<import("../../worker/src/finance-model").FinanceChangeResult>(config, "/finances/changes", { method: "POST", body: JSON.stringify(body) }); }
  catch (error) {
    const status = (error as Error & { status?: number }).status;
    if (status === 404) throw new Error("Quick edits require PC service 2.25.0 or later. No decision has been changed.");
    if (status === undefined) throw new Error("Save not confirmed: connection to the PC was interrupted. Your draft is preserved. Retrying the same action will not apply it twice.");
    throw error;
  }
}
export const saveFinanceDecision = (config: WorkerConfig, id: string, expectedRevision: string, decision: import("../../worker/src/finance-model").FinanceDecision) => request<import("../../worker/src/finance-model").FinanceState>(config,"/finances/decision",{ method:"POST",body:JSON.stringify({id,expectedRevision,decision}) });
export async function importFinances(config: WorkerConfig, bundle: unknown, expectedRevision: string, apply = false) {
  const input = bundle as { balanceObservations?: unknown; importMode?: unknown };
  if (input?.balanceObservations !== undefined || input?.importMode !== undefined) {
    const health = await request<{ capabilities?: string[] }>(config, "/health");
    if (!health.capabilities?.includes("finance-balance-observations-v1")) throw new Error("Update the PC service to save received balances and their dates. Nothing was imported.");
  }
  const result = await request<{ state?: import("../../worker/src/finance-model").FinanceState; added:number; possibleDuplicates:number; balanceObservations?:number; capability?:string; accounts?:number; from?:string; to?:string; revision?:string; alreadyImported?:boolean }>(config,"/finances/import",{ method:"POST",body:JSON.stringify({bundle,expectedRevision,apply}) },60_000);
  if (Array.isArray(input?.balanceObservations)) {
    if (apply || result.alreadyImported) {
      const saved = result.state?.data?.balanceObservations;
      if (!saved || input.balanceObservations.some(row => !saved.some(o => o.accountId === row.accountId && o.currency === row.currency && o.balanceCents === row.balanceCents && Date.parse(o.capturedAt) === Date.parse(row.capturedAt) && o.sourceAsOf === row.sourceAsOf && o.source.sha256 === row.source?.sha256))) throw new Error("Balance import unconfirmed. Reload data from your PC before retrying. Nothing else is imported automatically.");
    } else if (result.capability !== "finance-balance-observations-v1" || result.balanceObservations !== input.balanceObservations.length) throw new Error("The PC service did not confirm the balance preview. Nothing was imported.");
  }
  return result;
}

export type BlueCrossSyncResult = { autoImported?: number; pendingNew?: number; pendingChanged?: number; status: "success" | "login-required"; applied?: boolean; found?: number; new?: number;
  changed?: number; unchanged?: number; ambiguous?: number; duplicates?: number; errors?: number; complete?: boolean;
  loginRequired?: boolean; warnings?: string[]; matched?: number; unmatched?: number };
export type BlueCrossSyncStatus = { retry?: { attempt: number; maximum: number; state: "reading" | "waiting" | "complete" | "incomplete" | "authentication-required" | "exhausted"; nextAttemptAt?: string }; autoImportNewPaymentsEnabled?: boolean; loginConfigured?: boolean; authReason?: "not-configured" | "credentials-unavailable" | "credentials-rejected" | "human-required" | "layout-changed" | "cooldown" | "profile-busy" | "login-incomplete" | "profile-selection-required"; lastAttempt?: string; lastSuccess?: string; lastAppliedAt?: string; latestResult?: BlueCrossSyncResult; found?: number;
  state: "idle" | "syncing" | "login-required" | "error" | "up-to-date"; error?: string };
export function fetchBlueCrossStatus(config: WorkerConfig): Promise<BlueCrossSyncStatus> {
  return request(config, "/bluecross/status");
}
export function syncBlueCross(config: WorkerConfig, apply: boolean): Promise<BlueCrossSyncResult> {
  return request(config, "/bluecross/sync", { method: "POST", body: JSON.stringify({ apply }) }, 6 * 60_000);
}

export type DesjardinsSyncResult = BlueCrossSyncResult;
export type PortalReconnect = { state: "idle" | "running" | "success" | "login-required" | "error"; startedAt?: string; result?: BlueCrossSyncResult; error?: string };
export async function reconnectPortal(config: WorkerConfig, insurer: "bluecross" | "desjardins"): Promise<PortalReconnect> {
  const health = await testWorker(config);
  if (!workerVersionAtLeast(health.version, "2.14.0")) throw new Error("Update the PC worker to 2.14.0 to reconnect from FamilyHub.");
  return request(config, `/${insurer}/reconnect`, { method: "POST", body: JSON.stringify({ interactive: true }) });
}
export function fetchPortalReconnect(config: WorkerConfig, insurer: "bluecross" | "desjardins"): Promise<PortalReconnect> {
  return request(config, `/${insurer}/reconnect`);
}
export type DesjardinsSyncStatus = BlueCrossSyncStatus & { previewAt?: string; applicable?: boolean; lastRecoveryAt?: string; recoveredRows?: number };
export function fetchDesjardinsStatus(config: WorkerConfig): Promise<DesjardinsSyncStatus> {
  return request(config, "/desjardins/status");
}
export function syncDesjardins(config: WorkerConfig, apply: boolean): Promise<DesjardinsSyncResult> {
  return request(config, "/desjardins/sync", { method: "POST", body: JSON.stringify({ apply }) }, 6 * 60_000);
}

export type HeldMessageReview = {
  key: string; dismissed: boolean; attachmentCount: number; attachmentTypes: string[];
  preview?: { subject: string; sender: string; receivedAt: string; excerpt?: string[] };
};
export type InvoiceSnapshot = {
  heldReview?: HeldMessageReview[];
  items: ReimbursementItem[]; busy: boolean; setupRequired: boolean; sourceMode?: "plugin" | "legacy"; sourcePolicyWarning?: string;
  reconciliations: ReconciliationCase[]; cleanupSuggestions: CleanupSuggestion[];
  importantMail: ReimbursementItem[];
  unmatchedReimbursements: UnmatchedReimbursement[];
  ignoredUnmatchedReimbursements: UnmatchedReimbursement[];
  agentReviews?: AgentReview[];
  ignoredExpenses?: ReconciliationCase[];
  coverage?: { since: string; complete: boolean; heldMessages?: number };
  failure?: { code: string };
  diagnostics?: { totalExpenses: number; fullyReimbursed: number; waitingPrimary: number; waitingSecondary: number; patientBalance: number; needsAttention: number; unmatchedInsurerRecords: number; duplicateCandidates: number; missingServiceDates: number; unknownMembers: number; patientAsProvider: number; amountsReconstructed: number; insurerPaymentsOverBilled: number; contradictoryEvidence: number; averageMatchConfidence: number };
  learning: { decisions: number; undoable: Array<{ id: string; itemId: string; type: string; at: string }> };
  accounts: { email: string; label: string; sourceMode?: "plugin" | "legacy"; collections?: ("invoices" | "groceries")[] }[];
  progress: Record<string, { error?: string; window?: unknown; lastSuccess?: string }>;
  lastAttempt?: string; lastSuccess?: string; error?: string;
};
export async function fetchInvoices(config: WorkerConfig): Promise<InvoiceSnapshot> {
  const raw = await request<Partial<InvoiceSnapshot>>(config, "/invoices");
  const accounts = Array.isArray(raw.accounts) ? raw.accounts.map(account => ({ ...account,
    sourceMode: account.sourceMode ?? (raw.sourceMode === "plugin" || raw.sourceMode === "legacy" ? raw.sourceMode : undefined) })) : [];
  try { rememberMailSources(accounts); } catch { /* The routing guard latches closed; paired data stays readable. */ }
  const learning = raw.learning && typeof raw.learning === "object"
    ? {
        decisions: Number(raw.learning.decisions || 0),
        undoable: Array.isArray(raw.learning.undoable) ? raw.learning.undoable : []
      }
    : { decisions: 0, undoable: [] };

  return {
    items: Array.isArray(raw.items) ? raw.items : [],
    busy: Boolean(raw.busy),
    setupRequired: Boolean(raw.setupRequired),
    sourcePolicyWarning: mailSourcePolicyWarning(),
    sourceMode: raw.sourceMode === "plugin" || raw.sourceMode === "legacy" ? raw.sourceMode : undefined,
    reconciliations: Array.isArray(raw.reconciliations) ? raw.reconciliations : [],
    cleanupSuggestions: Array.isArray(raw.cleanupSuggestions) ? raw.cleanupSuggestions : [],
    importantMail: Array.isArray(raw.importantMail) ? raw.importantMail : [],
    unmatchedReimbursements: Array.isArray(raw.unmatchedReimbursements) ? raw.unmatchedReimbursements : [],
    ignoredUnmatchedReimbursements: Array.isArray(raw.ignoredUnmatchedReimbursements) ? raw.ignoredUnmatchedReimbursements : [],
    agentReviews: Array.isArray(raw.agentReviews) ? raw.agentReviews : [],
    ignoredExpenses: Array.isArray(raw.ignoredExpenses) ? raw.ignoredExpenses : [],
    heldReview: Array.isArray(raw.heldReview) ? raw.heldReview : undefined,
    coverage: raw.coverage,
    failure: typeof raw.failure?.code === "string" ? { code: raw.failure.code } : undefined,
    diagnostics: raw.diagnostics,
    learning,
    accounts,
    progress: raw.progress && typeof raw.progress === "object" ? raw.progress : {},
    lastAttempt: raw.lastAttempt,
    lastSuccess: raw.lastSuccess,
    error: raw.error
  };
}
export function reviewHeldMessage(config: WorkerConfig, key: string, dismissed: boolean): Promise<{ saved: boolean }> {
  return request(config, "/invoices/held/review", { method: "POST", body: JSON.stringify({ key, dismissed }) });
}
export function collectInvoices(config: WorkerConfig): Promise<{ status: string }> {
  return request(config, "/invoices/collect", { method: "POST" });
}
export function correctInvoice(config: WorkerConfig, id: string, kind: string): Promise<ReimbursementItem> {
  return request(config, `/invoices/${encodeURIComponent(id)}/correction`, { method: "POST", body: JSON.stringify({ kind }) });
}
export function saveInvoiceStatus(config: WorkerConfig, id: string, status: number): Promise<ReimbursementItem> {
  return request(config, `/invoices/${encodeURIComponent(id)}/status`, { method: "POST", body: JSON.stringify({ status }) });
}
export function setExpenseIgnored(config: WorkerConfig, documentIds: string[], ignored: boolean): Promise<{ saved: boolean }> {
  return request(config, "/invoices/expenses/ignore", { method: "POST", body: JSON.stringify({ documentIds, ignored }) });
}
export async function setDocumentsIgnored(config: WorkerConfig, documentIds: string[], ignored: boolean): Promise<{ saved: boolean }> {
  const health = await testWorker(config);
  if (!workerVersionAtLeast(health.version, bulkDocumentWorkerVersion)) {
    throw new Error(`Your PC worker is ${health.version || "an older version"}. Bulk document status changes require worker ${bulkDocumentWorkerVersion} or later. Update and restart the FamilyHub worker on the PC, then refresh.`);
  }
  return request(config, "/invoices/documents/ignore", { method: "POST", body: JSON.stringify({ documentIds, ignored }) });
}
export function setMatchDecision(config: WorkerConfig, reimbursementId: string, expenseId: string, decision: "confirmed" | "rejected"): Promise<{ saved: boolean }> {
  return request(config, "/invoices/matches/decision", { method: "POST", body: JSON.stringify({ reimbursementId, expenseId, decision }) });
}
export async function setManualMatch(config: WorkerConfig, reimbursementId: string, expenseId: string, confirmedServiceDate?: string): Promise<{ saved: boolean }> {
  await requireManualReconciliationWorker(config);
  if (confirmedServiceDate && !workerVersionAtLeast((await testWorker(config)).version, "2.13.0"))
    throw new Error("Confirming a missing service date requires PC worker 2.13.0 or later. Update the worker and refresh.");
  return request(config, "/invoices/matches/manual", { method: "POST", body: JSON.stringify({ reimbursementId, expenseId, ...(confirmedServiceDate ? { confirmedServiceDate } : {}) }) });
}
export async function setUnmatchedIgnored(config: WorkerConfig, reimbursementId: string, ignored: boolean): Promise<{ saved: boolean }> {
  await requireManualReconciliationWorker(config);
  return request(config, "/invoices/unmatched/ignore", { method: "POST", body: JSON.stringify({ reimbursementId, ignored }) });
}
export function setReimbursementWorkflowStatus(config: WorkerConfig, expenseId: string, status: ReimbursementWorkflowStatus | "automatic"): Promise<{ saved: boolean }> {
  return request(config, "/invoices/workflow/status", { method: "POST", body: JSON.stringify({ expenseId, status }) });
}
export function undoInvoiceDecision(config: WorkerConfig, decisionId: string): Promise<ReimbursementItem> {
  return request(config, "/invoices/decisions/undo", { method: "POST", body: JSON.stringify({ decisionId }) });
}
type AttachmentSource = Pick<ReimbursementItem, "Id" | "Attachments">;
/** Read-only originals: fast cached/legacy GET, or a cancellable, source-bound job.
 * An uncertain prepare POST is recovered only through GET of its existing request ID.
 */
export async function workerAttachmentBlob(config: WorkerConfig, item: AttachmentSource, index: number, signal?: AbortSignal): Promise<{ blob: Blob; fileName: string }> {
  const original = item.Attachments[index];
  if (!original) throw new Error("Attachment not found.");
  const attachment = { ...original };
  const base = `/invoices/${encodeURIComponent(item.Id)}/attachments/${encodeURIComponent(attachment.Id)}`;
  const active = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(13 * 60_000)]);
  const call = (path: string, init: RequestInit = {}, timeout = 30_000) => {
    active.throwIfAborted();
    return fetch(endpoint(config, path), { ...init, headers: { ...headers(config), ...(init.headers ?? {}) },
      signal: AbortSignal.any([active, AbortSignal.timeout(timeout)]), cache: "no-store", redirect: "error" });
  };
  let requestId: string | undefined, cancelSent = false;
  const cancel = () => {
    if (!requestId || cancelSent) return;
    cancelSent = true;
    // Separate deadline: cancelling the caller must not abort its cancellation notice.
    void fetch(endpoint(config, `${base}/preparations/${requestId}/cancel`), { method: "POST", headers: headers(config),
      signal: AbortSignal.timeout(30_000), cache: "no-store", redirect: "error" }).catch(() => {});
  };
  active.addEventListener("abort", cancel, { once: true });
  const pause = () => new Promise<void>((resolve, reject) => {
    active.throwIfAborted();
    const stop = () => { clearTimeout(timer); reject(active.reason); };
    const timer = setTimeout(() => { active.removeEventListener("abort", stop); resolve(); }, 1500);
    active.addEventListener("abort", stop, { once: true });
  });
  type Status = { requestId: string; status: "pending" | "ready" | "failed" | "cancelled"; error?: string };
  const status = async (response: Response): Promise<Status> => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Original preparation could not be confirmed. Read its status before retrying.");
    if (body.requestId !== requestId || !["pending", "ready", "failed", "cancelled"].includes(body.status)) throw new Error("Invalid original preparation response.");
    return body;
  };
  try {
    let response = await call(base, {}, 60_000);
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      if (response.status !== 409 || body.preparationRequired !== true) throw new Error(body.error || "Attachment retrieval failed.");
      const healthResponse = await call("/health");
      const health = await healthResponse.json().catch(() => ({}));
      if (!healthResponse.ok || !health.capabilities?.includes("attachment-preparation-v1")) throw new Error("Update the paired worker to prepare this original file.");
      active.throwIfAborted();
      requestId = crypto.randomUUID();
      let prepared: Response;
      try {
        prepared = await call(`${base}/prepare`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId }) });
      } catch {
        active.throwIfAborted();
        // Never repeat POST or invent a new job after a lost response.
        prepared = await call(`${base}/preparations/${requestId}`);
      }
      let current = await status(prepared);
      while (current.status === "pending") {
        await pause();
        current = await status(await call(`${base}/preparations/${requestId}`));
      }
      active.throwIfAborted();
      if (current.status !== "ready") throw new Error(current.error || (current.status === "cancelled" ? "Original retrieval was cancelled." : "Original retrieval failed."));
      response = await call(`${base}?preparationRequestId=${encodeURIComponent(requestId)}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Prepared original is no longer available. Its source may have changed.");
      }
    }
    const bytes = await response.arrayBuffer();
    active.throwIfAborted();
    return { blob: new Blob([bytes], { type: /\.pdf$/i.test(attachment.FileName) ? "application/pdf" : attachment.MimeType || "application/octet-stream" }), fileName: attachment.FileName };
  } catch (error) {
    if (active.aborted) throw new Error(signal?.aborted ? "Original retrieval cancelled. No file was opened, downloaded or archived." : "Original retrieval timed out. No file was opened, downloaded or archived.");
    throw error;
  } finally { active.removeEventListener("abort", cancel); }
}
function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Open a private worker attachment from a direct user gesture.
 * The blank viewer is created before the authenticated fetch so mobile popup blockers
 * do not treat the final PDF navigation as an unsolicited async popup.
 * If the browser blocks the viewer, fall back to a normal download.
 */
export async function viewWorkerAttachment(config: WorkerConfig, item: AttachmentSource, index: number, signal?: AbortSignal): Promise<void> {
  const attachment = item.Attachments[index];
  if (!attachment) throw new Error("Attachment not found.");
  signal?.throwIfAborted();
  const cancelled = new AbortController();
  const active = AbortSignal.any([cancelled.signal, ...(signal ? [signal] : [])]);
  const viewer = window.open("", "_blank");
  if (viewer) {
    viewer.opener = null;
    try {
      viewer.document.title = "Loading invoice…";
      viewer.document.body.textContent = "Loading invoice…";
    } catch { /* Navigation below is still sufficient. */ }
  }
  const closed = setInterval(() => { if (viewer?.closed) cancelled.abort(); }, 250);
  try {
    const { blob, fileName } = await workerAttachmentBlob(config, item, index, active);
    active.throwIfAborted();
    if (viewer?.closed) throw new Error("Original viewer was closed; no file was opened or downloaded.");
    if (!viewer) {
      downloadBlob(blob, fileName);
      return;
    }
    const url = URL.createObjectURL(blob);
    viewer.location.replace(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
  } catch (error) {
    if (viewer) viewer.close();
    throw error;
  } finally { clearInterval(closed); }
}

export async function downloadWorkerAttachment(config: WorkerConfig, item: AttachmentSource, index: number, signal?: AbortSignal): Promise<void> {
  const { blob, fileName } = await workerAttachmentBlob(config, item, index, signal);
  signal?.throwIfAborted();
  downloadBlob(blob, fileName);
}

export async function testWorker(config: WorkerConfig): Promise<{ status: string; codex: string; version: string }> {
  return request(config, "/health");
}

export async function submitWorkerTask(config: WorkerConfig, type: WorkerTaskType, prompt: string): Promise<WorkerTask> {
  return request<WorkerTask>(config, "/tasks", {
    method: "POST",
    body: JSON.stringify({ type, prompt })
  });
}

export async function getWorkerTask(config: WorkerConfig, id: string): Promise<WorkerTask> {
  return request<WorkerTask>(config, `/tasks/${encodeURIComponent(id)}`);
}

export async function runWorkerTask(config: WorkerConfig, type: WorkerTaskType, prompt: string, timeoutMs = 120_000): Promise<WorkerTask> {
  let task = await submitWorkerTask(config, type, prompt);
  const started = Date.now();
  while (task.status === "queued" || task.status === "running") {
    if (Date.now() - started > timeoutMs) throw new Error("The worker is still processing this request. You can try again in a moment.");
    await new Promise(resolve => window.setTimeout(resolve, 1200));
    task = await getWorkerTask(config, task.id);
  }
  if (task.status === "failed") throw new Error(task.error || "The worker task failed.");
  return task;
}

export async function syncResearchWatch(config: WorkerConfig, watch: ResearchWatch): Promise<void> {
  await request(config, "/watches", {
    method: "POST",
    body: JSON.stringify(watch)
  });
}

export async function runResearchWatch(config: WorkerConfig, watch: ResearchWatch): Promise<{ result: string; completedAt: string }> {
  return request(config, `/watches/${encodeURIComponent(watch.Id)}/run`, { method: "POST" });
}

export async function fetchResearchWatch(config: WorkerConfig, id: string): Promise<ResearchWatch | null> {
  try { return await request<ResearchWatch>(config, `/watches/${encodeURIComponent(id)}`); }
  catch { return null; }
}

export type PlaidConnectionStatus = {
    configured: boolean;
    pending: { id: string; url: string | null; expiresAt: string; exchanging: boolean } | null;
    connections: { id: string; institution: string; lastCaptureId: string | null }[];
};

export async function fetchPlaidConnections(config: WorkerConfig): Promise<PlaidConnectionStatus | null> {
    const health = await request<{ capabilities?: string[] }>(config, "/health");
    if (!health.capabilities?.includes("finance-plaid-accounts-v1")) return null;
    return request(config, "/finance/plaid");
}

export function changePlaidConnection(config: WorkerConfig, action: "start" | "check" | "import", body: { id?: string; product?: string }) {
    return request<PlaidConnectionStatus>(config, "/finance/plaid/" + action, { method: "POST", body: JSON.stringify(body) }, 45_000);
}

export async function fetchPlaidCaptures(config: WorkerConfig, checkCapability = false) {
    if (checkCapability) {
        const health = await request<{ capabilities?: string[] }>(config, "/health");
        if (!health.capabilities?.includes("finance-plaid-accounts-v1")) return [];
    }
    const result = await request<{ state: unknown }>(config, "/finance/plaid/captures");
    const state = validateFinanceAccountCapturesState(result.state);
    if (state.captures.some(capture => capture.snapshot.source !== "plaid")) throw new Error("Plaid account versions unconfirmed.");
    return state.captures;
}

/** Read-only account versions. No inferred fallback or mutation on missing capability. */
export async function fetchFinanceAccountCaptures(config: WorkerConfig): Promise<FinanceAccountCapturesState | null> {
    const capability = "finance-account-captures-v1";
    const health = await request<{ capabilities?: string[] }>(config, "/health");
    if (!health.capabilities?.includes(capability)) return null;
    const result = await request<{ capability: string; state: unknown }>(config, "/finance/account-captures");
    if (!result || result.capability !== capability || Object.keys(result).sort().join(",") !== "capability,state") throw new Error("Account versions unconfirmed.");
    return validateFinanceAccountCapturesState(result.state);
}

export async function fetchFinanceAccountHistory(config: WorkerConfig): Promise<FinanceAccountHistory | null> {
    const health = await request<{ capabilities?: string[] }>(config, "/health");
    if (!health.capabilities?.includes(ACCOUNT_HISTORY_CAPABILITY)) return null;
    return validateFinanceAccountHistory(await request(config, "/finance/account-history"));
}
