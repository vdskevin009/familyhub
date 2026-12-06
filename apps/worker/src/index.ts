import { ProjectSyncRuns, ProjectRunConflict } from "./project-sync.js";
import { ProjectRanking, RankingConflict } from "./project-ranking.js";
import { VehicleStore, VehicleConflict, validateVehicle } from "./vehicle-project.js";
import { PropertyStore, PropertyConflict, validateProperty } from "./property-project.js";
import { CoverPhotoConflict, coverPhotoRequestBytes, PropertyCoverPhotos } from "./property-cover-photos.js";
import { FINANCE_REGISTER_CAPABILITY, readFinanceRegisterBindings } from "./finance-register-bindings.js";
import { FinanceSourceExpensesStore, SourceExpensesConflict } from "./finance-source-expenses-store.js";
import { SOURCE_EXPENSES_CAPABILITY, SOURCE_EXPENSES_LIMITS, SourceExpensesError } from "./finance-source-expenses-model.js";
import { importFinanceSourceExpenses } from "./finance-source-expenses-api.js";
import { BlueCrossImportJobs } from "./bluecross-import-jobs.js";
import { AttachmentPreparations, OriginalPreparationRequiredError } from "./attachment-preparation.js";
import { MailCollectionRuntime } from "./mail-collection-runtime.js";
import { automaticInsurerPaymentsEnabled, automaticInsurerCollectionRequested } from "./insurer-payment-intake.js";
import { hasPortalCredentials } from "./portal-login.js";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Codex } from "@openai/codex-sdk";
import { SavingsResearch, codexSavingsRunner } from "./savings-research.js";
import { SavingsLibrary, SavingsConflict } from "./savings-library.js";
import { MortgageDailyRunner } from "./mortgage-runner.js";
import { MortgageStore, MortgageConflict } from "./mortgage-store.js";
import { FinanceLibrary, FinanceConflict, PLAID_LABEL_CAPABILITY } from "./finance-library.js";
import { FinanceSourceInventoryStore, SourceInventoryConflict } from "./finance-source-inventory-store.js";
import { SOURCE_INVENTORY_CAPABILITY, SOURCE_INVENTORY_LIMITS, SourceInventoryError } from "./finance-source-inventory-model.js";
import { FinanceAccountCapturesStore, AccountCapturesConflict } from "./finance-account-captures-store.js";
import { ACCOUNT_CAPTURES_CAPABILITY, ACCOUNT_CAPTURES_LIMITS, AccountCapturesError } from "./finance-account-captures-model.js";
import { readFinanceAccountHistory } from "./finance-account-history.js";
import { ACCOUNT_HISTORY_CAPABILITY } from "./finance-account-history-model.js";
import { PlaidTransactionRefresh, PlaidRefreshError } from "./finance-plaid-transaction-refresh.js";
import { PlaidAccountConnections } from "./finance-plaid-connections.js";
import { PLAID_ACCOUNTS_CAPABILITY, plaidId, PlaidAccountError } from "./finance-plaid-provider.js";
import { importFinanceAccountCapture } from "./finance-account-captures-api.js";
import { importFinanceSourceInventory } from "./finance-source-inventory-api.js";
import { readWeeklyPlaidWindows } from "./contribution-plaid-proof.js";
import { readContributionsView } from "./contributions-view.js";
import { NotificationLibrary, NotificationConflict, notificationClientSnapshot } from "./notification-library.js";
import { OpportunityActions, OpportunityActionsConflict } from "./opportunity-actions.js";
import { PushConfiguration, sendPush } from "./notification-push.js";
import type { NotificationEvidence } from "./notification-model.js";
import { PolicyRateMonitor } from "./policy-rate.js";
import { readClaimDeadlines } from "./claim-deadlines.js";
import { addWorkerSecurityHeaders, WorkerRequestThrottle } from "./request-security.js";

import { GroceryStore, GroceryConflict } from "./grocery-store.js";
import { GroceryCollection } from "./grocery-collection.js";
import { GroceryError } from "./grocery-model.js";
import { extractGrocery } from "./grocery-extraction.js";
import { GroceryPlanningStore } from "./grocery-planning-store.js";
import { GroceryPurchaseResolutionStore } from "./grocery-purchase-resolution-store.js";
import { groceryExpandedListCapability, groceryPlanningMaxBytes } from "./grocery-planning.js";
import { GroceryResearch } from "./grocery-research.js";
import { importConnectorMessage, claimPreparation, confirmOwnerAdjudication } from "./invoices.js";
import { requireClaimUploadConfirmation } from "./claim-preparation.js";
import { parseLoginRecoveryRequest } from "./portal-login-recovery.js";
import { portalReconnectStatus, startPortalReconnect } from "./portal-reconnect.js";
import { diagnoseClaimWindow, claimWindowState, openClaimBrowser, inspectClaimStep, fillClaimStep, claimSessionExpense, closeClaimBrowser, forgetClaimServiceChoices, suggestClaimServiceChoices, verifyClaimStep, prepareCurrentClaimStep, retryCurrentClaimReceipt } from "./claim-browser.js";
import { confirmedGovernmentReimbursement, confirmGovernmentReimbursement } from "./claim-coordination-answers.js";
import { blueCrossClaimCauseAnswer, confirmBlueCrossClaimCause } from "./bluecross-claim-cause.js";
import { confirmedInvoicePractitioner, confirmInvoicePractitioner } from "./claim-practitioner-answers.js";
import { confirmedInvoiceIllness, confirmInvoiceIllness } from "./claim-invoice-answers.js";
import { initializeInvoices, initializeBlueCrossStatus, getBlueCrossStatus, syncBlueCrossPortal, initializeDesjardinsStatus, getDesjardinsStatus, syncDesjardinsPortal, backfillDesjardinsPayments, invoiceSnapshot, configureInvoiceMailAccess, correctInvoice, updateInvoiceStatus, undoInvoiceDecision, invoiceAttachment, invoiceAttachmentIdentity, setDocumentsIgnored, setHeldMessageDismissed, setExpenseIgnored, setManualMatch, setMatchDecision, setReimbursementWorkflowStatus, setUnmatchedIgnored } from "./invoices.js";

type WorkerTaskType = "general" | "meal-plan" | "research" | "financial-review" | "admin-classify";
type WorkerTask = {
  id: string;
  type: WorkerTaskType;
  status: "queued" | "running" | "complete" | "failed";
  prompt: string;
  result?: string;
  error?: string;
  createdAt: string;
  completedAt?: string;
};
type ResearchWatch = {
  Id: string;
  Query: string;
  TargetPrice?: number | null;
  Sources: string;
  Auto: boolean;
  CadenceHours: number;
  LastRunAt?: string;
  LastResult?: string;
  LastResultAt?: string;
};
type PersistedState = { watches: ResearchWatch[] };

const version = "2.30.9";
let claimOperationBusy = false;
const host = process.env.FAMILYHUB_WORKER_HOST?.trim() || "127.0.0.1";
const port = Number(process.env.FAMILYHUB_WORKER_PORT || "4713");
const stateDir = process.env.FAMILYHUB_WORKER_DATA?.trim() || join(homedir(), ".familyhub-worker");
const keyPath = join(stateDir, "pairing-key.txt");
const statePath = join(stateDir, "state.json");
const allowedOrigins = new Set(
  (process.env.FAMILYHUB_ALLOWED_ORIGINS ||
    "https://vdskevin009.github.io,http://localhost:5173,http://127.0.0.1:5173")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean)
);

