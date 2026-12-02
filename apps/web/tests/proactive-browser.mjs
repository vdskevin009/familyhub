import { verifyTodaySnooze } from "./today-snooze-browser.mjs";
/** Built app, synthetic private API, disposable browser contexts. No real service or household data. */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { OpportunityActions } from "../../worker/dist/opportunity-actions.js";
import { emptyMortgage } from "../../worker/dist/mortgage-model.js";
import { emptyPlan } from "../../worker/dist/grocery-planning.js";
import { newContract } from "../../worker/dist/savings-model.js";
import { prepareClaim } from "../../worker/dist/claim-preparation.js";
import { contributionRingFixture } from "./contribution-ring-fixtures.mjs";
import { addPreparableClaim } from "./fixtures/preparable-claim.mjs";

const root = resolve("apps/web/dist"), output = resolve("artifacts/proactive");
const temporary = await mkdtemp(join(tmpdir(), "familyhub-proactive-test-"));
const household = JSON.parse(await readFile("apps/web/tests/fixtures/household.json", "utf8"));
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname.replace(/^\/familyhub/, "");
  const file = resolve(root, "." + (pathname.endsWith("/") ? pathname + "index.html" : pathname));
  if (file !== root && !file.startsWith(root + sep)) return response.writeHead(403).end();
  try {
    response.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" })[extname(file)] || "text/plain");
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/familyhub/";
const activeActionRegions = ":is(.today-priorities, .today-additional-actions)";
const activeCards = activeActionRegions + " .opportunity-card";
const apiOrigin = "https://opportunity-fixture.invalid";
let browser, diagnostic;
const allErrors = [], external = [], mutations = [], metrics = [];

async function noOverflow(page, label) {
  const size = await page.evaluate(() => ({ actual: innerWidth, client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  assert.ok(size.scroll <= size.client + 1, label + " horizontal overflow: " + JSON.stringify(size));
}
async function waitReady(page) {
  await page.getByRole("heading", { name: "Today", exact: true }).waitFor();
  await page.locator(".today-source-status").filter({ hasText: "7 sources reachable" }).waitFor();
  await page.waitForFunction(selector => document.querySelectorAll(selector).length >= 3, activeCards);
}
async function setup(width, paired = true, scenario = "") {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const snapshot = structuredClone(household.snapshot); snapshot.lastSuccess = new Date().toISOString();
  snapshot.items[0].Healthcare = { ...snapshot.items[0].Healthcare, ServiceType: "Physiotherapy - 30 Min Follow Up Visit (30 minutes)" };
  snapshot.reconciliations[0].ServiceType = snapshot.items[0].Healthcare.ServiceType;
  addPreparableClaim(snapshot);
  const actions = new OpportunityActions(join(temporary, String(width) + (paired ? "-paired" : "-unpaired") + scenario + ".json"));
  const today = new Date().toISOString().slice(0, 10);
  const contract = { ...newContract("home-insurance", "synthetic-home"), name: "Synthetic home policy", provider: "Synthetic insurer", renewal: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10), updatedAt: new Date().toISOString() };
  contract.insuranceReference = { schema: 1, updatedAt: today, sources: [{ id: "synthetic-policy-source", kind: "document", reference: "synthetic-only", title: "Synthetic policy", date: today, scope: "original", verification: "locally-read" }], records: [{ id: "synthetic-policy", kind: "policy", title: "Synthetic policy", provider: "Synthetic", status: "documented", effectiveFrom: "2020-01-01", effectiveTo: contract.renewal, requestedOn: null, receivedOn: null, validUntil: null, quotedAnnualPremium: null, comparison: "partial", assumptions: [], differences: [], limitations: [], sourceIds: ["synthetic-policy-source"], facts: [], supersedes: null }] };
  const contracts = { schema: 1, records: [{ contract, revision: "synthetic-contract-revision" }], documents: [] };
  const plan = { ...emptyPlan(), revision: "synthetic-plan", items: [{ id: "synthetic-oats", name: "Synthetic oats", quantity: 1, size: 1, unit: "kg", preference: "", substitutions: false, active: true, origin: "synthetic" }] };
  const state = { failed: false, rejectNext: false, snapshot, lifecycleRequests: [], previews: [], previewFailed: false, legacyPreview: false, previewGate: null, actionReadGate: null, blockFinancesChunk: false, blockedChunks: 0 };
  await context.addInitScript(({ paired, endpoint, stale }) => {
    if (sessionStorage.getItem("synthetic-proactive-initialized")) return;
    sessionStorage.setItem("synthetic-proactive-initialized", "1");
    if (paired) localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: endpoint, ApiKey: "synthetic-only" }));
    localStorage.setItem("familyhub.reimbursements.v1", JSON.stringify(stale));
  }, { paired, endpoint: apiOrigin, stale: { ...household.state, Reconciliations: [{ ...household.snapshot.reconciliations[0], Provider: "LOCAL_ONLY_STALE_CARD", PotentialRemaining: 999999 }] } });
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === new URL(base).origin) {
      if (state.blockFinancesChunk && /\/FinancesView-[^/]+\.js$/.test(url.pathname)) { state.blockedChunks++; return route.abort("internetdisconnected"); }
      return route.continue();
    }
    if (url.origin !== apiOrigin) { external.push(url.origin); return route.abort(); }
    const reply = (body, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "Access-Control-Allow-Origin": new URL(base).origin, "Access-Control-Allow-Headers": "content-type,x-familyhub-key" }, body: JSON.stringify(body) });
    if (request.method() === "OPTIONS") return reply({});
    if (request.method() !== "GET" && !(url.pathname === "/claim-preparation/preview" && request.method() === "POST")) {
      mutations.push(url.pathname);
      assert.equal(url.pathname, "/opportunity-actions", "Only explicit opportunity lifecycle writes are allowed");
    }
    if (url.pathname === "/claim-preparation/preview" && request.method() === "POST") {
      const body = request.postDataJSON(); state.previews.push(body);
      if (state.previewGate) await state.previewGate;
      if (state.previewFailed) return reply({ error: "SYNTHETIC_PRIVATE_ERROR_MUST_NOT_LEAK" }, 503);
      try { const p = prepareClaim(body.expenseId, body.insurer, state.snapshot.items, state.snapshot.reconciliations); if (state.legacyPreview) { delete p.readiness; delete p.originalAmountEvidence; } return reply(p); }
      catch { return reply({ error: "Synthetic preview unavailable" }, 400); }
    }
    if (url.pathname === "/opportunity-actions") {
      if (request.method() === "GET") {
        if (state.actionReadGate) await state.actionReadGate;
        return reply(await actions.read());
      }
      state.lifecycleRequests.push(request.postDataJSON());
      if (state.rejectNext) { state.rejectNext = false; return reply({ error: "Synthetic revision conflict" }, 409); }
      try { return reply(await actions.mutate(request.postDataJSON())); } catch (error) { return reply({ error: error.message }, 409); }
    }
    if (url.pathname === "/contributions/progress") return reply(contributionRingFixture("ready"));
    if (url.pathname === "/invoices") return reply(state.snapshot);
    if (url.pathname === "/savings/contracts") return reply(contracts);
    if (url.pathname === "/savings/research") return reply({ jobs: [], schedule: null, daily: null });
    if (url.pathname === "/finances") return reply({ schema: 1, revision: "synthetic-finance", data: null, decisions: {}, imports: [], decisionHistory: [] });
    if (url.pathname === "/groceries/planning") return reply(plan);
    if (url.pathname === "/groceries") return reply({ schema: 1, revision: "synthetic-purchases", records: [] });
    if (url.pathname === "/mortgage") return state.failed ? reply({ error: "Synthetic unavailable" }, 503) : reply(emptyMortgage());
    if (url.pathname === "/health") return reply({ status: "ok", version: "2.27.0", capabilities: [] });
    if (url.pathname === "/notifications") return reply({ schema: 1, revision: "synthetic-notifications", events: [], preferences: {}, devices: [], sourceErrors: [], scannedAt: null, pushConfigured: false, publicKey: null });
    if (/^\/invoices\/(bluecross|desjardins)$/.test(url.pathname)) return reply({ state: "idle", configured: false });
    if (/^\/portal-reconnect\//.test(url.pathname)) return reply({ state: "idle" });
    return reply({}, 404);
  });
  const page = await context.newPage(); page.setDefaultTimeout(15000); page.on("pageerror", error => allErrors.push(error.message)); diagnostic = page;
  return { page, context, actions, state, contract };
}

