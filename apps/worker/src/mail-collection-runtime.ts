import { INVOICE_PHASE_LIMIT_MS } from "./daily-collections.js";
import { invoiceCalendarLeaf } from "./invoice-calendar.js";
import { InvoiceSyncTimer, readInvoiceSyncTiming } from "./invoice-sync-timing.js";
import { OriginalPreparationRequiredError } from "./attachment-preparation.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicJson, dataDirectory } from "./private-store.js";
import { credentials } from "./gmail-client.js";
import { readMailSourcePolicy, rememberPluginSelection, accountsForCollection, type PluginMailAccount } from "./mail-source-policy.js";
import { createPluginBatchTransport, type PluginBatch } from "./gmail-plugin-batch.js";
import { createMailAttachmentCache, type MailAttachmentSource } from "./mail-attachment-cache.js";
import { preparedPluginMailSource } from "./prepared-plugin-mail-source.js";
import { collectInvoices, invoiceCollectionPlan, importBlueCrossMessages } from "./invoices.js";
import type { GroceryCollection } from "./grocery-collection.js";
import type { RawMail } from "./gmail-client.js";
import { GmailPluginCollectionError, type GmailPluginFailureCode } from "./gmail-plugin-runner.js";
export type PluginRetrievalRequest = { account: string; linkId: string; queries: readonly { q: string; maxResults: number }[]; messageIds?: readonly string[] };
export type PluginBatchRunner = (request: PluginRetrievalRequest, options: { signal: AbortSignal; allowHeldMessages?: boolean; onVerifiedInvoiceRead?: () => void; timing?: InvoiceSyncTimer }) => Promise<PluginBatch>;
export type PluginOriginalRequest = { account: string; linkId: string; expected: MailAttachmentSource };
export type PluginOriginalRunner = (request: PluginOriginalRequest, options: { signal: AbortSignal }) => Promise<Buffer>;
type Domain = "invoices" | "groceries" | "attachment" | "bluecross";
const failureCodes: readonly GmailPluginFailureCode[] = ["invalid_evidence", "profile_mismatch", "unsupported_attachment", "unsupported_original_host", "budget_exceeded", "timeout_or_cancelled", "metadata_unavailable", "configuration_changed", "runner_unavailable", "download_failed", "invalid_model_setting", "model_catalog_unavailable", "model_unavailable"];
const failureStages = ["model_selection", "isolation_before", "tool_evidence", "isolation_after"] as const;
const diagnosticFlags = ["invalid", "started", "completed", "turnComplete", "reportedMissingTool", "reportedUnknownAccount", "reportedMissingParent", "reportedAuthorization", "reportedOtherFailure", "claimedDone", "configError", "unknownField", "duplicateKey", "permissionError", "authError", "runnerErrorEvent", "failedTurn", "unrecognizedItem", "disabledHostWarning", "tierNoticeSeen", "fallbackNoticeSeen",
  "configInitialized", "configReadReturned", "configProcessSucceeded", "inventoryProcessSucceeded", "configLocalTimeout",
  "inventoryLocalTimeout", "isolationSignalAborted", "operationDeadlineExpired", "operationCancelled"] as const;
export type MailRetrievalFailure = { code: GmailPluginFailureCode; stage?: typeof failureStages[number]; diagnostics?: Record<string, boolean | number> };
/** Rebuild from a fixed vocabulary at capture, reload and read-back. No message,
 * stack, account, request, URL, tool output or arbitrary diagnostic key is copied. */
