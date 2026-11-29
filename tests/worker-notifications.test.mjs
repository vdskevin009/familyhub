import { insuranceRenewalOpportunityId } from "../apps/worker/dist/opportunity-actions.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { FinanceLibrary } from "../apps/worker/dist/finance-library.js";
import { SavingsLibrary } from "../apps/worker/dist/savings-library.js";
import { financeFixture } from "./finance-fixture.mjs";
import { contractEvidence } from "./notification-fixture.mjs";
import { projectEvidence } from "./actionable-notification-fixture.mjs";
test("paired notification HTTP API enforces authorization, bounds, conflicts and persistence without source mutations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "familyhub-notification-api-")), reservation = createServer();
  reservation.listen(0, "127.0.0.1"); await once(reservation, "listening"); const port = reservation.address().port; await new Promise(r => reservation.close(r));
  const finance = new FinanceLibrary(join(dir, "finances")); const imported = await finance.import({ bundle: financeFixture(), apply: true, expectedRevision: "empty" }); await finance.decide({ id: "groceries", expectedRevision: imported.state.revision, decision: { nature: "expense", category: "groceries", note: "Synthetic manual choice retained" } });
  const savings = new SavingsLibrary(join(dir, "savings", "household-contracts.json")); await savings.import({ contracts: [contractEvidence()], documents: [] });
  const financialBefore = await readFile(join(dir, "finances", "ledger.json")), contractsBefore = await readFile(join(dir, "savings", "household-contracts.json"));
  await writeFile(join(dir, "pairing-key.txt"), "synthetic-notification-key");
  let child, logs = ""; const headers = { "x-familyhub-key": "synthetic-notification-key", Origin: "https://vdskevin009.github.io", "Content-Type": "application/json" };
  const call = (path, init = {}) => fetch(`http://127.0.0.1:${port}${path}`, init), post = body => call("/notifications", { method: "POST", headers, body: JSON.stringify(body) });
  async function start() {
    const env = { ...process.env, FAMILYHUB_WORKER_PORT: String(port), FAMILYHUB_WORKER_DATA: dir, FAMILYHUB_WORKER_HOST: "127.0.0.1" }; delete env.FAMILYHUB_PUSH_PUBLIC_KEY; delete env.FAMILYHUB_PUSH_PRIVATE_KEY;
    child = spawn(process.execPath, ["apps/worker/dist/index.js"], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); child.stdout.on("data", d => logs += d); child.stderr.on("data", d => logs += d);
    for (let n = 0; n < 100; n++) { try { const r = await call("/notifications", { headers }); if (r.ok && (await r.json()).scannedAt) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
    throw Error("Synthetic notification worker failed: " + logs);
  }
  async function stop() { if (child) { const ended = once(child, "exit"); child.kill(); await ended; child = null; } }
  try {
    await start();
    for (const method of ["GET", "POST"]) { assert.equal((await call("/notifications", { method })).status, 401); assert.equal((await call("/notifications", { method, headers: { ...headers, Origin: "https://untrusted.invalid" } })).status, 403); }
    const read = await call("/notifications", { headers }); assert.equal(read.headers.get("cache-control"), "no-store"); let state = await read.json(); assert.equal(state.pushConfigured, false); assert.equal(state.publicKey, null);
    const priceRoute = "/notifications?actionAlerts=1&projectPrices=1";
    const get = async path => {
      const response = await call(path, { headers });
      assert.equal(response.status, 200, path);
      return response.json();
    };
    assert.ok((await get("/health")).capabilities.includes("project-price-notices-v1"));
    assert.equal((await get("/notifications?actionAlerts=1")).projectPricesSupported, undefined);
    assert.equal((await get(priceRoute)).projectPricesSupported, true);
    const revision = state.revision;
    let response = await post({ action: "preferences", expectedRevision: revision, preferences: { ...state.preferences, weekly: false } }); assert.equal(response.status, 200); state = await response.json();
    assert.equal((await post({ action: "preferences", expectedRevision: revision, preferences: state.preferences })).status, 409);
    assert.equal((await post({ action: "preferences", expectedRevision: state.revision, preferences: { weekly: true } })).status, 400);
    assert.equal((await post({ action: "enroll", expectedRevision: state.revision, permission: "granted", subscription: { endpoint: "http://127.0.0.1/private" } })).status, 400);
    assert.equal((await post({ action: "setup", expectedRevision: state.revision })).status, 400);
    assert.equal((await call("/notifications/unexpected", { headers })).status, 404);
    const oversized = await post({ action: "preferences", expectedRevision: state.revision, padding: "x".repeat(13000) }); assert.ok([400, 413].includes(oversized.status));
    for (const method of ["GET", "POST"]) {
      assert.equal((await call("/opportunity-actions", { method })).status, 401);
      assert.equal((await call("/opportunity-actions", { method, headers: { ...headers, Origin: "https://untrusted.invalid" } })).status, 403);
    }
    const opportunityResponse = await call("/opportunity-actions", { headers });
    assert.equal(opportunityResponse.headers.get("cache-control"), "no-store");
    let actions = await opportunityResponse.json(); assert.equal(actions.revision, "empty");
    assert.equal((await readdir(dir)).includes("opportunities"), false, "empty GET must not create storage");
    const decide = body => call("/opportunity-actions", { method: "POST", headers, body: JSON.stringify(body) });
    const decision = { action: "resolve", opportunityId: "claim:synthetic", evidenceVersion: "v1-synthetic", expectedRevision: actions.revision };
    let decided = await decide(decision); assert.equal(decided.status, 200); actions = await decided.json();
    assert.equal(actions.totals.resolved, 1); assert.equal(actions.decisions["claim:synthetic"].state, "resolved");
    assert.equal((await decide(decision)).status, 409);
    assert.equal((await decide({ ...decision, expectedRevision: actions.revision, amount: 100 })).status, 400);
    assert.ok([400, 413].includes((await decide({ ...decision, padding: "x".repeat(5000) })).status));

    const context = { kind: "insurance-renewal", recordId: "synthetic-policy", dueDate: "2026-11-20" };
    const insuranceDecision = { action: "snooze", opportunityId: insuranceRenewalOpportunityId(context.recordId), evidenceVersion: "v1-policy", context,
      snoozedUntil: new Date(Date.now() + 7 * 86_400_000).toISOString(), expectedRevision: actions.revision };
    decided = await decide(insuranceDecision); assert.equal(decided.status, 200); actions = await decided.json();
    assert.deepEqual(actions.decisions[insuranceDecision.opportunityId].context, context);
    assert.equal((await decide({ ...insuranceDecision, expectedRevision: actions.revision, context: { ...context, dueDate: "2026-02-30" } })).status, 400);
    await stop(); await start(); const persistedActions = await (await call("/opportunity-actions", { headers })).json(); assert.deepEqual(persistedActions, actions); const after = await (await call("/notifications", { headers })).json(); assert.equal(after.preferences.weekly, false); assert.deepEqual(after.events.map(e => e.id), state.events.map(e => e.id));
    assert.deepEqual(await readFile(join(dir, "finances", "ledger.json")), financialBefore); assert.deepEqual(await readFile(join(dir, "savings", "household-contracts.json")), contractsBefore);
    assert.equal((await readdir(dir)).includes("notifications-vapid.private.json"), false); assert.equal(logs.includes("synthetic-notification-key"), false);
    const domains = ["vehicle", "property"];
    const prices = { vehicle: [29000, 27500], property: [1510000, 1490000] };
    async function projectPost(path, body) {
      const result = await call(path, { method: "POST", headers, body: JSON.stringify(body) });
      assert.equal(result.status, 200, path);
      return result.json();
    }
    const now = new Date();
    for (const domain of domains) {
      const old = projectEvidence(domain, prices[domain][0], new Date(+now - 60000).toISOString()).observations[0];
      await projectPost(`/${domain}-project/observations`, old);
      await projectPost(`/${domain}-project/following`, {
        requestId: "synthetic-follow-" + domain, listingId: old.listingId, followed: true, expectedRevision: 0
      });
    }
    async function nextScan() {
      const previous = (await get(priceRoute)).scannedAt;
      await stop(); await start();
      for (let n = 0; n < 100; n++) {
        const next = await get(priceRoute);
        if (next.scannedAt && next.scannedAt !== previous) return next;
        await new Promise(r => setTimeout(r, 100));
      }
      throw Error("Synthetic startup scan did not finish");
    }
    assert.ok((await nextScan()).events.every(event => event.kind !== "project-price"));
    for (const domain of domains) {
      const changed = projectEvidence(domain, prices[domain][1], new Date().toISOString()).observations[0];
      await projectPost(`/${domain}-project/observations`, changed);
    }
    const notified = await nextScan();
    const priceEvents = notified.events.filter(e => e.kind === "project-price");
    assert.equal(priceEvents.length, 2);
    for (const domain of domains) {
      const notice = priceEvents.find(e => e.target.view === domain);
      const listing = (await get(`/${domain}-project`)).cards.find(c => c.listingId === notice.target.recordId);
      assert.ok(listing?.followed);
      assert.equal(notice.links.length, 2);
      assert.equal(notice.pushState, "handled");
    }
    assert.ok((await get("/notifications?actionAlerts=1")).events.every(e => e.kind !== "project-price"));
    const marked = await projectPost(priceRoute, { action: "read", id: priceEvents[0].id, expectedRevision: notified.revision });
    assert.ok(marked.projectPricesSupported && marked.events.find(e => e.id === priceEvents[0].id).readAt);
    assert.deepEqual((await nextScan()).events.filter(e => e.kind === "project-price").map(e => e.id), priceEvents.map(e => e.id));
  } finally { await stop(); await rm(dir, { recursive: true, force: true }); }
});
