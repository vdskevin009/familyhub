import { vancouverHour } from "./vancouver-clock.js";
import { actionCategories, isActionCategory, newProjectActions, openClaimActions } from "./actionable-projects.js";
import { projectPriceNotices, validateProjectPriceState, type ProjectPriceState } from "./project-price-notices.js";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { atomicJson } from "./private-store.js";
import { insuranceRenewalOpportunityId, type OpportunityActionsSnapshot } from "./opportunity-actions.js";
import { defaultNotificationPreferences, notificationCandidates, notificationKinds, notificationDeliveryPolicy, localDate, type NotificationDecision, type Candidate, type NotificationEvent, type NotificationEvidence, type NotificationPreferences } from "./notification-model.js";
import { validateSubscription, type PushSubscriptionData, type PushOutcome, type VapidConfig } from "./notification-push.js";
import type { Monitoring } from "./household-alerts.js";

type Delivery = { at: string; outcome: PushOutcome; eventId: string; confirmedAt?: string };
type Device = { id: string; label: string; subscription: PushSubscriptionData; createdAt: string; publicKey: string; enabled: boolean; lastDelivery?: Delivery };
type StoredEvent = NotificationEvent & { pendingDeviceIds?: string[] };
type ActionableKind = typeof actionCategories[number];
type ActionableDiskExtension = { schema: 1; initialized: ActionableKind[]; preferences: Record<ActionableKind, boolean>; events: StoredEvent[] };
type PriceDiskExtension = { schema: 1; cursors: ProjectPriceState; events: StoredEvent[] };
const priceKind = "project-price";
const isStandardEvent = (event: StoredEvent) => event.kind !== priceKind && !isActionCategory(event.kind);
const isPriceSource = (source: Candidate["source"]) => source === "vehicles" || source === "properties";
const historyLimit = 500;
type PricePushDisk = { schema: 1; enabled: boolean; pending: Record<string, string[]> };
type Stored = { pricePushEnabled?: boolean; priceCursors?: ProjectPriceState; monitoring?: Monitoring[]; insuranceDatesInitialized?: boolean; decisions?: Record<string, NotificationDecision>; lastAutomaticPushAt?: string; schema: 1; revision: string; initialized: Candidate["source"][]; seen: string[]; events: StoredEvent[]; preferences: NotificationPreferences; devices: Device[]; scannedAt?: string; sourceErrors: string[] };
export type NotificationSnapshot = Omit<Stored, "schema" | "seen" | "initialized" | "devices" | "events" | "priceCursors" | "pricePushEnabled"> & { events: NotificationEvent[]; devices: Omit<Device, "subscription" | "publicKey">[]; pushConfigured: boolean; publicKey: string | null; pushSetupError?: string; lifecycleSupported: true; projectAlertReadSupported?: true; projectPricesSupported?: true; projectPricePushEnabled?: boolean; deliveryPolicy: typeof notificationDeliveryPolicy };
/** Old PWA versions cannot render the additive actionable kinds. */
export function notificationClientSnapshot(snapshot: NotificationSnapshot, actionAlerts: boolean, projectPrices = false): NotificationSnapshot {
  const events = snapshot.events.filter(event => (actionAlerts || !isActionCategory(event.kind)) && (projectPrices || event.kind !== priceKind));
  if (actionAlerts || projectPrices) events.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return { ...snapshot, events: events.slice(-historyLimit), projectPricePushEnabled: projectPrices ? snapshot.projectPricePushEnabled : undefined, ...(projectPrices ? {projectPricesSupported: true} : {}) };
}
export class NotificationConflict extends Error {}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const empty = (): Stored => ({ schema: 1, revision: "empty", initialized: [], seen: [], events: [], preferences: defaultNotificationPreferences(), devices: [], sourceErrors: [] });
const idPattern = /^[a-f0-9]{64}$/;
const sources = ["invoices", "collections", "contracts", "finance", "mortgage", "policy", "groceries", "claim-deadlines", ...actionCategories];
const text = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const timestamp = (v: unknown) => typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));
export class NotificationLibrary {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private path: string, private configuration: () => Promise<VapidConfig | null>, private send: (subscription: PushSubscriptionData, eventId: string, config: VapidConfig) => Promise<PushOutcome>, private opportunityActions?: () => Promise<OpportunityActionsSnapshot>) {}
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action, action);
    this.tail = next.catch(() => {});
    return next;
  }
  private async load(): Promise<Stored> {
    try {
      const { actionableAlerts, projectPriceAlerts, projectPricePush, ...legacy } = JSON.parse(await readFile(this.path, "utf8")) as Stored & { actionableAlerts?: unknown; projectPriceAlerts?: unknown; projectPricePush?: unknown };
      // 2.30.2 validates nested field names strictly but preserves unknown top-level metadata.
      // Keep the original collections readable and writable by that worker during rollback.
      if (!legacy || !Array.isArray(legacy.events) || legacy.events.length > historyLimit
        || legacy.events.some(event => !event || !isStandardEvent(event)) || Object.hasOwn(legacy, "priceCursors")
        || !Array.isArray(legacy.initialized) || legacy.initialized.some(isActionCategory)
        || !legacy.preferences || Object.keys(legacy.preferences).some(isActionCategory)) throw new Error();
      const data = legacy;
      // 2.30.3 preserves unknown top-level extensions on its own reads and writes.
      // Keep events/cursors out of every nested collection that older writers validate.
      if (projectPriceAlerts !== undefined) {
        const extension = projectPriceAlerts as Partial<PriceDiskExtension> | null;
        if (!extension || extension.schema !== 1 || !Array.isArray(extension.events) || extension.events.length > historyLimit
          || extension.events.some(e => e?.kind !== priceKind || !["vehicle", "property"].includes(e.target?.view)
            || !text(e.target.recordId, 160) || !e.target.recordId || e.pushState !== "handled" || e.pendingDeviceIds !== undefined)) throw new Error();
        data.priceCursors = validateProjectPriceState(extension.cursors);
        data.events = [...data.events, ...extension.events];
      }
        if (projectPricePush !== undefined) {
          const push = projectPricePush as Partial<PricePushDisk> | null;
          if (!push || push.schema !== 1 || typeof push.enabled !== "boolean" || !push.pending
            || typeof push.pending !== "object" || Array.isArray(push.pending) || Object.keys(push.pending).length > historyLimit
            || Object.entries(push.pending).some(([id, ids]) => !idPattern.test(id) || !Array.isArray(ids) || !ids.length || ids.length > 20
              || ids.some(device => typeof device !== "string" || !idPattern.test(device)))) throw new Error();
          data.pricePushEnabled = push.enabled;
          for (const event of data.events) {
            const ids = push.pending[event.id];
            if (push.enabled && event.kind === priceKind && event.active && !event.readAt && ids?.length) {
              event.pushState = "pending"; event.pendingDeviceIds = ids;
            }
          }
        }
      if (actionableAlerts !== undefined) {
        const a = actionableAlerts as Partial<ActionableDiskExtension> | null;
        if (!a || a.schema !== 1 || !Array.isArray(a.initialized) || a.initialized.some(k => !isActionCategory(k))
          || !a.preferences || Object.keys(a.preferences).some(k => !isActionCategory(k))
          || actionCategories.some(k => typeof a.preferences?.[k] !== "boolean")
          || !Array.isArray(a.events) || a.events.length > historyLimit || a.events.some(e => !isActionCategory(e?.kind))) throw new Error();
        data.initialized = [...data.initialized, ...a.initialized];
        data.preferences = { ...data.preferences, ...a.preferences };
        data.events = [...data.events, ...a.events];
      }
      if (data?.schema === 1 && data.preferences && data.preferences.mortgage === undefined) data.preferences.mortgage = true; // Additive category; existing choices preserved, first evidence remains silent.
      for (const kind of ["policy", "grocery", "claim-deadline"] as const) if (data?.schema === 1 && data.preferences && data.preferences[kind] === undefined) data.preferences[kind] = true;
      for (const kind of actionCategories) if(data?.schema===1 && data.preferences && data.preferences[kind]===undefined)data.preferences[kind]=false;
      if (!data || data.schema !== 1 || !text(data.revision, 100) || !Array.isArray(data.initialized) || data.initialized.some(s => !sources.includes(s)) || !Array.isArray(data.seen) || data.seen.some(id => typeof id !== "string" || !idPattern.test(id)) || !Array.isArray(data.events) || data.events.length > 3 * historyLimit || !data.preferences || notificationKinds.some(k => typeof data.preferences[k] !== "boolean") || Object.keys(data.preferences).some(k => !notificationKinds.includes(k as typeof notificationKinds[number])) || !Array.isArray(data.devices) || data.devices.length > 20 || !Array.isArray(data.sourceErrors) || data.sourceErrors.some(s => !text(s, 100)) || data.scannedAt !== undefined && !timestamp(data.scannedAt)) throw new Error();
      if (new Set(data.events.map(e => e.id)).size !== data.events.length || new Set(data.devices.map(d => d.id)).size !== data.devices.length) throw new Error();
      if (data.lastAutomaticPushAt !== undefined && !timestamp(data.lastAutomaticPushAt) || data.decisions !== undefined && (!data.decisions || typeof data.decisions !== "object" || Array.isArray(data.decisions) || Object.keys(data.decisions).length > 5000 || Object.entries(data.decisions).some(([id, d]) => !idPattern.test(id) || !this.validDecision(d)))) throw new Error();
      if (data.insuranceDatesInitialized !== undefined && typeof data.insuranceDatesInitialized !== "boolean") throw new Error();
      if (data.monitoring !== undefined && (!Array.isArray(data.monitoring) || data.monitoring.length > 5 || data.monitoring.some(m => !["policy", "renewal", "gic", "grocery", "claim-deadline"].includes(m.category) || !["watching", "missing", "unavailable"].includes(m.status) || !text(m.detail, 2000)))) throw new Error();
      for (const event of data.events) {
        if (event.projectAlert !== undefined && !(event.projectAlert === "mortgage" && event.kind === "mortgage" && event.target?.view === "mortgage" || event.projectAlert === "property-drop" && event.kind === priceKind && event.target?.view === "property")) throw new Error();
        if (event.pendingDeviceIds !== undefined && (!Array.isArray(event.pendingDeviceIds) || event.pendingDeviceIds.length > 20 || event.pendingDeviceIds.some(id => !idPattern.test(id)))) throw new Error();
        if (event.groupId !== undefined && !idPattern.test(event.groupId) || event.evidenceVersion !== undefined && !idPattern.test(event.evidenceVersion) || event.actionable !== undefined && typeof event.actionable !== "boolean" || event.expiresAt !== undefined && !timestamp(event.expiresAt) || event.priority !== undefined && (!Number.isInteger(event.priority) || event.priority < 0 || event.priority > 3) || event.pushState !== undefined && !["pending", "handled", "expired"].includes(event.pushState)) throw new Error();
        if (!idPattern.test(event.id) || (event.kind !== priceKind && !notificationKinds.includes(event.kind)) || !text(event.title, 1000) || !text(event.detail, 5000) || !timestamp(event.createdAt) || event.readAt !== undefined && !timestamp(event.readAt) || event.sourceDate !== undefined && !timestamp(event.sourceDate) || typeof event.baseline !== "boolean" || typeof event.active !== "boolean" || !["savings", "finances", "reimbursements", "mortgage", "groceries", "property", "vehicle"].includes(event.target?.view)) throw new Error();
        if (event.links !== undefined && (!Array.isArray(event.links) || event.links.length > 3 || event.links.some(l => { if (!text(l.label, 200) || !text(l.url, 2000)) return true; try { const u = new URL(l.url); return u.protocol !== "https:" || !!u.username || !!u.password; } catch { return true; } }))) throw new Error();
        const target = event.target;
        if (Object.keys(target).some(k => !["view", "recordId", "queue", "tab", "accountId", "from", "to", "currency", "sources"].includes(k)) || [target.recordId, target.accountId, target.from, target.to, target.currency].some(v => v !== undefined && !text(v, 500)) || target.queue !== undefined && target.queue !== "unmatched" || target.tab !== undefined && !["investments", "tickets"].includes(target.tab) || target.sources !== undefined && typeof target.sources !== "boolean") throw new Error();
      }
      for (const device of data.devices) {
        validateSubscription(device.subscription);
        if (device.id !== hash(device.subscription.endpoint) || !text(device.label, 60) || !device.label.trim() || typeof device.enabled !== "boolean" || !text(device.publicKey, 100) || !timestamp(device.createdAt)) throw new Error();
        const delivery = device.lastDelivery;
        if (delivery && (!timestamp(delivery.at) || !idPattern.test(delivery.eventId) || !["accepted", "expired", "failed", "unconfirmed"].includes(delivery.outcome) || delivery.confirmedAt !== undefined && (!timestamp(delivery.confirmedAt) || delivery.outcome !== "accepted"))) throw new Error();
      }
      return data;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty(); throw new Error("Notification history is unreadable. No file was replaced. Check the private backup."); }
  }
  private validDecision(d: NotificationDecision): boolean {
    return !!d && idPattern.test(d.evidenceVersion) && ["snoozed", "resolved", "dismissed"].includes(d.state) && timestamp(d.at)
      && (d.state === "snoozed" ? timestamp(d.snoozedUntil) && Date.parse(d.snoozedUntil!) > Date.parse(d.at) : d.snoozedUntil === undefined);
  }
  private decision(state: Stored, event: NotificationEvent) {
    const d = state.decisions?.[event.groupId ?? event.id];
    return d?.evidenceVersion === (event.evidenceVersion ?? event.id) ? d : undefined;
  }
  private retainedEvents(events: StoredEvent[]) {
    return [...events.filter(isStandardEvent).slice(-historyLimit),
      ...events.filter(e => isActionCategory(e.kind)).slice(-historyLimit),
      ...events.filter(e => e.kind === priceKind).slice(-historyLimit)];
  }
  private async save(state: Stored) {
    state.revision = randomUUID();
    const initialized = state.initialized.filter((k): k is ActionableKind => isActionCategory(k));
    const preferences = Object.fromEntries(actionCategories.map(k => [k, state.preferences[k]])) as ActionableDiskExtension["preferences"];
    const events = state.events.filter(e => isActionCategory(e.kind)).slice(-historyLimit);
    const { priceCursors, pricePushEnabled, ...shared } = state;
    const priceEvents = state.events.filter(e => e.kind === priceKind).slice(-historyLimit);
    // Retain strict in-app-only price history on disk for older workers.
    const safePriceHistory = priceEvents.map(({pendingDeviceIds: _pending, ...e}) => ({...e, pushState: "handled" as const}));
    const pending = Object.fromEntries(priceEvents.filter(e => e.pushState === "pending" && e.pendingDeviceIds?.length)
      .map(e => [e.id, e.pendingDeviceIds!]));
    const projectPricePush: PricePushDisk = {schema: 1, enabled: pricePushEnabled === true, pending};
    await atomicJson(this.path, {
      ...shared,
      ...(priceCursors || priceEvents.length ? { projectPriceAlerts: { schema: 1, cursors: priceCursors ?? {}, events: safePriceHistory } satisfies PriceDiskExtension } : {}),
        projectPricePush,
      initialized: state.initialized.filter(k => !isActionCategory(k)),
      preferences: Object.fromEntries(Object.entries(state.preferences).filter(([k]) => !isActionCategory(k))),
      events: state.events.filter(isStandardEvent).slice(-historyLimit),
      actionableAlerts: { schema: 1, initialized, preferences, events } satisfies ActionableDiskExtension,
    });
  }
  private async expose(state: Stored): Promise<NotificationSnapshot> {
    const { config, error } = await this.pushConfiguration();
    return { lifecycleSupported: true, projectAlertReadSupported: true, deliveryPolicy: notificationDeliveryPolicy, projectPricePushEnabled: state.pricePushEnabled === true, revision: state.revision, events: state.events.map(({ pendingDeviceIds: _recipients, ...e }) => ({ ...e, decision: this.decision(state, e) })), preferences: state.preferences, scannedAt: state.scannedAt, sourceErrors: state.sourceErrors, monitoring: state.monitoring, devices: state.devices.map(({ id, label, enabled, createdAt, lastDelivery }) => ({ id, label, enabled, createdAt, lastDelivery })), pushConfigured: Boolean(config), publicKey: config?.publicKey ?? null, ...(error ? { pushSetupError: error } : {}) };
  }
  private async pushConfiguration() {
    try { return { config: await this.configuration(), error: "" }; }
    catch { return { config: null, error: "Web Push is unavailable on this PC. History is still available, and the sending identity was not replaced." }; }
  }
  read() { return this.serialize(async () => this.expose(await this.load())); }
  scan(evidence: NotificationEvidence, errors: string[] = [], now = new Date()) {
    return this.serialize(async () => {
      const state = await this.load(), { candidates, ready, monitoring } = notificationCandidates(evidence, now);
      errors = [...errors];
      for (const domain of ["vehicle", "property"] as const) {
        try {
          const evidenceSet=evidence.projects?.[domain];
          if(evidenceSet) {
            candidates.push(...newProjectActions(domain,evidenceSet,now));
            ready.push(domain==="property"?"new-property":"new-vehicle");
          }
        } catch { errors.push(domain === "vehicle" ? "projet auto" : "projet immobilier"); }
      }
      for (const domain of ["vehicle", "property"] as const) {
        const input = evidence.projects?.[domain];
        if (!input || input.followingHistory === undefined) continue;
        try {
          const result = projectPriceNotices({ [domain]: { observations: input.observations, followingHistory: input.followingHistory } }, state.priceCursors ?? {}, now);
          state.priceCursors = result.state;
          ready.push(...result.ready);
          candidates.push(...result.candidates);
        } catch { errors.push(domain === "vehicle" ? "Vehicle price history" : "Property price history"); }
      }
      const aged=openClaimActions(evidence.invoices,now);
      if(aged){ready.push("open-claim");candidates.push(...aged);}
      state.monitoring = monitoring;
      state.decisions ??= {};
      const seen = new Set(state.seen), initial = new Set(state.initialized), current = new Map(candidates.map(c => [hash(c.key), c]));
      const pendingDeviceIds = state.devices.filter(d => d.enabled).map(d => d.id), hasDevice = pendingDeviceIds.length > 0;
      const enabled = (kind: NotificationEvent["kind"]) => kind === priceKind ? state.pricePushEnabled === true : state.preferences[kind];
      const pendingState = (c: Candidate, baseline: boolean): NotificationEvent["pushState"] =>
        !baseline && hasDevice && enabled(c.kind) && c.actionable === true && c.pushEligible === true ? "pending" : "handled";
      for (const event of state.events) {
        const candidate = current.get(event.id);
        if (candidate) {
          if (event.kind === priceKind) {
            event.active = candidate.sourceDate === event.sourceDate;
            continue;
          }
          const groupId = hash(candidate.groupKey ?? candidate.key), evidenceVersion = hash(candidate.evidenceKey ?? candidate.key);
          const legacy = !event.groupId ? state.decisions[event.id] : undefined;
          if (legacy?.evidenceVersion === event.id && !state.decisions[groupId]) state.decisions[groupId] = { ...legacy, evidenceVersion };
          if (event.evidenceVersion && event.evidenceVersion !== evidenceVersion) {
            // A material evidence change reopens attention; ordinary refresh timestamps never do.
            delete event.readAt; event.baseline = false; event.createdAt = now.toISOString();
            event.pushState = pendingState(candidate, false);
            event.pendingDeviceIds = event.pushState === "pending" ? [...pendingDeviceIds] : undefined;
          }
          Object.assign(event, { active: true, title: candidate.title, detail: candidate.detail, target: candidate.target,
            sourceDate: candidate.sourceDate, groupId, evidenceVersion, actionable: candidate.actionable,
            expiresAt: candidate.expiresAt, priority: candidate.priority });
          event.links = candidate.links;
          event.pushState ??= "handled"; // Upgrade never sends the historical backlog.
        // Collection reads can succeed independently. A different collector's status,
        // or this collector still running, cannot establish recovery of its old alert.
        } else if ((event.kind !== "collection" || evidence.collections?.some(c => ["idle", "up-to-date", "error", "login-required"].includes(c.state) && event.groupId === hash(`collection:${c.id}`)))
          && ready.includes(event.kind === priceKind ? (event.target.view === "vehicle" ? "vehicles" : "properties") : actionCategories.find(k=>k===event.kind) ?? (event.kind === "policy" ? "policy" : event.kind === "grocery" ? "groceries" : event.kind === "claim-deadline" ? "claim-deadlines" : event.kind === "collection" ? "collections" : ["reimbursement", "unmatched"].includes(event.kind) ? "invoices" : event.target.view === "mortgage" ? "mortgage" : event.target.view === "savings" ? "contracts" : "finance"))) {
          event.active = false;
          if (event.pushState === "pending") event.pushState = "expired";
        }
      }
      for (const c of candidates) {
        const id = hash(c.key);
        if (seen.has(id)) continue;
        seen.add(id);
        // Remember disabled discoveries silently so a later opt-in cannot replay a backlog.
        if (isActionCategory(c.kind) && !state.preferences[c.kind]) continue;
        const { projectAlert, key: _key, source, groupKey, evidenceKey, baselineGroup, pushEligible: _pushEligible, ...content } = c;
        const baseline = c.kind !== priceKind && !initial.has(source) || baselineGroup === "insurance-policy" && !state.insuranceDatesInitialized, groupId = hash(groupKey ?? c.key), evidenceVersion = hash(evidenceKey ?? c.key);
        state.events.push({ ...content, ...(!baseline && enabled(c.kind) && projectAlert ? {projectAlert} : {}), id, groupId, evidenceVersion,
          createdAt: now.toISOString(), baseline, active: true, pushState: pendingState(c, baseline),
          ...(pendingState(c, baseline) === "pending" ? { pendingDeviceIds: [...pendingDeviceIds] } : {}) });
      }
      state.seen = [...seen];
      // New categories have their own retention and cannot evict legacy history.
      state.events = this.retainedEvents(state.events);
      state.initialized = [...new Set([...state.initialized, ...ready.filter(source => !isPriceSource(source))])];
      if (ready.includes("contracts")) state.insuranceDatesInitialized = true;
      state.scannedAt = now.toISOString(); state.sourceErrors = [...errors];
      let actionSnapshot: OpportunityActionsSnapshot | undefined, actionReadFailed = false;
      if (this.opportunityActions) {
        try { actionSnapshot = await this.opportunityActions(); }
        catch { actionReadFailed = true; state.sourceErrors.push("home action tracking"); }
      }
      const insuranceRenewal = (candidate: Candidate) => candidate.source === "contracts" && candidate.kind === "deadline"
        && candidate.target.recordId && candidate.groupKey === `deadline:${candidate.target.recordId}:renewal`
        && evidence.contracts?.some(c => c.id === candidate.target.recordId && ["car-insurance", "home-insurance"].includes(c.category));
      const pending = state.events.filter(event => {
        if (event.pushState !== "pending") return false;
        if (!event.pendingDeviceIds?.length) { event.pushState = "handled"; return false; }
        const candidate = current.get(event.id);
        // A failed source read cannot resolve a card or allow an alert based on stale evidence.
        if (!candidate) return false;
        if (!event.active || event.readAt || !enabled(event.kind) || !candidate.pushEligible
          || !event.expiresAt || Date.parse(event.expiresAt) <= now.getTime()) { event.pushState = "expired"; return false; }
        if (insuranceRenewal(candidate)) {
          // Read the single durable Today decision, never mirror it into another write.
          // A failed read defers only these pushes; it neither closes nor loses the event.
          if (actionReadFailed) return false;
          const decision = actionSnapshot?.decisions[insuranceRenewalOpportunityId(candidate.target.recordId!)], context = decision?.context;
          if (decision && context?.kind === "insurance-renewal" && context.recordId === candidate.target.recordId && context.dueDate === candidate.evidenceKey) {
            if (decision.state === "resolved" || decision.state === "dismissed"
              || decision.state === "snoozed" && Date.parse(decision.snoozedUntil!) > now.getTime()) return false;
          }
        }
        const decision = this.decision(state, event);
        if (decision?.state === "resolved" || decision?.state === "dismissed") { event.pushState = "handled"; return false; }
        return !decision || decision.state !== "snoozed" || Date.parse(decision.snoozedUntil!) <= now.getTime();
      });
      const { config } = await this.pushConfiguration();
      const devices = config ? state.devices.filter(d => d.enabled && d.publicKey === config.publicKey && pending.some(event => event.pendingDeviceIds!.includes(d.id))) : [];
      const hour = vancouverHour(now);
      const canDeliver = hour >= notificationDeliveryPolicy.fromHour && hour < notificationDeliveryPolicy.untilHour
        && (!state.lastAutomaticPushAt || Date.parse(state.lastAutomaticPushAt) < now.getTime() && localDate(new Date(state.lastAutomaticPushAt)) !== localDate(now));
      if (config && devices.length && pending.length && canDeliver) {
        // A project notification opens one exact event. Leave other eligible project events pending within their original expiry.
        const ordered = pending.slice().sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)), event = ordered[0];
        const batch = event.projectAlert ? [event] : ordered.filter(item => !item.projectAlert);
        const recipients = devices.filter(device => batch.some(item => item.pendingDeviceIds!.includes(device.id)));
        for (const item of batch) item.pushState = "handled";
        state.lastAutomaticPushAt = now.toISOString();
        await this.save(state);
        await this.deliver(state, recipients, event.id, config, now, device => batch.find(item => item.pendingDeviceIds!.includes(device.id))!.id);
      } else await this.save(state);
      return this.expose(state);
    });
  }
  private async deliver(state: Stored, devices: Device[], eventId: string, config: VapidConfig, now: Date, eventForDevice?: (device: Device) => string) {
    if (!devices.length) return;
    for (const device of devices) device.lastDelivery = { at: now.toISOString(), outcome: "unconfirmed", eventId: eventForDevice?.(device) ?? eventId };
    await this.save(state);
    // Each transport has an eight-second bound; a slow device cannot block all others serially.
    await Promise.all(devices.map(async device => {
      let outcome: PushOutcome;
      try { outcome = await this.send(device.subscription, device.lastDelivery!.eventId, config); } catch { outcome = "unconfirmed"; }
      device.lastDelivery!.outcome = outcome;
      if (outcome === "expired") device.enabled = false;
    }));
    await this.save(state);
  }
  mutate(input: unknown, now = new Date()) {
    return this.serialize(async () => {
      const state = await this.load();
      const body = input as Record<string, unknown>;
      if (!body || typeof body !== "object" || body.expectedRevision !== state.revision) throw new NotificationConflict("Notifications changed. Refresh before trying again.");
      if (body.action === "preferences") {
        const submitted = body.preferences as NotificationPreferences;
        const value = submitted && { ...submitted };
        // An already-open older PWA may omit only the new categories; preserve their saved choices.
        for (const kind of ["policy", "grocery", "claim-deadline", ...actionCategories] as const) if (value && value[kind] === undefined) value[kind] = state.preferences[kind];
        if (!value || notificationKinds.some(k => typeof value[k] !== "boolean") || Object.keys(value).some(k => !notificationKinds.includes(k as typeof notificationKinds[number]))) throw new Error("Invalid preferences.");
        state.preferences = { ...value };
        for (const event of state.events) if (event.kind !== priceKind && event.pushState === "pending" && !value[event.kind]) event.pushState = "handled";
      } else if (body.action === "project-price-push") {
        if (Object.keys(body).some(k => !["expectedRevision", "action", "enabled"].includes(k)) || typeof body.enabled !== "boolean")
          throw new Error("Invalid followed-listing push preference.");
        state.pricePushEnabled = body.enabled;
        if (!body.enabled) for (const event of state.events) if (event.kind === priceKind && event.pushState === "pending") {
          event.pushState = "handled"; delete event.pendingDeviceIds;
        }
      } else if (["read", "undo-read", "snooze", "resolve", "dismiss", "restore"].includes(String(body.action))) {
        if (Object.keys(body).some(k => !["expectedRevision", "action", "id", "snoozedUntil"].includes(k)) || body.action !== "snooze" && body.snoozedUntil !== undefined || typeof body.id !== "string" || !idPattern.test(body.id)) throw new Error("Invalid notification.");
        const event = state.events.find(e => e.id === body.id);
        if (!event) throw new Error("This notification is no longer in the history.");
        if (body.action === "read") { event.readAt = now.toISOString(); event.pushState = "handled"; }
        else if (body.action === "undo-read") {
          if (!event.projectAlert || !event.readAt) throw new NotificationConflict("The alert has changed. Refresh before undoing.");
          delete event.readAt;
        } else {
          state.decisions ??= {};
          const group = event.groupId ?? event.id, evidenceVersion = event.evidenceVersion ?? event.id;
          if (!event.active && state.decisions[group] && state.decisions[group].evidenceVersion !== evidenceVersion || state.events.some(other => other.active && other.groupId === group && other.evidenceVersion !== evidenceVersion)) throw new NotificationConflict("The evidence changed. Open the current reminder before deciding.");
          if (body.action === "restore") {
            delete state.decisions[group]; event.pushState = "handled";
            // Explicitly surface one current policy baseline in-app. Never replay it through Push,
            // change another category's baseline or promote an expired historical decision.
            if (event.kind === "policy" && event.active && event.actionable === true
              && event.expiresAt && Date.parse(event.expiresAt) > now.getTime()) event.baseline = false;
          }
          else {
            if (!state.decisions[group] && Object.keys(state.decisions).length >= 5000) throw new Error("The decision limit was reached. Existing decisions are preserved.");
            if (body.action === "snooze" && (!timestamp(body.snoozedUntil) || Date.parse(body.snoozedUntil as string) <= now.getTime() || Date.parse(body.snoozedUntil as string) > now.getTime() + 90 * 86_400_000)) throw new Error("Choose a future date within the next 90 days.");
            state.decisions[group] = { evidenceVersion, at: now.toISOString(), state: body.action === "snooze" ? "snoozed" : body.action === "resolve" ? "resolved" : "dismissed", ...(body.action === "snooze" ? { snoozedUntil: new Date(body.snoozedUntil as string).toISOString() } : {}) };
            if (body.action !== "snooze") event.pushState = "handled";
          }
        }
      } else if (body.action === "enroll") {
        const config = await this.configuration();
        if (!config || body.publicKey !== config.publicKey) throw new Error("Web Push configuration is missing or changed. Refresh before registering.");
        if (body.permission !== "granted" || typeof body.label !== "string" || !body.label.trim() || body.label.length > 60) throw new Error("Confirm this device’s permission and name.");
        const subscription = validateSubscription(body.subscription), id = hash(subscription.endpoint);
        const previous = state.devices.find(d => d.id === id);
        if (!previous && state.devices.length >= 20) throw new Error("Remove a device before adding another.");
        state.devices = [...state.devices.filter(d => d.id !== id), { id, label: body.label.trim(), subscription, enabled: true, publicKey: config.publicKey, createdAt: previous?.createdAt ?? now.toISOString(), lastDelivery: previous?.lastDelivery }];
      } else if (["disable", "remove", "test", "receipt"].includes(String(body.action))) {
        const device = state.devices.find(d => d.id === body.id);
        if (!device) throw new Error("Device not found. Refresh the list.");
        if (body.action === "remove") state.devices = state.devices.filter(d => d.id !== device.id);
        if (body.action === "disable") device.enabled = false;
        if (body.action === "remove" || body.action === "disable") for (const event of state.events) {
          event.pendingDeviceIds = event.pendingDeviceIds?.filter(id => id !== device.id);
          if (event.pushState === "pending" && !event.pendingDeviceIds?.length) event.pushState = "handled";
        }
        if (body.action === "receipt") {
          if (!device.lastDelivery || device.lastDelivery.eventId !== body.eventId || device.lastDelivery.outcome !== "accepted") throw new Error("There is no accepted delivery to confirm.");
          device.lastDelivery.confirmedAt = new Date().toISOString();
        }
        if (body.action === "test") {
          const config = await this.configuration();
          if (!config || !device.enabled || device.publicKey !== config.publicKey) throw new Error("Enable this device before testing.");
          if (device.lastDelivery && Date.now() - Date.parse(device.lastDelivery.at) < 60_000) throw new Error("Wait one minute before testing again.");
          const id = hash(randomUUID());
          state.events.push({ id, kind: "collection", title: "Notification test", detail: "A paired device requested this test. Push service acceptance does not prove it arrived on the phone.", target: { view: "reimbursements" }, createdAt: new Date().toISOString(), active: true, baseline: false });
          state.events = this.retainedEvents(state.events);
          await this.deliver(state, [device], id, config, new Date());
        }
      } else throw new Error("Invalid notification action.");
      await this.save(state);
      return this.expose(state);
    });
  }
}