try {
  await verifyTodaySnooze();
  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ headless: true, channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || undefined });
  for (const width of [320, 360, 384, 390, 412, 1280]) {
    const { page, context, actions, state, contract } = await setup(width);
    await page.goto(base); await waitReady(page);
    assert.equal(await page.locator(".bottom-nav button").count(), 5);
    const nav = page.locator(".bottom-nav:visible, .app-rail nav:visible");
    assert.equal(await nav.locator('button[aria-current="page"]' ).getAttribute("aria-label") ?? await nav.locator('button[aria-current="page"]' ).innerText(), "Today");
    assert.ok(await page.locator(activeCards).count() > 3, "All actions are shown without expansion");
    assert.equal(await page.getByText("LOCAL_ONLY_STALE_CARD", { exact: false }).count(), 0);
    assert.equal(await page.locator(".source-indicators .source-dot.ready").count(), 7, "Source bars show availability only, beside the explicit source label");
    const leadingAction = page.locator(activeCards).first();
    const summaryOrder = await page.evaluate(() => ({
      goals: document.querySelector(".today-goals").getBoundingClientRect().bottom,
      action: document.querySelector(".today-priorities .opportunity-card").getBoundingClientRect().bottom,
      weekly: document.querySelector(".today-weekly-slot").getBoundingClientRect().top,
      weeklyEnd: document.querySelector(".today-weekly-slot").getBoundingClientRect().bottom,
      more: document.querySelector(".today-additional-actions").getBoundingClientRect().top,
      summary: document.querySelector(".today-benefits")
    }));
    assert.ok(summaryOrder.goals <= summaryOrder.weekly && summaryOrder.weeklyEnd <= summaryOrder.more, "Weekly spending follows contribution goals, before the other actions");
    assert.equal(summaryOrder.summary, null, "Secondary money summary stays out of the Today overview");
    assert.equal(await leadingAction.locator(".opportunity-icon svg").count(), 1);
    assert.equal((await actions.read()).history.length, 0, "Viewing the home does not mutate decisions");
    await noOverflow(page, "Today " + width);
    const controls = await page.locator(".today-view button:visible, .today-view a.button:visible").evaluateAll(elements => elements.map(element => ({ text: element.textContent, width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })));
    assert.deepEqual(controls.filter(control => control.width < 47.9 || control.height < 47.9), [], "Today controls have 48px touch areas");

    await page.locator(".today-source-status").click();
    assert.equal(await page.getByRole("dialog", {name:"Source status"}).locator(".benefit-tile").count(), 3);
    await page.locator(".benefit-tile").nth(1).getByText("No estimate", { exact: true }).waitFor();
    await page.locator(".benefit-tile").nth(2).getByText("Not measured", { exact: true }).click();
    const amounts = page.getByRole("dialog", { name: "Understanding the amounts", exact: true }); await amounts.waitFor();
    await amounts.getByText(/Reading, hiding or resolving a card does not prove savings/).waitFor();
    await noOverflow(page, "Amounts " + width); await page.keyboard.press("Escape");

    assert.equal(await page.locator(activeCards).count(), Number(await page.locator(".today-action-count").innerText()), "Every active action has its own visible card");
    assert.ok(await page.locator(".today-action-list .opportunity-card").first().evaluate(card => getComputedStyle(card).borderRadius !== "0px"), "Additional actions retain card surfaces");
    const claimCard = page.locator(activeCards).filter({ has: page.locator('a[href*="view=reimbursements"]') }).first();
    const claimHref = await claimCard.getByRole("link").getAttribute("href");
    const claimId = new URL(claimHref, base).searchParams.get("record");
    assert.ok(state.snapshot.reconciliations.some(record => record.Id === claimId), "The exact target is an authoritative case");
    await claimCard.getByRole("link").click();
    await page.getByRole("heading", { name: "Reimbursement", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("record"), claimId);
    await page.getByText("Filters saved", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "Evidence and next action", exact: true }).waitFor();
    await page.locator(".claim-dossier-facts").waitFor();
    assert.equal(await page.locator(".claim-scope-summary:visible, .workspace-controls:visible").count(), 0, "Direct dossier does not show another person's totals or filters");
    assert.ok(state.previews.length > 0, "Dossier uses the existing read-only preview");
    await noOverflow(page, "Dossier " + width);
    await page.screenshot({ path: join(output, "dossier-" + width + ".png"), fullPage: true });
    await page.goBack(); await waitReady(page);

    // Persisted lifecycle survives a full page reload; failed writes never disappear optimistically.
    const target = page.locator(activeCards).first();
    const targetHref = await target.getByRole("link").getAttribute("href");
    const targetUrl = new URL(targetHref, base);
    assert.equal(targetUrl.searchParams.get("view"), "savings");
    assert.equal(targetUrl.searchParams.get("record"), contract.id, "Lifecycle exercises the exact insurance renewal, not an unrelated card");
    const renewalContext = { kind: "insurance-renewal", recordId: contract.id, dueDate: contract.renewal };
    await target.getByRole("button", { name: /^Sources and options/ }).click();
    let dialog = page.locator("dialog[open]");
    await dialog.getByRole("button", { name: "Snooze for 7 days", exact: true }).click();
    await page.getByText(/Snoozed for 7 days/).waitFor();
    const snoozed = Object.values((await actions.read()).decisions);
    assert.equal(snoozed.length, 1); assert.equal(snoozed[0].state, "snoozed");
    assert.deepEqual(state.lifecycleRequests.at(-1).context, renewalContext, "Renewal context is sent with the single lifecycle mutation");
    assert.deepEqual(snoozed[0].context, renewalContext, "Renewal notification context is persisted with the home decision");
    if (width === 320) {
      let releaseActions;
      state.actionReadGate = new Promise(done => { releaseActions = done; });
      try {
        await page.reload();
        await page.locator(".today-source-status").click();
        await page.waitForFunction(() => [...document.querySelectorAll(".today-source-list .opportunity-status")].filter(element => element.textContent === "Reachable").length === 7);
        assert.equal(await page.locator(".today-priorities").getAttribute("aria-busy"), "true");
        assert.equal(await page.locator(activeCards).count(), 0, "A pending decision read must not flash a previously snoozed card");
        await page.keyboard.press("Escape");
      } finally { releaseActions(); state.actionReadGate = null; }
      await waitReady(page);
    } else { await page.reload(); await waitReady(page); }
    assert.deepEqual(Object.values((await actions.read()).decisions)[0].context, renewalContext);

    assert.equal(await page.locator(activeActionRegions).locator("a").evaluateAll((elements, href) => elements.filter(element => element.getAttribute("href") === href).length, targetHref), 0);
    await page.getByRole("button", { name: /^Managed items/ }).click();
    await page.locator(".opportunity-managed").getByRole("button", { name: /^Sources and options/ }).click();
    dialog = page.locator("dialog[open]");
    await dialog.getByRole("button", { name: "Restore to my actions", exact: true }).click();
    await page.getByText("Restored to your actions.", { exact: true }).waitFor();
    assert.equal(state.lifecycleRequests.at(-1).action, "restore");
    assert.deepEqual(state.lifecycleRequests.at(-1).context, renewalContext);
    assert.equal(Object.keys((await actions.read()).decisions).length, 0);
    await page.reload(); await waitReady(page);
    assert.equal(await page.locator(activeActionRegions).locator("a").evaluateAll((elements, href) => elements.filter(element => element.getAttribute("href") === href).length, targetHref), 1, "Restored renewal reappears after reload");
    assert.equal(Object.keys((await actions.read()).decisions).length, 0, "Restoration survives a fresh worker-state read");

    if (width === 384) {
      await page.locator(activeCards).first().getByRole("button", { name: /^Sources and options/ }).click();
      state.rejectNext = true;
      await page.locator("dialog[open]").getByRole("button", { name: "Hide this item", exact: true }).click();
      await page.locator("dialog[open]").getByText(/The list changed on another device/).waitFor();
      assert.equal(Object.keys((await actions.read()).decisions).length, 0);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Refresh priorities", exact: true }).click(); await waitReady(page);

      await page.locator(activeCards).first().getByRole("button", { name: /^Sources and options/ }).click();
      await page.locator("dialog[open]").getByText("Marking this as handled does not confirm savings or a submission.", { exact: true }).waitFor();
      await page.locator("dialog[open]").getByRole("button", { name: "Mark as handled", exact: true }).click();
      await page.getByText(/Marked as handled/).waitFor();
      assert.equal(state.lifecycleRequests.at(-1).action, "resolve");
      assert.deepEqual(state.lifecycleRequests.at(-1).context, renewalContext);
      const resolved = Object.values((await actions.read()).decisions);
      assert.equal(resolved.length, 1); assert.equal(resolved[0].state, "resolved");
      assert.deepEqual(resolved[0].context, renewalContext);
      await page.reload(); await waitReady(page);
      assert.equal(await page.locator(activeActionRegions).locator("a").evaluateAll((elements, href) => elements.filter(element => element.getAttribute("href") === href).length, targetHref), 0, "Treated renewal stays managed after reload");
      await page.locator(".today-source-status").click();
      await page.locator(".benefit-tile").nth(2).getByText("Not measured", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /^Managed items/ }).click();
      await page.locator(".opportunity-managed").getByRole("button", { name: /^Sources and options/ }).click();
      await page.locator("dialog[open]").getByRole("button", { name: "Restore to my actions", exact: true }).click();
      await page.getByText("Restored to your actions.", { exact: true }).waitFor();
      assert.equal(state.lifecycleRequests.at(-1).action, "restore");
      assert.deepEqual(state.lifecycleRequests.at(-1).context, renewalContext);
      await page.reload(); await waitReady(page);
      assert.equal(Object.keys((await actions.read()).decisions).length, 0);
      assert.equal(await page.locator(activeActionRegions).locator("a").evaluateAll((elements, href) => elements.filter(element => element.getAttribute("href") === href).length, targetHref), 1);

      state.failed = true;
      await page.getByRole("button", { name: "Refresh priorities", exact: true }).click();
      await page.locator(".today-source-status").filter({ hasText: "1 source to review" }).waitFor();
      await page.getByRole("heading", { name: "Sources need refreshing", exact: true }).waitFor();
      await page.locator(".today-source-status").click();
      await page.locator("dialog[open]").getByRole("heading", { name: "Mortgage", exact: true }).waitFor();
      await noOverflow(page, "Partial sources"); await page.keyboard.press("Escape");
      state.failed = false; state.snapshot.lastSuccess = "2000-01-01T12:00:00Z";
      await page.getByRole("button", { name: "Refresh priorities", exact: true }).click(); await waitReady(page);
      await page.locator(".today-source-status").click();
      await page.locator(".recovery-tile").getByText("Needs review", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.locator('.opportunity-card[data-domain="claims"] .opportunity-evidence-state').getByText("Older data", { exact: true }).first().waitFor();
      await context.setOffline(true);
      await page.getByText("Connection interrupted", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Refresh priorities", exact: true }).isDisabled(), true);
      await noOverflow(page, "Offline"); await context.setOffline(false);
      state.snapshot.lastSuccess = new Date().toISOString();
    }

    await nav.getByRole("button", {name:"Finances",exact:true}).click();
    assert.equal(new URL(page.url()).searchParams.get("view"),"finances");
    assert.equal(await nav.getByRole("button", {name:"Finances",exact:true}).getAttribute("aria-current"),"page");
    await page.locator('.finance-tabs button[aria-current="page"]').waitFor();
    assert.equal(await page.locator('.finance-tabs button[aria-current="page"]').innerText(),"Accounts");
    // Former primary and secondary sections remain reachable through Plus.
    for (const [label, route] of [["Recurring expenses", "savings"], ["Mortgage", "mortgage"], ["Documents", "documents"], ["Notifications", "notifications"], ["Important mail", "inbox"], ["Planner", "plan"], ["Money · local tools", "money"], ["Settings and tools", "more"]]) {
      await nav.getByRole("button", { name: "More", exact: true }).click();
      await page.locator(".other-link").filter({ hasText: label }).click();
      assert.equal(new URL(page.url()).searchParams.get("view"), route);
      await page.locator("main h1").first().waitFor();
      assert.equal(await nav.getByRole("button", { name: route === "mortgage" ? "Projects" : "More", exact: true }).getAttribute("aria-current"), "page");
      assert.equal(await nav.locator('button[aria-current="page"]').count(), 1, "Every deep section has exactly one primary destination");
      if (route === "documents") for (const [name, source] of [["Invoices", "invoices"], ["Desjardins", "desjardins"], ["Blue Cross", "blue-cross"]]) {
        await page.getByRole("navigation", { name: "Document sources", exact: true }).getByRole("button", { name, exact: true }).click();
        assert.equal(new URL(page.url()).searchParams.get("view"), source);
      }
    }
    await page.goto(base + "?view=groceries&tab=compare");
    const purchaseTabs = page.getByRole("navigation", { name: "Grocery tools", exact: true });
    const purchasesTab = purchaseTabs.getByRole("button", { name: "Purchases", exact: true });
    await purchasesTab.waitFor();
    assert.equal(await purchasesTab.getAttribute("aria-current"), "page");
    assert.equal(await purchaseTabs.getByRole("button").count(), 1);
    assert.equal(new URL(page.url()).searchParams.get("view"), "groceries");
    assert.equal(new URL(page.url()).searchParams.get("tab"), "tickets");
    assert.equal(await page.getByRole("navigation", { name: "Grocery management", exact: true }).count(), 0);
    await noOverflow(page, "Grocery deep link " + width);
    await page.goto(base); await waitReady(page);
    await page.screenshot({ path: join(output, "today-" + width + ".png"), fullPage: true });
    metrics.push({ width, defaultToday: true, fiveTabs: true, overflow: false, persistence: true, deepLinks: true });
    await context.close();
  }
  // Waiting work, selected-person context and read-only preview errors are independent of preparation.
  {
    const { page, context, state, contract } = await setup(384, true, "-dossier-follow-up");
    contract.renewal = new Date(Date.now() + 56 * 86_400_000).toISOString().slice(0, 10);
    contract.insuranceReference.records[0].effectiveTo = contract.renewal;
    contract.insuranceReference.records.push({ ...contract.insuranceReference.records[0], id: "synthetic-request", kind: "quote-request", status: "awaiting_quote", effectiveFrom: null, effectiveTo: null, requestedOn: new Date().toISOString().slice(0, 10) });
    const ledgerBefore = JSON.stringify(state.snapshot);
    await page.goto(base); await waitReady(page);
    const first = page.locator(activeCards).first();
    assert.equal(new URL(await first.getByRole("link").getAttribute("href"), base).searchParams.get("view"), "reimbursements");
    await page.getByRole("heading", { name: "In progress", exact: true }).waitFor();
    assert.equal(await page.locator(".today-follow-up").count(), 1);
    assert.equal(await page.locator(".today-benefits:visible").count(), 0, "The follow-up overview also keeps secondary totals out of the action list");
    const nav = page.locator(".bottom-nav:visible, .app-rail nav:visible");
    await nav.getByRole("button", { name: "Reimbursements", exact: true }).click();
    await page.getByRole("heading", { name: "Claims", exact: true, level: 1 }).waitFor();
    const familyMember = page.getByRole("combobox", { name: "Family member", exact: true });
    await familyMember.selectOption("Jasmine");
    const filterButton = page.getByRole("button", { name: /^Filters/ });
    const claimsFilters = page.getByRole("dialog", { name: "Filter claims", exact: true });
    await filterButton.click();
    await claimsFilters.getByRole("button", { name: /^Closed/ }).click();
    await claimsFilters.getByRole("button", { name: /^Show \d+ claims$/ }).click();
    await nav.getByRole("button", { name: "Today", exact: true }).click(); await waitReady(page);
    await page.locator(activeCards).filter({ has: page.locator('a[href*="view=reimbursements"]') }).first().getByRole("link").click();
    await page.locator(".claim-dossier-facts").waitFor();
    assert.equal(await page.getByRole("combobox", { name: "Family member", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Back to list", exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("record"), null);
    assert.equal(await familyMember.inputValue(), "Jasmine");
    await filterButton.click();
    assert.equal(await claimsFilters.getByRole("button", { name: /^Closed/ }).getAttribute("aria-pressed"), "true");
    await page.keyboard.press("Escape");
    await claimsFilters.waitFor({ state: "hidden" });
    state.previewFailed = true;
    await page.goto(base + "?view=reimbursements&record=" + encodeURIComponent(state.snapshot.reconciliations[0].Id));
    await page.getByText("The PC could not refresh this claim.", { exact: false }).waitFor();
    assert.equal(await page.locator(".claim-dossier-facts").count(), 0);
    assert.equal(await page.getByText("SYNTHETIC_PRIVATE_ERROR_MUST_NOT_LEAK", { exact: false }).count(), 0);
    state.previewFailed = false;
    state.legacyPreview = true;
    await page.getByRole("button", { name: "Refresh evidence", exact: true }).click();
    await page.locator(".claim-dossier-facts").waitFor();
    await page.locator(".claim-dossier-checks summary").click();
    await page.getByText(/Gross amount evidence is not confirmed in this preview/).waitFor();
    assert.equal(JSON.stringify(state.snapshot), ledgerBefore, "Readiness does not alter financial/manual source records");
    await noOverflow(page, "Dossier safe retry and saved scope");
    let releasePreview;
    state.previewGate = new Promise(done => { releasePreview = done; });
    const callsBefore = state.previews.length;
    try {
      await page.goto(base + "?view=reimbursements&record=" + encodeURIComponent(state.snapshot.reconciliations[0].Id));
      await page.getByRole("heading", { name: "Evidence and next action", exact: true }).waitFor();
      for (let i = 0; i < 100 && state.previews.length <= callsBefore; i++) await new Promise(done => setTimeout(done, 20));
      assert.ok(state.previews.length > callsBefore);
      await page.locator(".bottom-nav:visible, .app-rail nav:visible").getByRole("button", { name: "Today", exact: true }).click();
      await waitReady(page);
    } finally { releasePreview(); state.previewGate = null; }
    assert.equal(await page.locator(".claim-dossier").count(), 0, "A delayed preview cannot restore a dossier after leaving it");
    await context.close();
  }
  // A missing lazy section leaves the navigation usable; retry reloads the same route without clearing saved data.
  {
    const { page, context, state } = await setup(360);
    await page.goto(base); await waitReady(page);
    const saved = await page.evaluate(() => ({ records: localStorage.getItem("familyhub.reimbursements.v1"), pairing: localStorage.getItem("familyhub.worker.v1") }));
    state.blockFinancesChunk = true;
    const nav = page.locator(".bottom-nav:visible, .app-rail nav:visible");
    await nav.getByRole("button", { name: "More", exact: true }).click();
    await page.locator(".bottom-nav:visible, .app-rail nav:visible").getByRole("button", {name:"Finances",exact:true}).click();
    await page.getByRole("heading", { name: "Section unavailable", exact: true }).waitFor();
    assert.ok(state.blockedChunks >= 1, "The synthetic request failure must reach the unloaded Finances chunk");
    assert.equal(await nav.getByRole("button").count(), 5);
    assert.equal(new URL(page.url()).searchParams.get("view"), "finances");
    await noOverflow(page, "Unloaded section failure");
    const retryBox = await page.getByRole("button", { name: "Try again", exact: true }).boundingBox();
    assert.ok(retryBox.width >= 48 && retryBox.height >= 48);
    await nav.getByRole("button", { name: "Today", exact: true }).click(); await waitReady(page);
    await nav.getByRole("button", { name: "More", exact: true }).click();
    await page.locator(".bottom-nav:visible, .app-rail nav:visible").getByRole("button", {name:"Finances",exact:true}).click();
    await page.getByRole("heading", { name: "Section unavailable", exact: true }).waitFor();
    await page.getByRole("button", { name: "Back to Today", exact: true }).click(); await waitReady(page);
    await nav.getByRole("button", { name: "More", exact: true }).click();
    await page.locator(".bottom-nav:visible, .app-rail nav:visible").getByRole("button", {name:"Finances",exact:true}).click();
    await page.getByRole("heading", { name: "Section unavailable", exact: true }).waitFor();
    state.blockFinancesChunk = false;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await page.getByRole("heading", { name: "Finances", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "finances", "Retry preserves the requested section");
    assert.deepEqual(await page.evaluate(() => ({ records: localStorage.getItem("familyhub.reimbursements.v1"), pairing: localStorage.getItem("familyhub.worker.v1") })), saved, "Section recovery does not clear private records or worker pairing");
    await noOverflow(page, "Recovered Finances section");
    await context.close();
  }
  const { page, context } = await setup(360, false);
  await page.goto(base);
  await page.getByRole("heading", { name: "Find your priorities", exact: true }).waitFor();
  assert.equal(await page.locator(".benefit-tile").count(), 0);
  await page.getByRole("button", { name: "Open settings", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.get("view"), "more");
  await context.close();
  assert.deepEqual(external, []); assert.deepEqual(allErrors, []);
  assert.ok(mutations.length >= 12); assert.ok(mutations.every(path => path === "/opportunity-actions"));
  await writeFile(join(output, "report.json"), JSON.stringify({ metrics, errors: allErrors, external, lifecycleWrites: mutations.length }, null, 2));
  console.log("PASS proactive home: six widths, source authority, partial/offline/unpaired states, five-tab navigation, exact links, persisted renewal context, delayed reads, restores, rejected writes, and failed-chunk recovery.");
} catch (error) {
  if (diagnostic && !diagnostic.isClosed()) { await diagnostic.screenshot({ path: join(output, "failure.png"), fullPage: true }); await writeFile(join(output, "failure.txt"), await diagnostic.locator("body").innerText()); }
  throw error;
} finally {
  await browser?.close(); await new Promise(done => server.close(done));
  if (!resolve(temporary).startsWith(resolve(tmpdir()) + sep)) throw new Error("Temporary cleanup escaped test directory");
  await rm(temporary, { recursive: true, force: true });
}