function retrievalFailure(value: unknown): MailRetrievalFailure | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  if (!failureCodes.includes(input.code as GmailPluginFailureCode)) return;
  const result: MailRetrievalFailure = { code: input.code as GmailPluginFailureCode };
  if (failureStages.includes(input.stage as typeof failureStages[number])) result.stage = input.stage as typeof failureStages[number];
  if (input.diagnostics && typeof input.diagnostics === "object" && !Array.isArray(input.diagnostics)) {
    const source = input.diagnostics as Record<string, unknown>, diagnostics: Record<string, boolean | number> = {};
    for (const key of diagnosticFlags) if (typeof source[key] === "boolean") diagnostics[key] = source[key];
    for (const key of ["eventCount", "mcpItems", "agentItems", "exitCode", "callInBatch"] as const) {
      const number = source[key];
      if (typeof number === "number" && Number.isInteger(number) && number >= (key === "exitCode" ? -1 : 0) && number <= (key === "exitCode" ? 255 : 1_000_000)) diagnostics[key] = number;
    }
    if (Object.keys(diagnostics).length) result.diagnostics = diagnostics;
  }
  return result;
}
type Attempt = { lastAttempt?: string; error?: string; failure?: MailRetrievalFailure; timing?: ReturnType<InvoiceSyncTimer["snapshot"]> };
type InvoiceProgress = { verifiedRead: () => void; timing: InvoiceSyncTimer };
type RuntimeState = { schema: 1; running?: Domain; attempts: Partial<Record<Domain, Attempt>> };
type Dependencies = {
  directory?: string; grocery: GroceryCollection; runner?: PluginBatchRunner; originalRunner?: PluginOriginalRunner; timeoutMs?: number;
  now?: () => Date; collectInvoices?: typeof collectInvoices; invoicePlan?: typeof invoiceCollectionPlan;
  importBlueCross?: typeof importBlueCrossMessages; writeStatus?: typeof atomicJson;
};
/** One worker-owned lifecycle for manual and scheduled triggers; no source policy is written here. */
export class MailCollectionRuntime {
  private directory: string;
  private state: RuntimeState = { schema: 1, attempts: {} };
  private ready: Promise<void>;
  private active?: { domain: Domain; controller: AbortController; applying: boolean };
  private mode: "legacy" | "plugin" = "legacy";
  private policyError?: string;
  private statusUnreadable = false;
  private now: () => Date;
  private runner: PluginBatchRunner;
  private originalRunner: PluginOriginalRunner;
  constructor(private deps: Dependencies) {
    this.directory = deps.directory || dataDirectory; this.now = deps.now || (() => new Date());
    this.runner = deps.runner || (async (request, options) => (await import("./gmail-plugin-runner.js")).collectGmailPluginBatch(request, options));
    this.originalRunner = deps.originalRunner || (async (request, options) => (await import("./gmail-plugin-runner.js")).collectGmailPluginOriginal(request, options));
    this.ready = this.load();
  }
  private async load() {
    try {
      const text = await readFile(join(this.directory, "mail-runtime-status.json"), "utf8");
      if (Buffer.byteLength(text) > 16_384) throw new Error();
      const saved = JSON.parse(text) as RuntimeState;
      if (saved.schema !== 1 || !saved.attempts || typeof saved.attempts !== "object" || Array.isArray(saved.attempts) || !Object.keys(saved.attempts).every(key => ["invoices", "groceries", "attachment", "bluecross"].includes(key)) || saved.running && !["invoices", "groceries", "attachment", "bluecross"].includes(saved.running)) throw new Error();
      this.state = { schema: 1, attempts: {} };
      for (const domain of ["invoices", "groceries", "attachment", "bluecross"] as const) {
        const attempt = saved.attempts[domain];
        if (attempt && (typeof attempt !== "object" || Array.isArray(attempt) || attempt.lastAttempt !== undefined && (typeof attempt.lastAttempt !== "string" || !Number.isFinite(Date.parse(attempt.lastAttempt))) || attempt.error !== undefined && typeof attempt.error !== "string")) throw new Error();
        if (attempt) {
          const failure = attempt.error ? retrievalFailure(attempt.failure) : undefined;
          const timing = domain === "invoices" ? readInvoiceSyncTiming(attempt.timing) : undefined;
          this.state.attempts[domain] = { lastAttempt: attempt.lastAttempt, ...(attempt.error ? { error: "Previous mail retrieval was incomplete; retry from its saved source window." } : {}), ...(failure ? { failure } : {}), ...(timing ? { timing } : {}) };
        }
      }
      if (saved.running) this.state.attempts[saved.running] = { lastAttempt: this.state.attempts[saved.running]?.lastAttempt, error: "Previous mail retrieval was interrupted; coverage was not established." };
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") { this.statusUnreadable = true; this.policyError = "Mail runtime status is unavailable; inspect the private worker state before retrying."; } }
  }
  private async policy() {
    try { const policy = await readMailSourcePolicy(this.directory); if (policy.mode === "plugin") await rememberPluginSelection(this.directory); this.mode = policy.mode; if (!this.statusUnreadable) this.policyError = undefined; return policy; }
    catch { this.mode = "plugin"; this.policyError = "Mail source policy is invalid or unavailable. No direct Gmail fallback was used."; throw new Error(this.policyError); }
  }
  async accounts() {
    await this.ready;
    const policy = await this.policy();
    if (policy.mode === "plugin") {
      if (policy.schema === 2) return policy.accounts.map(({ email, label, collections }) => ({ email, label, collections: [...collections], sourceMode: "plugin" as const }));
      return policy.accounts.map(({ email, label }) => ({ email, label, sourceMode: "plugin" as const }));
    }
    return (await credentials()).accounts.map(({ email, label }) => ({ email, label, sourceMode: "legacy" as const }));
  }
  status() {
    const failure = this.policyError ? undefined : retrievalFailure(this.state.attempts.invoices?.failure);
    return { busy: !!this.active, sourceMode: this.mode, lastAttempt: this.state.attempts.invoices?.lastAttempt,
      error: this.policyError || this.state.attempts.invoices?.error, ...(failure ? { failure } : {}) };
  }
  isBusy() { return !!this.active; }
  /** Cancels retrieval only. An applying collector retains its existing atomic/manual-authority semantics. */
  cancel(): boolean { if (!this.active || this.active.applying) return false; this.active.controller.abort(); return true; }
  private async save() { await (this.deps.writeStatus || atomicJson)(join(this.directory, "mail-runtime-status.json"), this.state); }
  private async run<T>(domain: Domain, action: (signal: AbortSignal, applying: () => void, verifiedInvoiceRead: () => void) => Promise<T>, externalSignal?: AbortSignal, invoiceTiming?: InvoiceSyncTimer): Promise<T> {
    if (this.active) throw new Error("A mail operation is already running. Read its status before retrying.");
    const active = { domain, controller: new AbortController(), applying: false }; this.active = active;
    const externalAbort = () => { if (!active.applying) active.controller.abort(); };
    externalSignal?.addEventListener("abort", externalAbort, { once: true }); if (externalSignal?.aborted) externalAbort();
    let operationDeadlineExpired = false;
    const expire = () => {
      if (!active.applying && !active.controller.signal.aborted) {
        operationDeadlineExpired = true;
        active.controller.abort();
      }
    };
    const timer = setTimeout(expire, this.deps.timeoutMs ?? 12 * 60_000).unref();
    // One hard deadline covers all accounts. Only a validated invoice read can renew the shorter timer.
    const hardTimer = domain === "invoices" ? setTimeout(expire, INVOICE_PHASE_LIMIT_MS).unref() : undefined;
    const verifiedInvoiceRead = () => {
      active.controller.signal.throwIfAborted();
      if (this.deps.timeoutMs === undefined && !active.applying) timer.refresh();
    };
    let writable = false;
    try {
      await this.ready;
      if (this.statusUnreadable) throw new Error(this.policyError);
      writable = true;

      this.state.running = domain; this.state.attempts[domain] = { lastAttempt: this.now().toISOString() }; await this.save();
      const result = await action(active.controller.signal, () => { active.controller.signal.throwIfAborted(); active.applying = true; clearTimeout(timer); clearTimeout(hardTimer); }, verifiedInvoiceRead);
      return result;
    } catch (error) {
      if (domain === "invoices" && !active.applying && error instanceof GmailPluginCollectionError &&
          (error.stage === "isolation_before" || error.stage === "isolation_after") && active.controller.signal.aborted) {
        error.diagnostics = { ...error.diagnostics, operationDeadlineExpired, operationCancelled: !operationDeadlineExpired };
      }
      const failure = !active.applying && error instanceof GmailPluginCollectionError ? retrievalFailure(error) : undefined;
      this.state.attempts[domain] = { lastAttempt: this.state.attempts[domain]?.lastAttempt, error: active.applying ? "Mail application did not finish cleanly. Some verified pages may already be saved; inspect current collection status before retrying." : "Mail retrieval did not complete. Collector checkpoints were not advanced by this attempt; inspect source status before retrying.", ...(failure ? { failure } : {}) };
      throw new Error(this.state.attempts[domain]!.error);
    } finally {
      clearTimeout(timer); clearTimeout(hardTimer); externalSignal?.removeEventListener("abort", externalAbort); this.state.running = undefined;
      const timing = invoiceTiming?.snapshot();
      if (writable && timing) this.state.attempts[domain]!.timing = timing;
      try { if (writable) await this.save(); } catch { this.state.attempts[domain] = { ...this.state.attempts[domain], error: "Mail operation status could not be saved. Its result is unverified; inspect current collector state before retrying." }; throw new Error(this.state.attempts[domain]!.error); } finally { this.active = undefined; }
    }
  }
  private async unchanged(policy: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (JSON.stringify(await this.policy()) !== JSON.stringify(policy)) throw new Error("Mail source selection changed during retrieval.");
  }
  private async batch(account: PluginMailAccount, queries: readonly { q: string; maxResults: number }[], messageIds: readonly string[], signal: AbortSignal, invoice?: InvoiceProgress): Promise<PluginBatch> {
    const allowHeldMessages = !!invoice;
    signal.throwIfAborted();
    const batch = await this.runner({ account: account.email, linkId: account.linkId, queries, messageIds }, { signal, ...(invoice ? { allowHeldMessages: true, onVerifiedInvoiceRead: invoice.verifiedRead, timing: invoice.timing } : {}) });
    signal.throwIfAborted(); createPluginBatchTransport(batch, account.email, { allowHeldMessages });
    return batch;
  }
  /** Save ALL original leaves, including sources skipped by classification/manual-authority guards. */
  private async cacheBatch(batch: PluginBatch, signal: AbortSignal, invoiceMode = false) {
    const cache = createMailAttachmentCache(join(this.directory, "mail-attachments"));
    const originals = new Map(batch.attachments.map(a => [JSON.stringify([a.messageId, a.attachmentId]), a]));
    for (const message of batch.messages) {
      if (batch.heldMessages?.some(held => held.messageId === message.id)) continue;
      const walk = async (part: NonNullable<RawMail["payload"]>): Promise<void> => {
        signal.throwIfAborted();
        if (part.body?.attachmentId) {
          const original = originals.get(JSON.stringify([message.id, part.body.attachmentId]));
          if (invoiceMode && !original && typeof part.readAttachmentSupported === "boolean" && invoiceCalendarLeaf(part)) return;
          if (!original || typeof part.filename !== "string" || !part.mimeType) throw new Error("Original attachment evidence is incomplete.");
          const expected = { account: batch.account, messageId: message.id, attachmentId: part.body.attachmentId, filename: part.filename, mimeType: part.mimeType, size: original.size };
          await cache.save(expected, { ...expected, bytes: Buffer.from(original.data, "base64url") });
        }
        for (const child of part.parts || []) await walk(child);
      };
      await walk(message.payload!);
    }
  }
  async collectInvoices() {
    const timing = new InvoiceSyncTimer();
    return this.run("invoices", async (signal, applying, verifiedInvoiceRead) => {
      const policy = await this.policy();
      if (policy.mode === "legacy") { applying(); return (this.deps.collectInvoices || collectInvoices)(); }
      const at = Math.floor(this.now().getTime() / 1000), makePlan = this.deps.invoicePlan || invoiceCollectionPlan;
      const accounts = accountsForCollection(policy, "invoices");
      if (!accounts.length) throw new Error("No source account is authorized for invoice collection.");
      const plans = accounts.map(a => makePlan(a.email, at));
      const inputs: Array<{ account: PluginMailAccount; batch: PluginBatch }> = [];
      for (let i = 0; i < accounts.length; i++) {
        const account = accounts[i], plan = plans[i];
        const queries = [plan.incremental, ...(plan.repair ? [plan.repair.request] : []), ...(plan.history ? [plan.history.request] : [])];
        const batch = await this.batch(account, queries.map(({ q, maxResults }) => ({ q, maxResults })), [...new Set([...plan.upgradeMessageIds, ...plan.retryMessageIds, ...plan.heldMessageIds])], signal, { verifiedRead: verifiedInvoiceRead, timing });
        inputs.push({ account, batch });
      }
      await this.unchanged(policy, signal);
      await timing.measure("cache_attachments", async () => {
        for (const input of inputs) await this.cacheBatch(input.batch, signal, true);
      });
      await this.unchanged(policy, signal); applying();
      await timing.measure("apply_invoices", () => (this.deps.collectInvoices || collectInvoices)({ source: preparedPluginMailSource(inputs, { allowHeldMessages: true }), plans }));
    }, undefined, timing);
  }
  async collectGroceries() {
    return this.run("groceries", async (signal, applying) => {
      const policy = await this.policy();
      if (policy.mode === "legacy") { applying(); return this.deps.grocery.collect(); }
      const at = Math.floor(this.now().getTime() / 1000), plans = [], inputs = [];
      const accounts = accountsForCollection(policy, "groceries");
      if (!accounts.length) throw new Error("No source account is authorized for grocery collection.");
      for (const account of accounts) {
        const plan = await this.deps.grocery.plan(account.email, at); plans.push(plan);
        const batch = await this.batch(account, [{ q: plan.request.q, maxResults: plan.request.maxResults }], [], signal); inputs.push({ account, batch });
      }
      await this.unchanged(policy, signal);
      for (const input of inputs) await this.cacheBatch(input.batch, signal);
      await this.unchanged(policy, signal); applying(); return this.deps.grocery.collect({ source: preparedPluginMailSource(inputs), plans });
    });
  }
  async groceryStatus() {
    await this.ready; const current = await this.deps.grocery.status(), attempt = this.state.attempts.groceries;
    const failure = this.policyError ? undefined : retrievalFailure(attempt?.failure);
    return { ...current, busy: !!this.active || current.busy, lastAttempt: attempt?.lastAttempt || current.lastAttempt,
      ...(attempt?.error || this.policyError ? { incomplete: true, error: "gmail-unavailable" as const } : {}), ...(failure ? { failure } : {}) };
  }
  async importBlueCross(email: unknown, messageIds: unknown, apply: unknown, options: { signal?: AbortSignal; onApplying?: () => Promise<void> } = {}) {
    if (typeof email !== "string" || !Array.isArray(messageIds) || !messageIds.length || messageIds.length > 10 || messageIds.some(id => typeof id !== "string" || !/^[a-f0-9]{8,40}$/i.test(id)) || typeof apply !== "boolean") throw new Error("Provide an exact account and bounded source message IDs.");
    return this.run("bluecross", async (signal, applying) => {
      const policy = await this.policy();
      const beforeApply = async () => { await this.unchanged(policy, signal); await options.onApplying?.(); signal.throwIfAborted(); applying(); };
      if (policy.mode === "legacy") return (this.deps.importBlueCross || importBlueCrossMessages)(email, messageIds, apply, { signal, beforeApply });
      const account = accountsForCollection(policy, "invoices").find(a => a.email === email.toLowerCase()); if (!account) throw new Error("Source account is not authorized for invoice collection.");
      const batch = await this.batch(account, [], messageIds, signal); await this.unchanged(policy, signal); await this.cacheBatch(batch, signal); await this.unchanged(policy, signal);
      return (this.deps.importBlueCross || importBlueCrossMessages)(email, messageIds, apply, { source: preparedPluginMailSource([{ account, batch }]), signal, beforeApply });
    }, options.signal);
  }
  async attachment(expected: MailAttachmentSource, options: { signal?: AbortSignal; cacheOnly?: boolean } = {}): Promise<Buffer | undefined> {
    options.signal?.throwIfAborted(); await this.ready;
    const cache = createMailAttachmentCache(join(this.directory, "mail-attachments"));
    try { const bytes = await cache.readSource(expected); options.signal?.throwIfAborted(); return bytes; } catch { /* Missing/corrupt original can only be retrieved from its exact configured source. */ }
    options.signal?.throwIfAborted(); const policy = await this.policy();
    if (policy.mode === "legacy") return undefined;
    // This entry point serves stored invoice originals, not grocery source discovery.
    const account = accountsForCollection(policy, "invoices").find(a => a.email === expected.account); if (!account) throw new Error("Source account is not authorized for invoice originals.");
    if (options.cacheOnly) throw new OriginalPreparationRequiredError();
    return this.run("attachment", async (signal, applying) => {
      await this.unchanged(policy, signal);
      const bytes = await this.originalRunner({ account: account.email, linkId: account.linkId, expected }, { signal });
      await this.unchanged(policy, signal); await cache.save(expected, { ...expected, bytes }); await this.unchanged(policy, signal); applying();
      return cache.readSource(expected);
    }, options.signal);
  }
}