const tasks = new Map<string, WorkerTask>();
const codex = new Codex({ codexPathOverride: process.env.FAMILYHUB_CODEX_PATH || undefined });
const savingsDirectory = join(stateDir, "savings");
const savingsLibrary = new SavingsLibrary(join(savingsDirectory, "household-contracts.json"));
const vehicleStore = new VehicleStore(join(stateDir, "vehicle-project", "evidence"));
const propertyStore = new PropertyStore(join(stateDir, "property-project", "evidence"));
const propertyCovers = new PropertyCoverPhotos(join(stateDir, "property-project", "cover-photos"));
const rankings = { "property-project": new ProjectRanking(join(stateDir, "property-project")), "vehicle-project": new ProjectRanking(join(stateDir, "vehicle-project")) };
const vehicleSync = new ProjectSyncRuns("vehicle", join(stateDir,"vehicle-project","sync-runs"), vehicleStore, validateVehicle);
const propertySync = new ProjectSyncRuns("property", join(stateDir,"property-project","sync-runs"), propertyStore, validateProperty);
const mortgageStore = new MortgageStore(join(stateDir, "mortgage", "evidence"));
const mortgageDaily = new MortgageDailyRunner(mortgageStore);
const financeLibrary = new FinanceLibrary(join(stateDir, "finances"));
const financeAccountCaptures = new FinanceAccountCapturesStore(stateDir);
const plaidCaptures = new FinanceAccountCapturesStore(stateDir, "plaid");
const plaidConnections = new PlaidAccountConnections(stateDir, plaidCaptures);
const plaidTransactionRefresh = new PlaidTransactionRefresh(stateDir, financeLibrary, plaidConnections);
const financeSourceInventory = new FinanceSourceInventoryStore(stateDir, (previous, incoming, now, commit) => financeAccountCaptures.withLegacyReplacement(previous, incoming, now, commit));
const financeSourceExpenses = new FinanceSourceExpensesStore(stateDir);
const pushConfiguration = new PushConfiguration(stateDir);
const opportunityActions = new OpportunityActions(join(stateDir, "opportunities", "actions.json"));
const notifications = new NotificationLibrary(join(stateDir, "notifications", "history.json"), () => pushConfiguration.read(), sendPush, () => opportunityActions.read());
const policyRate = new PolicyRateMonitor(join(stateDir, "notifications", "policy-rate.json"));
let notificationScan: Promise<unknown> | null = null;
function scanNotifications() {
  if (notificationScan) return notificationScan;
  notificationScan = (async () => {
    const evidence: NotificationEvidence = {}, errors: string[] = [];
    const [invoices, finance, contracts, mortgage] = await Promise.allSettled([invoiceSnapshot(), financeLibrary.read(), savingsLibrary.list(), mortgageDaily.due() ? mortgageDaily.run() : Promise.resolve(null)]);
    if (mortgage.status === "fulfilled") {
      try { const state=await mortgageStore.read(); evidence.mortgage=state.reports??[]; } catch { errors.push("mortgage"); }
    } else errors.push("mortgage");
    if (invoices.status === "fulfilled" && !invoices.value.busy) evidence.invoices = invoices.value;
    else errors.push("invoices and reimbursements");
    if (finance.status === "fulfilled") evidence.finance = finance.value; else errors.push("finances");
    if (contracts.status === "fulfilled") evidence.contracts = contracts.value.records.map(r => r.contract); else errors.push("contracts");
    const [policy, groceries, deadlines, mortgageContext] = await Promise.allSettled([
      policyRate.read(), Promise.all([groceryStore.list(), groceryPlanning.read()]),
      readClaimDeadlines(join(stateDir, "notifications", "claim-deadlines.json")), mortgageStore.read()
    ]);
    if (policy.status === "fulfilled") evidence.policy = policy.value; else errors.push("official policy rate");
    if (groceries.status === "fulfilled") evidence.groceries = { library: groceries.value[0], plan: groceries.value[1] }; else errors.push("grocery evidence");
    if (deadlines.status === "fulfilled") evidence.claimDeadlines = deadlines.value; else errors.push("claim deadlines");
    if (mortgageContext.status === "fulfilled") evidence.mortgageState = mortgageContext.value;
    evidence.collections = [{ ...getBlueCrossStatus(), id: "bluecross", label: "Blue Cross" }, { ...getDesjardinsStatus(), id: "desjardins", label: "Desjardins" }];
    if (invoices.status === "fulfilled" && !invoices.value.setupRequired) evidence.collections.push({ id: "gmail", label: "Invoices", state: invoices.value.busy ? "syncing" : invoices.value.error ? "error" : "idle", lastSuccess: invoices.value.lastSuccess, lastAttempt: invoices.value.lastAttempt });
    try { await groceryPurchaseResolution.reconcile(); } catch { console.error("Purchase resolution enrichment unavailable; existing evidence preserved."); }
    // Read validated project projections only; no collection, intake or following writes.
    const [vehicleEvidence, propertyEvidence] = await Promise.allSettled([vehicleStore.read(), propertyStore.read()]);
    evidence.projects = {};
    if (vehicleEvidence.status === "fulfilled") evidence.projects.vehicle = vehicleEvidence.value; else errors.push("projet auto");
    if (propertyEvidence.status === "fulfilled") evidence.projects.property = propertyEvidence.value; else errors.push("projet immobilier");
    return notifications.scan(evidence, errors);
  })().catch(() => { console.error("Notification scan unavailable; existing records and deduplication preserved."); }).finally(() => { notificationScan = null; });
  return notificationScan;
}

const groceryStore = new GroceryStore(join(stateDir, "groceries"), extractGrocery);
const groceryCollection = new GroceryCollection(join(stateDir, "groceries"), groceryStore);
const mailRuntime = new MailCollectionRuntime({ directory: stateDir, grocery: groceryCollection });
configureInvoiceMailAccess({ accounts: () => mailRuntime.accounts(), status: () => mailRuntime.status(), attachment: (source, options) => mailRuntime.attachment(source, options) });
const originalPreparations = new AttachmentPreparations({
  resolve: async (id, attachmentId) => { const identity = invoiceAttachmentIdentity(id, attachmentId); return { fingerprint: createHash("sha256").update(JSON.stringify(identity)).digest("hex"), size: identity.size, name: identity.filename }; },
  load: (id, attachmentId, signal) => invoiceAttachment(id, attachmentId, { signal })
});
const collectInvoices = () => mailRuntime.collectInvoices();
const blueCrossImportJobs = new BlueCrossImportJobs({ directory: stateDir, run: (intent, options) => mailRuntime.importBlueCross(intent.email, intent.messageIds, intent.apply, options) });
const groceryPlanning = new GroceryPlanningStore(join(stateDir, "groceries"), () => groceryStore.list());
const groceryPurchaseResolution = new GroceryPurchaseResolutionStore(join(stateDir, "groceries"), () => groceryStore.list(), () => groceryPlanning.read());
const groceryResearch = new GroceryResearch(join(stateDir, "groceries"));
const researchDirectory = join(savingsDirectory, "public-research");
const savingsResearch = new SavingsResearch(join(savingsDirectory, "jobs"), codexSavingsRunner(codex, researchDirectory));
let pairingKey = "";
let persisted: PersistedState = { watches: [] };
let schedulerBusy = false;

async function startupFile(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function ensureState(): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const [savedKey, savedState] = await Promise.all([startupFile(keyPath), startupFile(statePath)]);
  if (savedKey !== null && !savedKey.trim()) throw new Error("Existing pairing key is empty.");
  if (savedState !== null) {
    if (savedKey === null) throw new Error("Pairing key missing from an existing installation.");
    const parsed = JSON.parse(savedState);
    if (!Array.isArray(parsed?.watches) || !parsed.watches.every((w: unknown) => w !== null && typeof w === "object" && !Array.isArray(w))) {
      throw new Error("Existing watch state is invalid.");
    }
    persisted = parsed;
  }
  if (savedKey === null) {
    pairingKey = randomBytes(32).toString("base64url");
    await writeFile(keyPath, pairingKey + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
  } else {
    pairingKey = savedKey.trim();
  }
  if (savedState === null) await writeFile(statePath, JSON.stringify(persisted, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
}

async function saveState(): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  await writeFile(statePath, JSON.stringify(persisted, null, 2), "utf8");
}

function json(response: ServerResponse, status: number, body: unknown, origin?: string): void {
  if (origin && allowedOrigins.has(origin)) response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  response.setHeader("Access-Control-Allow-Headers", "content-type,x-familyhub-key,ngrok-skip-browser-warning");
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.statusCode = status;
  response.end(JSON.stringify(body));
}

function isAuthorized(request: IncomingMessage): boolean {
  const supplied = request.headers["x-familyhub-key"];
  if (typeof supplied !== "string" || !pairingKey) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(pairingKey);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson<T>(request: IncomingMessage, maxBytes = 100_000): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new Error("Request body is too large.");
    chunks.push(buffer);
  }
  if (!chunks.length) return {} as T;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

async function runCodex(prompt: string): Promise<string> {
  const thread = codex.startThread({ sandboxMode: "read-only", approvalPolicy: "never", skipGitRepoCheck: true });
  const result = await thread.run(prompt);
  return result.finalResponse?.trim() || "Codex completed the task without a text response.";
}

function normalizeTaskType(value: unknown): WorkerTaskType {
  return value === "meal-plan" || value === "research" || value === "financial-review" || value === "admin-classify"
    ? value
    : "general";
}

async function executeTask(task: WorkerTask): Promise<void> {
  task.status = "running";
  try {
    const guardrail = [
      "You are running as the private FamilyHub local worker.",
      "Be concise, practical and transparent about uncertainty.",
      "Never claim you completed an external action unless the prompt includes evidence that it actually completed.",
      "Do not invent current prices, listings, emails, files, bank data or web results.",
      "If a requested capability is unavailable in this local Codex environment, say so clearly."
    ].join("\n");
    task.result = await runCodex(guardrail + "\n\nTASK TYPE: " + task.type + "\n\n" + task.prompt);
    task.status = "complete";
  } catch (error) {
    task.status = "failed";
    task.error = error instanceof Error ? error.message : "Unknown Codex worker error.";
  } finally {
    task.completedAt = new Date().toISOString();
  }
}

function watchPrompt(watch: ResearchWatch): string {
  const target = watch.TargetPrice == null ? "No target price was set." : "Target price: CAD " + watch.TargetPrice.toFixed(2) + ".";
  return [
    "Research this saved FamilyHub opportunity watch.",
    "Query: " + watch.Query,
    target,
    "Requested sources or constraints: " + (watch.Sources || "Web"),
    "Use only web/network capabilities actually available to this local Codex session.",
    "Return a short dated summary with concrete leads and source names/URLs when verifiable.",
    "If you cannot access a requested source or live data, state that instead of guessing.",
    "Do not purchase, message sellers, sign in to services, or submit forms."
  ].join("\n");
}

async function executeWatch(watch: ResearchWatch): Promise<{ result: string; completedAt: string }> {
  const result = await runCodex(watchPrompt(watch));
  const completedAt = new Date().toISOString();
  watch.LastRunAt = completedAt;
  watch.LastResultAt = completedAt;
  watch.LastResult = result;
  await saveState();
  return { result, completedAt };
}

async function runDueWatches(): Promise<void> {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    const now = Date.now();
    for (const watch of persisted.watches) {
      if (!watch.Auto) continue;
      const cadenceMs = Math.max(1, watch.CadenceHours || 24) * 3_600_000;
      const last = watch.LastRunAt ? Date.parse(watch.LastRunAt) : 0;
      if (!last || now - last >= cadenceMs) {
        try { await executeWatch(watch); }
        catch {
          console.error("Automatic watch failed; private request and error details omitted.");
          watch.LastRunAt = new Date().toISOString();
          await saveState();
        }
      }
    }
  } finally {
    schedulerBusy = false;
  }
}

function pathParts(urlValue: string | undefined): string[] {
  const url = new URL(urlValue || "/", "http://familyhub.local");
  return url.pathname.split("/").filter(Boolean);
}

const requestThrottle = new WorkerRequestThrottle();
let initialized = false;
const server = createServer(async (request, response) => {
  addWorkerSecurityHeaders(response);
  if (!initialized) {
    json(response, 503, { error: "Worker startup is incomplete." });
    return;
  }
  const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
  if (request.method === "OPTIONS") {
    if (!requestThrottle.allowed("preflight", request)) {
      response.setHeader("Retry-After", "60");
      json(response, 429, { error: "Too many requests. Retry later." });
      return;
    }
    if (origin && !allowedOrigins.has(origin)) {
      json(response, 403, { error: "Origin is not allowed." });
      return;
    }
    if (origin && allowedOrigins.has(origin)) response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Headers", "content-type,x-familyhub-key,ngrok-skip-browser-warning");
    response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    response.setHeader("Access-Control-Max-Age", "600");
    response.statusCode = 204;
    response.end();
    return;
  }

  if (origin && !allowedOrigins.has(origin)) {
    if (!requestThrottle.allowed("invalid-auth", request)) {
      response.setHeader("Retry-After", "60");
      json(response, 429, { error: "Too many rejected requests. Retry later." });
    } else json(response, 403, { error: "Origin is not allowed." });
    return;
  }
  if (!isAuthorized(request)) {
    if (!requestThrottle.allowed("invalid-auth", request)) {
      response.setHeader("Retry-After", "60");
      json(response, 429, { error: "Too many invalid authentication attempts. Retry later." }, origin);
      return;
    }
    json(response, 401, { error: "Invalid FamilyHub pairing key." }, origin);
    return;
  }
  if (!requestThrottle.allowed("authorized", request)) {
    response.setHeader("Retry-After", "60");
    json(response, 429, { error: "Too many requests. Retry later." }, origin);
    return;
  }

  const parts = pathParts(request.url);
  try {
    if ((parts[0] === "vehicle-project" || parts[0] === "property-project") && parts.length===3 && parts[1]==="personal-ranking" && parts[2]==="sections") {
      const kind=parts[0], ranking=rankings[kind];
      const catalogue=()=>kind==="vehicle-project" ? vehicleStore.read() : propertyStore.read();
      if (request.method==="GET") {json(response,200,await ranking.view(await catalogue()),origin);return;}
      if (request.method==="POST") {json(response,200,await ranking.saveSection(await readJson(request,360_000),catalogue),origin);return;}
    }
    if ((parts[0] === "vehicle-project" || parts[0] === "property-project") && parts.length === 2 && parts[1] === "personal-ranking") {
      const ranking = rankings[parts[0]];
      if (request.method === "GET") {
        const saved=await ranking.read();
        if (!saved.sections) {json(response,200,saved,origin);return;}
        const store=parts[0]==="vehicle-project"?vehicleStore:propertyStore;
        const {ids,revision}=await ranking.view(await store.read());
        json(response,200,{ids,revision},origin);return;
      }
      if (request.method === "POST") {
        const store = parts[0] === "vehicle-project" ? vehicleStore : propertyStore;
        const input = await readJson(request, 360_000);
        const known = new Set((await store.read()).cards.map(card => card.listingId));
        json(response, 200, await ranking.save(input, known), origin); return;
      }
    }
    if (parts[0] === "vehicle-project") {
      if (parts[1] === "sync-runs") {
        if (parts.length === 2 && request.method === "POST") { json(response,200,await vehicleSync.apply(await readJson(request,3_250_000)),origin);return; }
        if (parts.length === 3 && request.method === "GET") {
          const receipt = await vehicleSync.receipt(decodeURIComponent(parts[2]));
          json(response,receipt ? 200 : 404,receipt ?? {error:"Listing sync receipt unavailable"},origin);return;
        }
      }
      if (parts.length === 2 && parts[1] === "comparison" && request.method === "POST") { json(response,200,await vehicleStore.compare(await readJson(request,2_000)),origin);return; }
      if (parts.length === 2 && parts[1] === "following" && request.method === "POST") { json(response,200,await vehicleStore.setFollowing(await readJson(request,2_000),(state,id)=>rankings["vehicle-project"].preserveLegacySections(state,id)),origin);return; }
      if (parts.length === 1 && request.method === "GET") { json(response,200,await vehicleSync.snapshot(),origin);return; }
      if (parts.length === 2 && parts[1] === "observations" && request.method === "POST") { json(response,200,await vehicleSync.ingest(await readJson(request,32_000)),origin);return; }
    }
    if (parts[0] === "property-project") {
      if (parts[1] === "sync-runs") {
        if (parts.length === 2 && request.method === "POST") { json(response,200,await propertySync.apply(await readJson(request,3_250_000)),origin);return; }
        if (parts.length === 3 && request.method === "GET") {
          const receipt = await propertySync.receipt(decodeURIComponent(parts[2]));
          json(response,receipt ? 200 : 404,receipt ?? {error:"Listing sync receipt unavailable"},origin);return;
        }
      }
      if (parts.length === 2 && parts[1] === "comparison" && request.method === "POST") { json(response,200,await propertyStore.compare(await readJson(request,2_000)),origin);return; }
      if (parts.length === 2 && parts[1] === "following" && request.method === "POST") { json(response,200,await propertyStore.setFollowing(await readJson(request,2_000),(state,id)=>rankings["property-project"].preserveLegacySections(state,id)),origin);return; }
      if (parts.length === 2 && parts[1] === "cover-photos") {
        if (request.method === "POST") {
          try {
            const result = await propertyCovers.save(await readJson(request, coverPhotoRequestBytes),
              async id => (await propertyStore.read()).cards.some(card => card.listingId === id));
            json(response, 200, result, origin);
          } catch (error) {
            if (!(error instanceof CoverPhotoConflict)) throw error;
            json(response, 409, { error: error.message }, origin);
          }
          return;
        }
        if (request.method === "GET") {
          const url = new URL(request.url ?? "/", "http://localhost");
          const photo = await propertyCovers.read(url.searchParams.get("listingId"));
          if (!photo) { json(response, 404, { error: "Cover photo unavailable." }, origin); return; }
          if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
          response.setHeader("Vary", "Origin");
          response.setHeader("Content-Type", "image/jpeg");
          response.setHeader("Cache-Control", "private, no-store");
          response.end(photo);
          return;
        }
      }
      if (parts.length === 1 && request.method === "GET") {
        const snapshot = await propertySync.snapshot();
        const listingIds = [...new Set(snapshot.observations.map(row => row.listingId))];
        const coverPhotoVersions = await propertyCovers.versions(listingIds).catch(() => undefined);
        json(response, 200, { ...snapshot, coverPhotoVersions }, origin);
        return;
      }
      if (parts.length === 2 && parts[1] === "observations" && request.method === "POST") { json(response,200,await propertySync.ingest(await readJson(request,32_000)),origin);return; }
    }
    if (parts[0] === "mortgage") {
      if (parts.length === 1 && request.method === "GET") { json(response, 200, await mortgageStore.read(), origin); return; }
      if (parts.length === 2 && parts[1] === "run-daily" && request.method === "POST") {
        await readJson(request, 2000);
        const report=await mortgageDaily.run();
        void scanNotifications();
        json(response,200,{reportId:report?.id??null,stored:Boolean(report)},origin);return;
      }
      const extraKinds = { profiles: "profile", terms: "terms", settings: "settings" } as const;
      if (parts.length===2 && request.method === "POST" && Object.hasOwn(extraKinds,parts[1])) {
        const result=await mortgageStore.ingest(extraKinds[parts[1] as keyof typeof extraKinds],await readJson(request,32_000));
        void mortgageDaily.run(new Date(),true).then(()=>scanNotifications()).catch(()=>console.error("Mortgage report unavailable; existing records preserved."));
        json(response,200,result,origin);return;
      }
      if (parts.length === 2 && request.method === "POST" && (parts[1] === "snapshots" || parts[1] === "quotes" || parts[1] === "assumptions" || parts[1] === "contacts" || parts[1] === "offers")) {
        const result = await mortgageStore.ingest(parts[1] === "snapshots" ? "snapshot" : parts[1] === "quotes" ? "quote" : parts[1] === "contacts" ? "contact" : parts[1] === "offers" ? "offer" : "assumptions", await readJson(request, 32_000));
        if(!result.duplicate) void mortgageDaily.run(new Date(),true).then(()=>scanNotifications()).catch(()=>console.error("Mortgage report unavailable; existing evidence preserved."));
        json(response,200,result,origin);return;
      }
    }
    if (parts[0] === "opportunity-actions" && parts.length === 1) {
      if (request.method === "GET") { json(response, 200, await opportunityActions.read(), origin); return; }
      if (request.method === "POST") { json(response, 200, await opportunityActions.mutate(await readJson(request, 4_000)), origin); return; }
    }
    if (parts[0] === "notifications" && parts.length === 1) {
      const params = new URL(request.url || "/", "http://familyhub.local").searchParams;
      const actionAlerts = params.get("actionAlerts") === "1", projectPrices = params.get("projectPrices") === "1";
      if (request.method === "GET") { json(response, 200, notificationClientSnapshot(await notifications.read(), actionAlerts, projectPrices), origin); return; }
      if (request.method === "POST") { json(response, 200, notificationClientSnapshot(await notifications.mutate(await readJson(request, 12_000)), actionAlerts, projectPrices), origin); return; }
    }
    if (parts[0] === "groceries") {
      if (parts.length === 2 && parts[1] === "purchase-resolution") {
        if (request.method === "GET") { json(response, 200, await groceryPurchaseResolution.read(), origin); return; }
        if (request.method === "POST") { let result = await groceryPurchaseResolution.mutate(await readJson(request, 240_000)); try { result = await groceryPurchaseResolution.reconcile(); } catch { console.error("Purchase resolution enrichment unavailable; saved decision preserved."); } json(response, 200, result, origin); return; }
      }
      if (parts.length === 2 && parts[1] === "collection-status" && request.method === "GET") {
        json(response, 200, await mailRuntime.groceryStatus(), origin); return;
      }
      if (parts.length === 2 && parts[1] === "collect" && request.method === "POST") {
        if (groceryCollection.isBusy() || (await invoiceSnapshot()).busy || claimOperationBusy
          || [getBlueCrossStatus(), getDesjardinsStatus()].some(status => status.state === "syncing")) {
          json(response, 409, { error: "A collection is already running. Read its status before retrying." }, origin); return;
        }
        void mailRuntime.collectGroceries().catch(() => { /* Sanitized failure is retained in the collection status. */ });
        json(response, 202, { status: "running" }, origin); return;
      }
      if (parts.length === 2 && parts[1] === "research" && request.method === "POST") { json(response, 200, await groceryResearch.run(await readJson(request)), origin); return; }
      if (parts.length === 1 && request.method === "GET") { json(response, 200, await groceryStore.list(), origin); return; }
      if (parts.length === 2 && parts[1] === "planning") {
        if (request.method === "GET") { json(response, 200, await groceryPlanning.read(), origin); return; }
        if (request.method === "POST") { json(response, 200, await groceryPlanning.save(await readJson(request, groceryPlanningMaxBytes)), origin); return; }
      }
      if (parts.length === 2 && parts[1] === "import" && request.method === "POST") { json(response, 200, await groceryStore.import(await readJson(request, 30_000_000)), origin); return; }
      if (parts.length === 3 && request.method === "POST") {
        const body = await readJson(request) as Record<string, unknown>;
        if (parts[2] === "review") { json(response, 200, await groceryStore.review(parts[1], body), origin); return; }
        if (parts[2] === "extract") { json(response, 200, await groceryStore.extract(parts[1], body), origin); return; }
        if (parts[2] === "duplicate") { json(response, 200, await groceryStore.linkDuplicate(parts[1], body), origin); return; }
      }
      if (parts.length === 4 && parts[2] === "sources" && request.method === "GET") { const source = await groceryStore.source(parts[1], parts[3]); if (!source) { json(response, 404, { error: "Source not found." }, origin); return; } json(response, 200, source, origin); return; }
    }
    if (parts.length === 2 && parts[0] === "contributions" && parts[1] === "progress" && request.method === "GET") {
      const query = new URL(request.url || "/", "http://familyhub.local").searchParams;
      const requestedGoals = query.get("sourceGoals") === "1";
      const ownerRules = requestedGoals && query.get("ownerRules") === "1";
      json(response, 200, await readContributionsView(stateDir, await financeLibrary.read(), new Date(), requestedGoals, ownerRules), origin); return;
    }
    if (parts.length === 2 && parts[0] === "finance" && parts[1] === "source-expenses") {
      if (request.method === "GET") { json(response, 200, { capability: SOURCE_EXPENSES_CAPABILITY, state: await financeSourceExpenses.read() }, origin); return; }
      if (request.method === "POST") { json(response, 200, await importFinanceSourceExpenses(financeSourceExpenses, await readJson(request, SOURCE_EXPENSES_LIMITS.bytes + 2_000)), origin); return; }
    }
    if (parts.length === 2 && parts[0] === "finance" && parts[1] === "account-history" && request.method === "GET") {
      json(response, 200, await readFinanceAccountHistory(join(stateDir, "finances"), (await financeLibrary.read()).imports), origin); return;
    }
    if (parts.length === 3 && parts[0] === "finance" && parts[1] === "plaid" && parts[2] === "transactions" && request.method === "POST") {
      try {
        const result = await plaidTransactionRefresh.request(await readJson(request, 1024));
        json(response, 200, result, origin);
      } catch (error) {
        const reason = error instanceof PlaidRefreshError ? error.status : "invalid-request";
        json(response, reason === "invalid-request" ? 400 : 409, {
          status: "blocked", reason, ...(error instanceof PlaidRefreshError && error.detail ? {detail:error.detail} : {})
        }, origin);
      }
      return;
    }
    if (parts[0] === "finance" && parts[1] === "plaid") {
      try {
        if (parts.length === 2 && request.method === "GET") {
          json(response, 200, await plaidConnections.status(), origin); return;
        }
        if (parts.length === 3 && parts[2] === "captures" && request.method === "GET") {
          json(response, 200, { state: await plaidCaptures.read() }, origin); return;
        }
        if (parts.length === 3 && request.method === "POST") {
          const body = await readJson<{ id?: unknown; product?: unknown }>(request, 500);
          if (parts[2] === "start" && (body?.product === "transactions" || body?.product === "investments")) {
            json(response, 200, await plaidConnections.start(body.product), origin); return;
          }
          if (plaidId(body?.id) && parts[2] === "check") {
            json(response, 200, await plaidConnections.complete(body.id), origin); return;
          }
          if (plaidId(body?.id) && parts[2] === "import") {
            json(response, 200, await plaidConnections.importAccounts(body.id), origin); return;
          }
        }
        json(response, 400, { error: "Invalid Plaid account request." }, origin); return;
      } catch (error) {
        json(response, 400, { error: error instanceof PlaidAccountError ? error.message : "Plaid operation could not be verified. Check connection status before retrying." }, origin); return;
      }
    }
    if (parts.length === 2 && parts[0] === "finance" && parts[1] === "account-captures") {
      if (request.method === "GET") { json(response, 200, { capability: ACCOUNT_CAPTURES_CAPABILITY, state: await financeAccountCaptures.read() }, origin); return; }
      if (request.method === "POST") { json(response, 200, await importFinanceAccountCapture(financeAccountCaptures, await readJson(request, ACCOUNT_CAPTURES_LIMITS.bytes + 2_000)), origin); return; }
    }
    if (parts.length === 2 && parts[0] === "finance" && parts[1] === "source-inventory") {
      if (request.method === "GET") { json(response, 200, { capability: SOURCE_INVENTORY_CAPABILITY, state: await financeSourceInventory.read() }, origin); return; }
      if (request.method === "POST") { json(response, 200, await importFinanceSourceInventory(financeSourceInventory, await readJson(request, SOURCE_INVENTORY_LIMITS.bytes + 2_000)), origin); return; }
    }
    if (parts[0] === "finances") {
      if (parts.length === 2 && parts[1] === "register-bindings" && request.method === "GET") {
        try { json(response, 200, await readFinanceRegisterBindings(join(stateDir, "finances"), await financeLibrary.read()), origin); }
        catch { json(response, 503, { error: "Reconciliation unavailable. Saved data is preserved." }, origin); }
        return;
      }
      if (parts.length === 2 && parts[1] === "changes" && request.method === "POST") { json(response, 200, await financeLibrary.change(await readJson(request)), origin); return; }
      if (parts.length === 1 && request.method === "GET") {
        const state = await financeLibrary.read();
        if (request.headers.accept === "application/vnd.familyhub.weekly+json") {
          const weeklyPlaidWindows = await readWeeklyPlaidWindows(stateDir,state).catch(() => []);
          json(response, 200, {...state,weeklyPlaidWindows}, origin);
        } else json(response, 200, state, origin);
        return;
      }
      if (parts.length === 2 && parts[1] === "import" && request.method === "POST") { json(response, 200, await financeLibrary.import(await readJson(request, 20_000_000)), origin); return; }
      if (parts.length === 2 && parts[1] === "decision" && request.method === "POST") { json(response, 200, await financeLibrary.decide(await readJson(request)), origin); return; }
    }
    if (parts[0] === "savings" && parts[1] === "contracts") {
      if (parts.length === 2 && request.method === "GET") { json(response, 200, await savingsLibrary.list(), origin); return; }
      if (parts.length === 3 && parts[2] === "import" && request.method === "POST") { json(response, 200, await savingsLibrary.import(await readJson(request, 30_000_000)), origin); return; }
      if (parts.length === 3 && request.method === "POST") { json(response, 200, await savingsLibrary.update(parts[2], await readJson(request, 30_000_000)), origin); return; }
    }
    if (parts[0] === "savings" && parts[1] === "documents" && parts.length === 3 && request.method === "GET") {
      const document = await savingsLibrary.document(parts[2]);
      json(response, document ? 200 : 404, document ?? { error: "Shared Savings document not found." }, origin); return;
    }
    if (parts[0] === "savings" && parts[1] === "research") {
      if (parts.length === 2 && request.method === "GET") {
        const load = async (name: string) => {
          try { return JSON.parse(await readFile(join(savingsDirectory, name), "utf8")); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; return { outcome: "status-unavailable" }; }
        };
        json(response, 200, { jobs: savingsResearch.latest(), schedule: await load("schedule.json"), daily: await load("daily-status.json") }, origin); return;
      }
      if (parts.length === 3 && parts[2] === "daily" && request.method === "POST") {
        const body = await readJson<{ contractId?: unknown }>(request);
        const contract = (await savingsLibrary.list()).records.find(record => record.contract.id === body.contractId)?.contract;
        if (!contract) throw new Error("Share this contract with the paired PC before daily research.");
        if ((await invoiceSnapshot()).busy || [getBlueCrossStatus(), getDesjardinsStatus()].some(status => status.state === "syncing") || ["bluecross", "desjardins"].some(name => portalReconnectStatus(name as "bluecross" | "desjardins")?.state === "running")) throw new Error("The PC is collecting documents. Research was not started.");
        const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Vancouver", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        json(response, 202, await savingsResearch.startDaily(contract, date), origin); return;
      }
      if (parts.length === 2 && request.method === "POST") {
        json(response, 202, await savingsResearch.start(await readJson(request)), origin); return;
      }
      if (parts.length === 3 && request.method === "GET") {
        const job = savingsResearch.get(parts[2]);
        json(response, job ? 200 : 404, job || { error: "Savings comparison not found on this PC." }, origin); return;
      }
    }
    if (parts[0] === "claim-preparation" && request.method === "POST" && parts.length === 2) {
      if (claimOperationBusy) throw new Error("Claim preparation is busy. Wait for the current operation; do not repeat an uncertain upload.");
      claimOperationBusy = true;
      try {
      if (parts[1] === "cause-answer") {
        const body = await readJson<{ action?: unknown; confirmed?: unknown; allInvoices?: unknown; expectedRevision?: unknown; value?: unknown }>(request);
        if (body.action === "read") { json(response, 200, { answer: await blueCrossClaimCauseAnswer() }, origin); return; }
        if (body.action !== "save") throw new Error("Choose whether to read or save the claim-cause default.");
        json(response, 200, { answer: await confirmBlueCrossClaimCause(body) }, origin); return;
      }
      if (parts[1] === "coordination-answer") {
        const body = await readJson<{expenseId?:unknown;insurer?:unknown;action?:unknown;confirmed?:unknown;expectedScope?:unknown;expectedRevision?:unknown;value?:unknown;allPhysiotherapy?:unknown}>(request);
        const preparation = claimPreparation(body.expenseId,body.insurer);
        if(preparation.blocked)throw new Error("Resolve this invoice's conflicts before saving a coordination answer.");
        if(body.action === "read"){json(response,200,{answer:await confirmedGovernmentReimbursement(preparation)},origin);return;}
        if(body.action !== "save")throw new Error("Choose read or save for the government-reimbursement answer.");
        json(response,200,{answer:await confirmGovernmentReimbursement(preparation,body)},origin);return;
      }
      if (parts[1] === "practitioner-answer") {
        const body = await readJson<{ expenseId?: unknown; insurer?: unknown; action?: unknown; confirmed?: unknown; expectedScope?: unknown; expectedRevision?: unknown; value?: unknown }>(request);
        const preparation = claimPreparation(body.expenseId, body.insurer);
        if (preparation.blocked) throw new Error("Resolve this invoice's source/duplicate conflicts before saving its practitioner.");
        if (body.action === "read") { json(response, 200, { answer: await confirmedInvoicePractitioner(preparation) }, origin); return; }
        if (body.action !== "save" && body.action !== "remove") throw new Error("Choose read, save or remove for this invoice's practitioner.");
        json(response, 200, { answer: await confirmInvoicePractitioner(preparation, { ...body, remove: body.action === "remove" }) }, origin); return;
      }
      if (parts[1] === "invoice-answer") {
        const body = await readJson<{ expenseId?: unknown; insurer?: unknown; action?: unknown; confirmed?: unknown; expectedScope?: unknown; expectedRevision?: unknown; value?: unknown; allInvoices?: unknown }>(request);
        const preparation = claimPreparation(body.expenseId, body.insurer);
        if (preparation.blocked) throw new Error("Resolve the invoice's duplicate or source conflicts before saving an answer.");
        if (body.action === "read") { json(response, 200, { answer: await confirmedInvoiceIllness(preparation) }, origin); return; }
        if (body.action !== "save" && body.action !== "remove") throw new Error("Choose whether to save or clear this invoice answer.");
        json(response, 200, { answer: await confirmInvoiceIllness(preparation, { ...body, remove: body.action === "remove" }) }, origin); return;
      }
      if (parts[1] === "confirm-adjudication") { json(response, 200, await confirmOwnerAdjudication(await readJson(request)), origin); return; }
      const body = await readJson<{ expenseId?: unknown; insurer?: unknown; historyReviewed?: unknown; warningsReviewed?: unknown; sessionId?: unknown; revision?: unknown; values?: unknown; attachment?: unknown; uploadConfirmed?: unknown; rememberServiceChoices?: unknown; answersReviewed?: unknown; prepareAuthorized?: unknown; loginRecovery?: unknown; retryReviewed?: unknown; receiptName?: unknown }>(request);
      if (["prepare", "resume", "correct", "retry-receipt"].includes(parts[1])) {
        if (body.prepareAuthorized !== true) throw new Error("Choose Prepare Claim to authorize preparation and the original receipt attachment.");
        let sessionId = body.sessionId;
        if (parts[1] === "prepare") {
          const preparation = claimPreparation(body.expenseId, body.insurer);
          if (preparation.blocked) { json(response, 200, { preparation, step: { status: "blocked", fields: [], revision: "", submitAllowed: false } }, origin); return; }
          const recovery = body.loginRecovery == null ? undefined : parseLoginRecoveryRequest(body.loginRecovery);
          sessionId = (await openClaimBrowser(preparation, false, false, undefined, true, undefined, recovery)).sessionId;
        }
        const previous = claimSessionExpense(sessionId);
        const assertFresh = () => {
          const fresh = claimPreparation(previous.expenseId, previous.insurer);
          if (fresh.blocked || JSON.stringify(fresh.fields) !== JSON.stringify(previous.fields) || JSON.stringify(fresh.conflicts) !== JSON.stringify(previous.conflicts) || JSON.stringify(fresh.attachments) !== JSON.stringify(previous.attachments)) throw new Error("The invoice or duplicate evidence changed. Reopen preparation.");
        };
        assertFresh();
        if (parts[1] === "retry-receipt") { json(response, 200, { preparation: previous, ...await retryCurrentClaimReceipt(sessionId, body.revision, body.receiptName, body.retryReviewed, invoiceAttachment, assertFresh) }, origin); return; }
        if (parts[1] === "correct") await fillClaimStep(sessionId, body.revision, body.values, body.attachment, invoiceAttachment, body.rememberServiceChoices);
        json(response, 200, { preparation: previous, ...await prepareCurrentClaimStep(sessionId, invoiceAttachment, assertFresh) }, origin); return;
      }
      if (parts[1] === "preview") { json(response, 200, claimPreparation(body.expenseId, body.insurer), origin); return; }
      if (parts[1] === "open") { json(response, 200, await openClaimBrowser(claimPreparation(body.expenseId, body.insurer), body.historyReviewed, body.warningsReviewed), origin); return; }
      if (parts[1] === "inspect") { json(response, 200, await inspectClaimStep(body.sessionId), origin); return; }
      if (parts[1] === "validate") {
        if (body.answersReviewed !== true) throw new Error("Review the prepared values and current insurer history before validating this step.");
        const previous = claimSessionExpense(body.sessionId), fresh = claimPreparation(previous.expenseId, previous.insurer);
        if (fresh.blocked || JSON.stringify(fresh.fields) !== JSON.stringify(previous.fields) || JSON.stringify(fresh.conflicts) !== JSON.stringify(previous.conflicts) || JSON.stringify(fresh.attachments) !== JSON.stringify(previous.attachments)) throw new Error("The invoice evidence changed. Reopen preparation.");
        const step = await inspectClaimStep(body.sessionId);
        const verification = await verifyClaimStep(body.sessionId);
        if (body.revision !== verification.revision) throw new Error("The prepared answers changed. Review them again.");
        verification.readyForManualNext = verification.readyForManualNext && ["fields", "navigate"].includes(step.status) && !step.fields.some(f => f.type !== "file" && !f.optional);
        json(response, 200, { step, verification }, origin); return;
      }
      if (parts[1] === "verify") {
        const previous = claimSessionExpense(body.sessionId), fresh = claimPreparation(previous.expenseId, previous.insurer);
        if (fresh.blocked || JSON.stringify(fresh.fields) !== JSON.stringify(previous.fields)) throw new Error("The invoice evidence changed. Prepare the claim again before verification.");
        json(response, 200, await verifyClaimStep(body.sessionId), origin); return;
      }
      if (parts[1] === "diagnostic") { json(response, 200, await diagnoseClaimWindow(body.sessionId), origin); return; }
      if (parts[1] === "window") { json(response, 200, claimWindowState(), origin); return; }
      if (parts[1] === "close") { json(response, 200, await closeClaimBrowser(body.sessionId), origin); return; }
      if (parts[1] === "forget-service-choices") { json(response, 200, await forgetClaimServiceChoices(body.sessionId), origin); return; }
      if (parts[1] === "suggest-service") { json(response, 200, await suggestClaimServiceChoices(body.sessionId, body.revision), origin); return; }
      if (parts[1] === "fill") {
        if (body.answersReviewed !== true) throw new Error("Review every proposed answer in the updated FamilyHub panel before choosing Validate prepared step.");
        const previous = claimSessionExpense(body.sessionId);
        const fresh = claimPreparation(previous.expenseId, previous.insurer);
        if (fresh.blocked || JSON.stringify(fresh.fields) !== JSON.stringify(previous.fields) || JSON.stringify(fresh.conflicts) !== JSON.stringify(previous.conflicts)) throw new Error("The invoice or duplicate evidence changed. Prepare the claim again.");
        requireClaimUploadConfirmation(previous.insurer, body.attachment, body.uploadConfirmed);
        json(response, 200, await fillClaimStep(body.sessionId, body.revision, body.values, body.attachment, invoiceAttachment, body.rememberServiceChoices), origin); return;
      }
      throw new Error("Unknown preparation action. Submission is not supported.");
      } finally { claimOperationBusy = false; }
    }
    if ((parts[0] === "desjardins" || parts[0] === "bluecross") && parts[1] === "recover-login" && parts.length === 2) {
      const insurer = parts[0];
      if (request.method === "GET") { json(response, 200, portalReconnectStatus(insurer) ?? { state: "idle" }, origin); return; }
      if (request.method === "POST") {
        const recovery = parseLoginRecoveryRequest(await readJson(request));
        if (getBlueCrossStatus().state === "syncing" || getDesjardinsStatus().state === "syncing") throw new Error("An insurer collection is already running.");
        const autoImportNew = await automaticInsurerPaymentsEnabled();
        json(response, 202, startPortalReconnect(insurer, () => insurer === "desjardins"
          ? syncDesjardinsPortal(false, false, undefined, autoImportNew, recovery)
          : syncBlueCrossPortal(false, false, undefined, autoImportNew, recovery)), origin); return;
      }
    }
    if ((parts[0] === "desjardins" || parts[0] === "bluecross") && parts[1] === "reconnect" && parts.length === 2) {
      const insurer = parts[0];
      if (request.method === "GET") {
        json(response, 200, portalReconnectStatus(insurer) ?? { state: "idle" }, origin); return;
      }
      if (request.method === "POST") {
        const body = await readJson<{ interactive?: unknown }>(request);
        if (body.interactive !== true) throw new Error("Confirm opening the insurer sign-in window on the PC.");
        if (getBlueCrossStatus().state === "syncing" || getDesjardinsStatus().state === "syncing")
          throw new Error("An insurer collection is already running.");
        const autoImportNew = await automaticInsurerPaymentsEnabled();
        json(response, 202, startPortalReconnect(insurer, () => insurer === "desjardins"
          ? syncDesjardinsPortal(false, true, undefined, autoImportNew) : syncBlueCrossPortal(false, true, undefined, autoImportNew)), origin); return;
      }
    }
    if (parts[0] === "desjardins" && parts[1] === "status" && parts.length === 2 && request.method === "GET") {
      const { previewSnapshot: _previewSnapshot, ...status } = getDesjardinsStatus();
      json(response, 200, { ...status, loginConfigured: await hasPortalCredentials("desjardins"), autoImportNewPaymentsEnabled: await automaticInsurerPaymentsEnabled() }, origin); return;
    }
    if (parts[0] === "desjardins" && parts[1] === "sync" && parts.length === 2 && request.method === "POST") {
      const body = await readJson<{ apply?: unknown; autoImportNewPayments?: unknown }>(request);
      if (typeof body.apply !== "boolean") throw new Error("Provide a boolean apply flag.");
      const autoImportNew = await automaticInsurerCollectionRequested(body.apply, body.autoImportNewPayments);
      const result = await syncDesjardinsPortal(body.apply, false, undefined, autoImportNew);
      if (result.status === "login-required") { json(response, 200, result, origin); return; }
      const { snapshotPath: _snapshotPath, backup: _backup, ...publicResult } = result;
      json(response, 200, publicResult, origin); return;
    }
    if (parts[0] === "desjardins" && parts[1] === "backfill" && parts.length === 2 && request.method === "POST") {
      const body = await readJson<{ evidence?: unknown; apply?: unknown }>(request);
      const { backup: _backup, ...result } = await backfillDesjardinsPayments(body.evidence, body.apply);
      json(response, 200, result, origin); return;
    }
    if (parts[0] === "bluecross" && parts[1] === "status" && parts.length === 2 && request.method === "GET") {
      json(response, 200, { ...getBlueCrossStatus(), loginConfigured: await hasPortalCredentials("bluecross"), autoImportNewPaymentsEnabled: await automaticInsurerPaymentsEnabled() }, origin); return;
    }
    if (parts[0] === "bluecross" && parts[1] === "sync" && parts.length === 2 && request.method === "POST") {
      const body = await readJson<{ apply?: unknown; autoImportNewPayments?: unknown }>(request);
      if (typeof body.apply !== "boolean") throw new Error("Provide a boolean apply flag.");
      const autoImportNew = await automaticInsurerCollectionRequested(body.apply, body.autoImportNewPayments);
      const result = await syncBlueCrossPortal(body.apply, false, undefined, autoImportNew);
      // Private snapshot and backup paths are intentionally never sent to the PWA.
      if (result.status === "login-required") { json(response, 200, result, origin); return; }
      const { snapshotPath: _snapshotPath, backup: _backup, ...publicResult } = result;
      json(response, 200, publicResult, origin); return;
    }
    if (parts[0] === "invoices") {
      if (request.method === "POST" && parts.length === 2 && parts[1] === "import-connector") {
        const body = await readJson<{ message?: unknown; apply?: unknown }>(request, 28_000_000);
        json(response, 200, await importConnectorMessage(body.message, body.apply), origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "held" && parts[2] === "review") {
        const body = await readJson<{ key?: unknown; dismissed?: unknown }>(request);
        await setHeldMessageDismissed(body.key, body.dismissed);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "documents" && parts[2] === "ignore") {
        const body = await readJson<{ documentIds?: unknown; ignored?: unknown }>(request);
        await setDocumentsIgnored(body.documentIds, body.ignored);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "expenses" && parts[2] === "ignore") {
        const body = await readJson<{ documentIds?: unknown; ignored?: unknown }>(request);
        await setExpenseIgnored(body.documentIds, body.ignored);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "matches" && parts[2] === "decision") {
        const body = await readJson<{ reimbursementId?: unknown; expenseId?: unknown; decision?: unknown }>(request);
        await setMatchDecision(body.reimbursementId, body.expenseId, body.decision);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "matches" && parts[2] === "manual") {
        const body = await readJson<{ reimbursementId?: unknown; expenseId?: unknown; confirmedServiceDate?: unknown }>(request);
        await setManualMatch(body.reimbursementId, body.expenseId, body.confirmedServiceDate);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "unmatched" && parts[2] === "ignore") {
        const body = await readJson<{ reimbursementId?: unknown; ignored?: unknown }>(request);
        await setUnmatchedIgnored(body.reimbursementId, body.ignored);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "workflow" && parts[2] === "status") {
        const body = await readJson<{ expenseId?: unknown; status?: unknown }>(request);
        await setReimbursementWorkflowStatus(body.expenseId, body.status);
        json(response, 200, { saved: true }, origin); return;
      }
      if (request.method === "POST" && parts.length === 2 && parts[1] === "import-bluecross") {
        const body = await readJson<{ requestId?: unknown; email?: unknown; messageIds?: unknown; apply?: unknown }>(request);
        if (typeof body.requestId !== "string") { json(response, 428, { preparationRequired: true, capability: "bluecross-import-jobs-v1", error: "Provide a unique requestId and explicit apply flag, then poll this request. No import was started." }, origin); return; }
        const job = await blueCrossImportJobs.start(body.requestId, { email: body.email as string, messageIds: body.messageIds as string[], apply: body.apply as boolean });
        json(response, job.status === "running" || job.status === "applying" ? 202 : 200, job, origin); return;
      }
      if (parts[1] === "import-bluecross" && parts[2] === "jobs") {
        if (request.method === "GET" && parts.length === 4) { json(response, 200, await blueCrossImportJobs.status(parts[3]), origin); return; }
        if (request.method === "POST" && parts.length === 5 && parts[4] === "cancel") { json(response, 200, await blueCrossImportJobs.cancel(parts[3]), origin); return; }
      }
      if (request.method === "GET" && parts.length === 1) {
        json(response, 200, await invoiceSnapshot(), origin); return;
      }
      if (request.method === "POST" && parts.length === 2 && parts[1] === "collect") {
        const snapshot = await invoiceSnapshot();
        if (snapshot.setupRequired) { json(response, 409, { error: "Configure a valid mailbox source on the PC before collecting." }, origin); return; }
        if (snapshot.busy || groceryCollection.isBusy() || claimOperationBusy || [getBlueCrossStatus(), getDesjardinsStatus()].some(status => status.state === "syncing")) { json(response, 409, { error: "Collection already running." }, origin); return; }
        void collectInvoices().catch(() => { /* Error is available through the authenticated status endpoint. */ });
        json(response, 202, { status: "running" }, origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[2] === "correction") {
        const body = await readJson<{ kind?: unknown }>(request);
        json(response, 200, await correctInvoice(parts[1], body.kind), origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[2] === "status") {
        const body = await readJson<{ status?: unknown }>(request);
        json(response, 200, await updateInvoiceStatus(parts[1], body.status), origin); return;
      }
      if (request.method === "POST" && parts.length === 3 && parts[1] === "decisions" && parts[2] === "undo") {
        const body = await readJson<{ decisionId?: string }>(request);
        json(response, 200, await undoInvoiceDecision(String(body.decisionId || "")), origin); return;
      }
      if (parts[2] === "attachments" && parts.length >= 5) {
        const id = parts[1], attachmentId = decodeURIComponent(parts[3]);
        if (request.method === "POST" && parts.length === 5 && parts[4] === "prepare") {
          const body = await readJson<{ requestId?: unknown }>(request);
          if (typeof body.requestId !== "string") throw new Error("An original preparation request ID is required.");
          const result = await originalPreparations.prepare(body.requestId, id, attachmentId); json(response, result.status === "pending" ? 202 : 200, result, origin); return;
        }
        if (parts[4] === "preparations" && parts.length === 6 && request.method === "GET") { json(response, 200, await originalPreparations.status(parts[5], id, attachmentId), origin); return; }
        if (parts[4] === "preparations" && parts.length === 7 && parts[6] === "cancel" && request.method === "POST") { json(response, 200, originalPreparations.cancel(parts[5], id, attachmentId), origin); return; }
      }
      if (request.method === "GET" && parts.length === 4 && parts[2] === "attachments") {
        const requestId = new URL(request.url || "/", "http://familyhub.local").searchParams.get("preparationRequestId");
        let file;
        try { file = requestId ? await originalPreparations.read(requestId, parts[1], decodeURIComponent(parts[3])) : await invoiceAttachment(parts[1], decodeURIComponent(parts[3]), { cacheOnly: true }); }
        catch (error) { if (error instanceof OriginalPreparationRequiredError) { json(response, 409, { preparationRequired: true, error: error.message }, origin); return; } throw error; }
        if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
        response.setHeader("Vary", "Origin"); response.setHeader("Cache-Control", "no-store");
        response.setHeader("Content-Type", "application/octet-stream");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(file.name));
        response.end(file.bytes); return;
      }
    }
    if (request.method === "GET" && parts.length === 1 && parts[0] === "health") {
      json(response, 200, { status: "ok", codex: "sdk-ready", version, capabilities: ["claims-gmail-held-review-v1", PLAID_LABEL_CAPABILITY, "finance-transaction-refresh-v1", "worker-startup-preservation-v1", FINANCE_REGISTER_CAPABILITY, ACCOUNT_HISTORY_CAPABILITY, ACCOUNT_CAPTURES_CAPABILITY, PLAID_ACCOUNTS_CAPABILITY, SOURCE_EXPENSES_CAPABILITY, SOURCE_INVENTORY_CAPABILITY, "finance-balance-observations-v1", "contribution-progress-v1", "bluecross-import-jobs-v1", "attachment-preparation-v1", "grocery-purchase-four-retailers-v1", "grocery-purchase-estimates-v1", "grocery-purchase-resolution-v1", "household-events-v1", "opportunity-actions-v1", "notification-lifecycle-v1", "actionable-push-v1", "project-price-notices-v1", "insurance-reference-v1", "vehicle-project-v1", "property-project-v1", "project-sync-receipts-v1", "mortgage-evidence-v1", "mortgage-contacts-v1", "mortgage-assistant-v1", "grocery-collection-v1", "grocery-source-type-v1", "grocery-fulfillment-v1", "grocery-comparison-evidence-v1", "grocery-source-estimates-v1", "grocery-receipts-v1", "grocery-planning-v1", "grocery-weekly-v1", groceryExpandedListCapability] }, origin);
      return;
    }

    if (request.method === "POST" && parts.length === 1 && parts[0] === "tasks") {
      const body = await readJson<{ type?: WorkerTaskType; prompt?: string }>(request);
      const prompt = String(body.prompt || "").trim();
      if (!prompt) throw new Error("Task prompt is required.");
      if (prompt.length > 60_000) throw new Error("Task prompt is too large.");
      const task: WorkerTask = {
        id: randomUUID(),
        type: normalizeTaskType(body.type),
        status: "queued",
        prompt,
        createdAt: new Date().toISOString()
      };
      tasks.set(task.id, task);
      void executeTask(task);
      json(response, 202, task, origin);
      return;
    }

    if (request.method === "GET" && parts.length === 2 && parts[0] === "tasks") {
      const task = tasks.get(parts[1]);
      if (!task) { json(response, 404, { error: "Task not found." }, origin); return; }
      json(response, 200, task, origin);
      return;
    }

    if (request.method === "POST" && parts.length === 1 && parts[0] === "watches") {
      const watch = await readJson<ResearchWatch>(request);
      if (!watch.Id || !watch.Query?.trim()) throw new Error("Watch id and query are required.");
      const sanitized: ResearchWatch = {
        Id: String(watch.Id).slice(0, 120),
        Query: String(watch.Query).trim().slice(0, 1000),
        TargetPrice: watch.TargetPrice == null ? null : Number(watch.TargetPrice),
        Sources: String(watch.Sources || "Web").slice(0, 2000),
        Auto: Boolean(watch.Auto),
        CadenceHours: Math.max(1, Math.min(24 * 30, Number(watch.CadenceHours || 24))),
        LastRunAt: watch.LastRunAt,
        LastResult: watch.LastResult?.slice(0, 30_000),
        LastResultAt: watch.LastResultAt
      };
      const index = persisted.watches.findIndex(item => item.Id === sanitized.Id);
      if (index >= 0) persisted.watches[index] = sanitized;
      else persisted.watches.push(sanitized);
      await saveState();
      json(response, 200, sanitized, origin);
      return;
    }

    if (request.method === "GET" && parts.length === 2 && parts[0] === "watches") {
      const watch = persisted.watches.find(item => item.Id === parts[1]);
      if (!watch) { json(response, 404, { error: "Watch not found." }, origin); return; }
      json(response, 200, watch, origin);
      return;
    }

    if (request.method === "POST" && parts.length === 3 && parts[0] === "watches" && parts[2] === "run") {
      const watch = persisted.watches.find(item => item.Id === parts[1]);
      if (!watch) { json(response, 404, { error: "Watch not found." }, origin); return; }
      json(response, 200, await executeWatch(watch), origin);
      return;
    }

    json(response, 404, { error: "Endpoint not found." }, origin);
  } catch (error) {
    const grocery = parts[0] === "groceries";
    const sourceInventory = parts[0] === "finance" && parts[1] === "source-inventory";
    json(response, error instanceof RankingConflict || error instanceof ProjectRunConflict || error instanceof VehicleConflict || error instanceof PropertyConflict || error instanceof MortgageConflict || error instanceof SavingsConflict || error instanceof FinanceConflict || error instanceof SourceExpensesConflict || error instanceof SourceInventoryConflict || error instanceof AccountCapturesConflict || error instanceof NotificationConflict || error instanceof OpportunityActionsConflict || error instanceof GroceryConflict ? 409 : 400, { error: parts[0] === "finance" && ["account-captures", "account-history"].includes(parts[1]) && !(error instanceof AccountCapturesError) ? "Account snapshots unavailable. Saved data is preserved." : parts[0] === "finance" && parts[1] === "source-expenses" && !(error instanceof SourceExpensesError) ? "Source expenses unavailable. Saved data is preserved." : sourceInventory && !(error instanceof SourceInventoryError) ? "Source inventory unavailable. Saved data is preserved." : grocery && !(error instanceof GroceryError) ? "Grocery action unavailable. Saved data is preserved. Refresh before trying again." : error instanceof Error ? error.message : "Request failed." }, origin);
  }
});

// A competing process must lose the socket before it can initialize any store.
await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, host, () => { server.off("error", reject); resolve(); });
});
try {
  await ensureState();
  await mkdir(researchDirectory, { recursive: true });
  await savingsResearch.initialize();
  await initializeInvoices();
  await initializeBlueCrossStatus();
  await initializeDesjardinsStatus();
} catch {
  server.close();
  throw new Error("Worker startup stopped. Check the existing files locally before retrying.");
}
initialized = true;
console.log("FamilyHub local worker ready on http://" + host + ":" + port);
console.log("Pairing key stored locally at " + keyPath);
console.log("Allowed origins: " + [...allowedOrigins].join(", "));
setInterval(() => void runDueWatches(), 15 * 60_000);
void runDueWatches();
setInterval(() => void scanNotifications(), 15 * 60_000);
void scanNotifications();
