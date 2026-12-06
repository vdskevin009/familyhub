/** Built FamilyHub PWA, real settings/navigation, temporary contexts, fictional read-only worker. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { emptyPlan } from "../../worker/dist/grocery-planning.js";
import { emptyMortgage } from "../../worker/dist/mortgage-model.js";
import { parseFinancePreparation } from "../../worker/dist/finance-import.js";
import { financeFixture } from "../../../tests/finance-fixture.mjs";
import { contributionRingFixture, sentGoalFixture } from "./contribution-ring-fixtures.mjs";

const root = resolve(process.env.FAMILYHUB_BROWSER_DIST || "apps/web/dist");
const output = resolve(process.env.FAMILYHUB_DASHBOARD_EVIDENCE || "output/playwright/dashboard-v2");
const sourceDay = "2026-11-28";
const now = new Date(sourceDay + "T18:00:00Z");
const worker = "https://dashboard-fixture.invalid";
const goalsUrl = worker + "/contributions/progress?sourceGoals=1&ownerRules=1";
const weeklyReads = ["/finances", "/finance/source-expenses", "/finances/register-bindings"];
const otherWorker = "https://dashboard-second-fixture.invalid";
const staticTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (!pathname.startsWith("/familyhub/")) return res.writeHead(404).end();
  const file = resolve(root, pathname.slice("/familyhub/".length) || "index.html");
  if (!file.startsWith(root + sep)) return res.writeHead(403).end();
  try {
    const bytes = await readFile(file);
    res.writeHead(200, { "content-type": staticTypes[extname(file)] || "application/octet-stream" }).end(bytes);
  } catch { res.writeHead(404).end(); }
});

function goalsResponse(mode) {
  const snapshot = contributionRingFixture();
  snapshot.evaluatedOn = sourceDay;
  snapshot.tfsaTransfers = {
    from: "2026-01-01", through: sourceDay, currency: "CAD",
    sourcePersonalGoal: sentGoalFixture("tfsa", null, 98765, "partial", sourceDay),
  };
  if (mode === "gap") snapshot.transactionGaps = [{
    from: "2026-11-07", through: "2026-11-08", expected: null, received: 0, added: 0,
    alreadyRecorded: 0, pending: 0, excluded: 0, reasons: ["missing-rows"],
  }];
  for (const plan of snapshot.plans) {
    const rrsp = plan.kind === "rrsp";
    plan.sourceAsOf = sourceDay;
    plan.retrievedAt = now.toISOString();
    plan.deadline = "2026-12-31";
    plan.personalGoalCents = rrsp ? 600000 : 250000;
    // A different legacy figure makes any accidental fallback to that amount visible.
    plan.identifiedCents = 12345;
    plan.from = mode === "gap" && !rrsp ? "2026-11-09" : "2026-11-01";
    plan.payments = [{ id: "legacy-" + plan.kind, amountCents: plan.identifiedCents, kind: "one-off", date: sourceDay }];
    plan.inferredPayments = [];
    plan.inferredCents = 0;
    plan.weeklyProjection = null;
    plan.unassigned = [];
    if (mode === "legacy") {
      delete plan.sourcePersonalGoal;
      continue;
    }
    const previous = rrsp ? 300000 : 80000, updated = rrsp ? 360000 : 100000;
    const sourceGoal = (cents, status) => sentGoalFixture(plan.kind, plan.personalGoalCents, cents, status, sourceDay);
    if (mode === "gap" && rrsp) plan.sourcePersonalGoal = sourceGoal(null, "partial");
    else if (mode === "partial") plan.sourcePersonalGoal = rrsp ? sourceGoal(updated, "partial") : sourceGoal(null, "unavailable");
    else if (mode === "reached") plan.sourcePersonalGoal = sourceGoal(Math.round(plan.personalGoalCents * 1.02), "partial");
    else if (mode === "zero" || mode === "gap") plan.sourcePersonalGoal = sourceGoal(0, "complete");
    else plan.sourcePersonalGoal = sourceGoal(mode === "previous" ? previous : updated, "complete");
  }
  if (mode === "legacy" || mode === "old-sent") delete snapshot.goalProjection;
  return snapshot;
}

function financeResponse(signed = false) {
  const data = parseFinancePreparation(financeFixture());
  const account = data.accounts.find(x => x.id === "card");
  const example = data.transactions.find(x => x.accountId === "card");
  const values = signed ? [-12000, null, 46000, 36000] : [42000, 39000, 46000, 36000];
  const transactions = values.map((cents, index) => {
    const id = "week-" + index;
    const day = sourceDay.slice(0, 8) + String((index + 1) * 7).padStart(2, "0");
    if (cents === null) return null;
    return { ...example, id, accountId: account.id, date: day, outflowCents: cents,
      description: "Fictional purchase " + day, status: "posted" };
  }).filter(Boolean);
  const decisions = Object.fromEntries(transactions.map(row => [row.id,
    { nature: row.outflowCents < 0 ? "refund" : "expense", category: "groceries", note: "Fictional purchase", updatedAt: now.toISOString() }]));
  const funding = {...account, id:"funding-fixture", type:"bank", name:"Fictional funding account"};
  for (const [day, cents] of [["2026-11-07",300], [sourceDay,875]]) {
    const row = {...example, id:"funding-" + day, accountId:funding.id, date:day, outflowCents:cents, description:"Fictional savings transfer", status:"posted", duplicateCandidate:false};
    transactions.push(row);
    decisions[row.id] = {nature:"transfer",category:"savings-investments",note:"Fictional confirmed funding",updatedAt:now.toISOString()};
  }
  return { schema: 1, revision: "synthetic-weekly", importedAt: now.toISOString(), imports: [], decisionHistory: [], decisions,
    data: { ...data, scope: { from: "2026-11-01", to: sourceDay }, collectedOn: sourceDay, accounts: [account, funding, { ...account, id: "unobserved-usd", name: "Fictional USD account", currency: "USD" }], transactions,
      coverage: [account, funding].map(a => ({accountId:a.id,earliest:"2026-11-01",latest:sourceDay,warning:null})),
      activities: [], holdings: [], performance: [], gics: [], feeReports: [], pendingCount: 0, limits: [] } };
}

const claim = { Id: "fictional-receipt", Member: "unknown", Provider: "Example clinic", ServiceDate: sourceDay,
  OriginalAmount: 120, ReimbursedAmount: 0, PotentialRemaining: 120, Currency: "CAD", NextInsurer: "Desjardins",
  Action: "submit-secondary", Summary: "Fictional receipt to review", Confidence: .95, DocumentIds: [], WorkflowStatus: "open" };
const responses = {
  "/health": { status: "ok", version: "dashboard-fixture", codex: "synthetic", capabilities: ["finance-register-bindings-v1", "finance-source-expenses-v1"] },
  "/bluecross/status": { state: "login-required", authReason: "layout-changed" },
  "/desjardins/status": { state: "up-to-date", lastSuccess: now.toISOString() },
  "/invoices": { items: [], reconciliations: [claim], busy: false, setupRequired: false, cleanupSuggestions: [],
    importantMail: [], unmatchedReimbursements: [], ignoredUnmatchedReimbursements: [], learning: { decisions: 0, undoable: [] },
    accounts: [], progress: {}, lastSuccess: now.toISOString(), coverage: { since: sourceDay, complete: false, heldMessages: 1 } },
  "/savings/contracts": { schema: 1, records: [], documents: [] },
  "/savings/research": { jobs: [], schedule: null, daily: null },
  "/finances/register-bindings": { capability: "finance-register-bindings-v1", ledgerRevision: "synthetic-weekly", bindings: { accounts: {}, transactions: {} }, unavailableArchiveCount: 0 },
  "/finance/source-expenses": { capability: "finance-source-expenses-v1", state: { revision: "empty", snapshots: [] } },
  "/finances": financeResponse(), "/groceries/planning": emptyPlan(), "/mortgage": emptyMortgage(),
  "/groceries": { schema: 1, revision: "fictional", records: [] },
  "/opportunity-actions": { schema: 1, revision: "fictional", decisions: {}, history: [] },
  "/notifications": { schema: 1, revision: "fictional", events: [], preferences: {}, devices: [], sourceErrors: [], scannedAt: null, pushConfigured: false, publicKey: null },
};

async function pairThroughSettings(page, endpoint, pairingKey, version) {
  const nav = page.getByRole("navigation", { name: /^(Main|Mobile) navigation$/ });
  await nav.getByRole("button", { name: "More", exact: true }).click();
  await page.locator("main").getByRole("button", { name: /Settings and tools/ }).click();
  await page.getByLabel("Worker endpoint").fill(endpoint);
  await page.getByLabel("Pairing key").fill(pairingKey);
  await page.getByRole("button", { name: "Test connection", exact: true }).click();
  await page.getByText("Connected · worker " + version, { exact: false }).waitFor();
  await nav.getByRole("button", { name: "Today", exact: true }).click();
  await page.getByRole("heading", { name: "Today", exact: true }).waitFor();
}

async function viewportEvidence(page, width, height, name) {
  await page.evaluate(() => document.fonts.ready);
  const box = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight, y: scrollY,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    navigationTop: document.querySelector(".bottom-nav").getBoundingClientRect().top,
    chartDates: [...document.querySelectorAll(".weekly-bar-date")].map(node => ({date: node.textContent.trim(), bottom: node.getBoundingClientRect().bottom})),
    headings: [...document.querySelectorAll("main h1, main h2, main h3")].filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.height && rect.bottom <= innerHeight && rect.top >= 0;
    }).map(node => node.textContent.trim()),
  }));
  assert.equal(box.width, width); assert.equal(box.height, height); assert.equal(box.y, 0); assert.equal(box.overflow, false);
  console.log("VIEWPORT", name, width, "navigation top", box.navigationTop, "date bottoms", box.chartDates.map(date => date.bottom));
  await page.screenshot({ path: resolve(output, name + "-" + width + "x" + height + ".png"), animations: "disabled" });
  return box;
}

async function checkGoalSheet(page, kind) {
  const opener = page.locator('button[data-goal-kind="' + kind + '"]');
  await opener.focus(); await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: kind.toUpperCase() + " personal goal" });
  await sheet.waitFor().catch(async error => { throw new Error(error.message + "\nOpen dialogs: " + JSON.stringify(await page.locator("dialog[open] h2").allTextContents()) + "\nRoute: " + page.url()); });
  assert.ok(await sheet.evaluate(el => el.contains(document.activeElement)));
  await sheet.getByRole("button", { name: "Open all contributions" }).waitFor();
  await sheet.getByText("Evaluated on", { exact: true }).waitFor();
  await sheet.getByText("Transfers sent", { exact: true }).waitFor();
  await page.keyboard.press("Escape"); await sheet.waitFor({ state: "hidden" });
  assert.ok(await opener.evaluate(el => el === document.activeElement));
}

async function checkObservedPlaidWeek(page, mode, width) {
  const state=financeResponse(), data=state.data;
  data.scope.to="2026-11-19"; data.collectedOn="2026-11-20";
  const original=data.transactions[0], fingerprint="a".repeat(64);
  const row={...original,id:"plaid:"+fingerprint,fingerprint,occurrence:1,date:"2026-12-01",outflowCents:763,
    description:"Fictional December purchase",sources:[{name:"Plaid Transactions",sha256:"b".repeat(64),page:1,record:1}]};
  data.transactions.push(row);
  state.plaidSyncHead="c".repeat(64);
  state.decisions[row.id]={...state.decisions[original.id]};
  mode.observedRegister=state;
  try {
    await page.clock.setFixedTime(new Date("2026-12-01T06:59:59Z"));
    await page.goto(origin+"/familyhub/");
    const beforeMidnight=page.getByRole("link",{name:"Explore weekly spending"});
    await beforeMidnight.locator(".weekly-bars").waitFor();
    assert.doesNotMatch(await beforeMidnight.innerText(),/Dec/);
    await page.clock.setFixedTime(new Date("2026-12-01T07:00:00Z"));
    await page.goto(origin+"/familyhub/");
    const card=page.getByRole("link",{name:"Explore weekly spending"});
    await card.locator('[data-visual-cents="763"]').waitFor();
    await card.getByText("Partial observations · Coverage unverified.",{exact:true}).last().waitFor();
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({path:resolve(output,"weekly-observed-today-"+width+".png")});
    await card.press("Enter");
    const detail=page.getByRole("region",{name:"Weekly spending",exact:true});
    await detail.locator('.weekly-net').filter({hasText:"$7.63"}).waitFor();
    await detail.getByText(/Partial observations/).waitFor();
    await page.getByRole("button",{name:"December 2026",exact:true}).and(page.locator('[aria-current="date"]')).waitFor();
    await detail.screenshot({path:resolve(output,"weekly-observed-detail-"+width+".png")});
    await page.getByRole("button",{name:"November 2026",exact:true}).click();
    assert.doesNotMatch(await detail.locator(".weekly-bars").innerText(),/Dec/);
    await page.getByRole("button",{name:"December 2026",exact:true}).click();
    await detail.locator('.weekly-net').filter({hasText:"$7.63"}).waitFor();
    mode.weeklyFail=true;
    await page.getByRole("button",{name:"Refresh",exact:true}).click();
    await detail.locator(".weekly-caption").filter({hasText:/Last available chart ends Dec\.? 1, 2026\. Refresh failed/}).waitFor();
    assert.match(await detail.locator(".weekly-net").innerText(),/\$7\.63/);
  } finally {
    mode.weeklyFail=false;
    mode.observedRegister=null;
    await page.clock.setFixedTime(now);
  }
}

async function checkWeeklyReload(page, mode) {
  const weeks = page.locator(".weekly-domain button.weekly-bar");
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  const net = page.locator(".weekly-net [aria-hidden=true]");
  const comparison = page.locator(".weekly-comparison");
  const chart = page.locator(".weekly-bars .weekly-bar-amount");
  const assertRetained = async () => {
    assert.equal(await weeks.nth(2).getAttribute("aria-pressed"), "true");
    assert.equal(await net.innerText(), "$460");
    assert.deepEqual(await chart.allTextContents(), ["$420", "$390", "$460", "$360"]);
  };
  await weeks.nth(2).click();
  await comparison.filter({ hasText: /\$70 more/ }).waitFor();
  const hold = () => {
    let release;
    mode.weeklyPending = new Promise(resolve => { release = resolve; });
    return () => { mode.weeklyPending = null; release(); };
  };
  const received = () => Promise.all(weeklyReads.map(path =>
    page.waitForRequest(request => request.url() === worker + path && request.method() === "GET")));
  let release = hold();
  try {
    const requests = received();
    await refresh.click(); await requests;
    await page.locator(".weekly-domain-head [role=status]").filter({hasText: "Updating"}).waitFor();
    await assertRetained();
    assert.match(await comparison.innerText(), /\$70 more/);
    mode.weeklyFail = true;
  } finally { release(); }
  await comparison.filter({hasText: /Partial observations/}).waitFor();
  await assertRetained();
  assert.doesNotMatch(await comparison.innerText(), /\$70/);
  await page.locator(".weekly-caption").filter({hasText: /Last available chart ends Nov\.? 28, 2026\. Refresh failed/}).waitFor();
  mode.weeklyFail = false;
  await refresh.click();
  await comparison.filter({hasText: /\$70 more/}).waitFor();

  release = hold();
  try {
    const requests = received();
    await refresh.click(); await requests;
    await page.getByRole("button", {name: "Filters", exact: true}).click();
    const filters = page.getByRole("dialog", {name: "Finance filters"});
    await filters.getByRole("combobox", {name: "Currency"}).selectOption("USD");
    await filters.getByRole("button", {name: "View results"}).click();
    await net.filter({hasText: "Not established"}).waitFor();
    assert.equal(await chart.count(), 4);
    assert.equal(await page.locator('.weekly-bars li[data-known="false"]').count(), 4);
    assert.doesNotMatch((await chart.allTextContents()).join(" "), /[0-9]/, "Unknown values must expose no numeral in any bar");
  } finally { release(); }
  await refresh.waitFor();
  await page.getByRole("button", {name: "Filters", exact: true}).click();
  const filters = page.getByRole("dialog", {name: "Finance filters"});
  await filters.getByRole("combobox", {name: "Currency"}).selectOption("CAD");
  await filters.getByRole("button", {name: "View results"}).click();
  await comparison.filter({hasText: /\$70 more/}).waitFor();
}

async function checkSignedReveal(page, mode, motion) {
  mode.signed = true;
  try {
    await page.goto(origin + "/familyhub/");
    const preview = page.getByRole("link", {name: "Explore weekly spending"});
    const frames = await page.evaluate(async () => {
      return new Promise((resolve, reject) => {
        const samples = [], start = performance.now();
        const collect = () => {
          const card = document.querySelector(".weekly-preview");
          const entries = [...card?.querySelectorAll(".weekly-bars li") ?? []];
          if (entries.length === 4) {
            if (!samples.length) card.scrollIntoView({block:"center"});
            const bars = entries.map(row => {
              const amount = row.querySelector(".weekly-bar-amount");
              const column = row.querySelector(".weekly-column")?.getBoundingClientRect();
              const top = row.querySelector(".weekly-bar-plot").getBoundingClientRect();
              const axis = row.querySelector(".weekly-axis").getBoundingClientRect();
              return {cents: amount.dataset.visualCents ?? null, text: amount.textContent,
                column: column ? {y:column.y,bottom:column.bottom,height:column.height} : null,
                plot:top.height, axis:axis.y, zero:(axis.y - top.y)/top.height};
            });
            samples.push(bars);
            if (+bars[0].cents === -12000 && +bars[2].cents === 46000) return resolve(samples);
          }
          if (performance.now() - start > 4000) return reject(new Error("Signed chart did not settle"));
          requestAnimationFrame(collect);
        };
        collect();
      });
    });
    const currency = new Intl.NumberFormat("en-CA", {style:"currency",currency:"CAD",minimumFractionDigits:0,maximumFractionDigits:2});
    for (const sample of frames) {
      assert.equal(sample[1].cents, null); assert.equal(sample[1].column, null);
      for (const [index, sign] of [[0,-1],[2,1],[3,1]]) {
        const {cents,text,column,plot,axis,zero} = sample[index];
        assert.equal(text, currency.format(Number(cents) / 100));
        assert.ok(Math.abs(column.height / plot - Math.abs(Number(cents)) / 58000) < .003, "drawn signed bar and monetary frame disagree");
        assert.ok(Math.abs((sign < 0 ? column.y : column.bottom) - axis) < .1, "bar should stay attached to the signed zero baseline");
        assert.ok(Math.abs(zero - 46000 / 58000) < .001);
      }
    }
    assert.equal(frames.some(frame => +frame[0].cents < 0 && +frame[0].cents > -12000), motion !== "reduce");
    await page.evaluate(() => scrollTo(0, 0));
    await preview.scrollIntoViewIfNeeded();
    assert.equal(await preview.locator('[data-visual-cents="-12000"]').count(), 1, "Scrolling out and back does not replay");
  } finally { mode.signed = false; }
}

async function collectDashboard(page, mode, width, height, motion) {
  const goal = page.locator('button[data-goal-kind="rrsp"]');
  const resp = page.locator('button[data-goal-kind="resp"]');
  const refresh = page.getByRole("button", { name: "Refresh priorities", exact: true });
  const awaitPercent = (kind, percent) => page.waitForFunction(({ kind, percent }) =>
    parseFloat(document.querySelector('button[data-goal-kind="' + kind + '"] [data-goal-percent]')?.textContent) === percent,
    { kind, percent });
  assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), motion === "reduce");
  await awaitPercent("rrsp", 50);
  assert.equal(await page.evaluate(() => scrollY), 0, "Today enters at the top");
  await awaitPercent("resp", 32);
  await page.getByRole("link", { name: "Check evidence", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Replay confirmed update/ }).count(), 0);

  await page.evaluate(() => {
    window.dashboardFrames = [];
    window.dashboardSampling = true;
    const sample = (time) => {
      if (!window.dashboardSampling) return;
      const frame = [...document.querySelectorAll("button[data-goal-state=confirmed]")].map(button => {
        const arc = button.querySelector("[data-goal-arc]");
        const length = arc?.pathLength.baseVal;
        const offset = length && parseFloat(getComputedStyle(arc).strokeDashoffset);
        const number = selector => Number(button.querySelector(selector)?.textContent.replace(/[^0-9.-]/g, ""));
        return { kind: button.dataset.goalKind, state: button.dataset.goalState, label: number("[data-goal-percent]"),
          sweep: length ? 100 * (1 - offset / length) : null, amount: number("[data-goal-amount]"), target: number("[data-goal-target]") };
      });
      window.dashboardFrames.push({ time, frame });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const previousReads = mode.goalReads;
  mode.name = "updated";
  const received = page.waitForRequest(r => r.url() === goalsUrl && r.method() === "GET");
  let release;
  mode.pending = new Promise(resolve => { release = resolve; });
  await refresh.focus(); await page.keyboard.press("Enter"); await received;
  await refresh.and(page.locator('[aria-disabled="true"]')).waitFor();
  const weeklySkeleton = page.locator(".weekly-preview[aria-busy=true]");
  await weeklySkeleton.waitFor();
  const loadingHeight = (await weeklySkeleton.boundingBox()).height;
  const nextActions = page.locator(".today-priorities");
  const pageTop = locator => locator.evaluate(el => el.getBoundingClientRect().top + window.scrollY);
  const loadingNextTop = await pageTop(nextActions);
  const sectionHeights = () => page.locator(".today-intro, .today-metrics, .today-goals, .today-weekly-slot").evaluateAll(nodes => nodes.map(node => [node.className, node.getBoundingClientRect().height]));
  const loadingSections = await sectionHeights();
  await page.keyboard.press("Enter");
  assert.equal(mode.goalReads, previousReads + 1);
  assert.equal(await goal.locator("[data-goal-percent]").innerText(), "50%");
  assert.equal(await resp.locator("[data-goal-percent]").innerText(), "32%");
  assert.ok(await page.getByRole("link", { name: "Check evidence", exact: true }).isVisible());
  release(); mode.pending = null;
  const loadedWeekly = page.getByRole("link", { name: "Explore weekly spending" });
  await loadedWeekly.waitFor();
  assert.ok(Math.abs((await loadedWeekly.boundingBox()).height - loadingHeight) <= 2, "Weekly preserves its height");
  const loadedNextTop = await pageTop(nextActions);
  assert.ok(Math.abs(loadedNextTop - loadingNextTop) <= 2, "The next section does not jump: " + JSON.stringify({ width, motion, loadingNextTop, loadedNextTop, loadingSections, loadedSections: await sectionHeights() }));
  assert.doesNotMatch((await loadedWeekly.locator(":scope > :not(.weekly-visually-hidden)").allInnerTexts()).join(" "), /Week ending|CAD|Saved register/);
  await awaitPercent("rrsp", 60);
  await awaitPercent("resp", 40);
  const frames = await page.evaluate(() => { window.dashboardSampling = false; return window.dashboardFrames; });
  for (const sample of frames) for (const item of sample.frame) {
    assert.equal(item.state, "confirmed");
    assert.ok(Math.abs(item.sweep - item.label) <= .51, "SVG and visible label diverged: " + JSON.stringify(item));
    assert.ok(Math.abs(100 * item.amount / item.target - item.label) <= .51, "Amount and target diverged: " + JSON.stringify(item));
  }
  const intermediate = frames.filter(({ frame }) => frame.some(row => row.kind === "rrsp" && row.label > 50 && row.label < 60));
  assert.equal(intermediate.length > 0, motion !== "reduce", "Only a confirmed update with motion allowed should interpolate");
  const maxSweepGap = Math.max(...frames.flatMap(({frame}) => frame.map(row => Math.abs(row.sweep - row.label))));
  const maxAmountGap = Math.max(...frames.flatMap(({frame}) => frame.map(row => Math.abs(100 * row.amount / row.target - row.label))));
  const startFrame = intermediate.length ? frames[Math.max(0, frames.indexOf(intermediate[0]) - 1)] : null;
  const endFrame = intermediate.length ? frames[Math.min(frames.length - 1, frames.indexOf(intermediate.at(-1)) + 1)] : null;
  const picks = startFrame && endFrame ? [0.25, 0.5, 0.75].map(fraction => {
    const desired = startFrame.time + fraction * (endFrame.time - startFrame.time);
    const chosen = intermediate.reduce((best, next) => Math.abs(next.time - desired) < Math.abs(best.time - desired) ? next : best);
    return { fraction, elapsedMs: Math.round(chosen.time - startFrame.time), frame: chosen.frame };
  }) : [];
  let today, weekly;
  let releaseCold;
  mode.pending = new Promise(resolve => { releaseCold = resolve; });
  await page.goto(origin + "/familyhub/");
  const goalsSkeleton = page.locator(".today-goals[aria-busy=true]");
  await goalsSkeleton.waitFor();
  const goalHeight = (await goalsSkeleton.boundingBox()).height;
  releaseCold(); mode.pending = null;
  await awaitPercent("rrsp", 60);
  assert.ok(Math.abs((await page.locator(".today-goals").boundingBox()).height - goalHeight) <= 2, "Goals preserve their height");
  await page.getByRole("link", { name: /Explore weekly spending/ }).waitFor();
  const tfsa = page.getByRole("button", { name: /TFSA.*987\.65.*recorded transfers/ });
  await tfsa.waitFor();
  assert.equal(await tfsa.locator(".goal-summary-track").count(), 1);
  assert.doesNotMatch(await tfsa.innerText(), /CAD/);
  assert.equal(await tfsa.locator("[data-goal-percent], .goal-summary-arc").count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  if (motion === "no-preference") today = await viewportEvidence(page, width, height, "today-goals");
  await checkGoalSheet(page, "rrsp");
  const preview = page.getByRole("link", { name: /Explore weekly spending/ });
  await preview.scrollIntoViewIfNeeded();
  await preview.locator('[data-visual-cents="36000"]').waitFor();
  assert.equal(await preview.locator('button, input, select, [tabindex]').count(), 0, "The preview has exactly one interactive surface");
  assert.match(await preview.innerText(), /\$360/);
  assert.match(await preview.innerText(), /Nov\.? 28/);
  await preview.scrollIntoViewIfNeeded();
  await preview.evaluate(el => el.addEventListener("click", () => { window.dashboardOriginScroll = scrollY; }, {capture: true, once: true}));
  if (width === 1440) {
    await preview.focus();
    await page.keyboard.press("Enter");
  } else {
  await preview.click();
  }
  await page.getByRole("heading", { name: "Weekly spending", exact: true }).waitFor();
  const weeks = page.locator(".weekly-domain button.weekly-bar");
  await weeks.first().waitFor();
  await page.getByText(/\$100 less than the previous week/).first().waitFor();
  await page.waitForFunction(() => scrollY === 0);
  if (motion === "no-preference") weekly = await viewportEvidence(page, width, height, "finance-weekly");
  const originScroll = await page.evaluate(() => window.dashboardOriginScroll);
  await checkWeeklyReload(page, mode);
  await weeks.first().click();
  await page.getByRole("region",{name:"Weekly savings"}).locator(":scope > strong").filter({hasText:/^\$3$/}).waitFor();
  await page.getByText("$420", { exact: true }).first().waitFor();
  await weeks.last().click();
  assert.equal(await page.getByRole("heading", {name:"Contribution goals",exact:true}).count(), 0);
  await page.getByRole("region",{name:"Weekly savings"}).locator(":scope > strong").filter({hasText:/^\$8\.75$/}).waitFor();
  assert.equal(await page.getByRole("region",{name:"Weekly savings"}).locator(".savings-strip").count(),1);
  await page.getByRole("region",{name:"Weekly savings"}).getByText("Other savings",{exact:true}).waitFor();
  const details = page.getByRole("button", { name: "Week details" });
  await details.focus(); await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Weekly spending details" });
  await dialog.waitFor(); assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
  assert.deepEqual(await dialog.locator("tbody td").allTextContents(), ["$420", "$390", "$460", "$360"]);
  assert.match(await dialog.innerText(), /\$360 CAD/);
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
  assert.ok(await details.evaluate(el => el === document.activeElement));
  await page.waitForFunction(() => !history.state?.financeDialog);
  await page.goBack(); await goal.waitFor(); await awaitPercent("rrsp", 60);
  await preview.waitFor();
  assert.equal(await preview.locator('[data-visual-cents="36000"]').count(), 1, "Back does not replay the reveal");
  await page.waitForFunction(() => document.activeElement?.classList.contains("weekly-preview"));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(y => Math.abs(scrollY - y) <= 2, originScroll).catch(async () => {
    throw new Error("Back to Today scroll at " + width + " px: expected " + originScroll + ", got " + await page.evaluate(() => scrollY));
  });
  if (await page.evaluate(() => Boolean(document.startViewTransition))) {
    if (motion === "no-preference") {
      await page.waitForFunction(() => window.weeklyTransitions.some(({before,after}) => before?.includes("weekly-preview") && after?.includes("weekly-board")) &&
        window.weeklyTransitions.some(({before,after}) => before?.includes("weekly-board") && after?.includes("weekly-preview")));
    } else assert.deepEqual(await page.evaluate(() => window.weeklyTransitions), []);
  }

  mode.name = "error";
  const failedReading = page.waitForResponse(r => r.url() === goalsUrl && r.status() === 503);
  await refresh.click(); await failedReading;
  await page.getByText(/Could not refresh.+last contribution read/).waitFor();
  assert.ok(await goal.isVisible(), "Retain the last goal after a failed refresh");
  assert.equal(await goal.locator("[data-goal-amount]").innerText(), "$3,600");
  mode.name = "zero"; await refresh.click(); await awaitPercent("rrsp", 0);
  assert.equal(await goal.getAttribute("data-goal-state"), "confirmed");
  mode.name = "gap"; await refresh.click();
  await page.waitForFunction(() => document.querySelector('[data-goal-kind="rrsp"]')?.dataset.goalState === "unknown");
  assert.equal(await goal.locator("[data-goal-percent], [data-goal-amount]").count(), 0);
  assert.equal(await resp.getAttribute("data-goal-state"), "confirmed");
  mode.name = "partial"; await refresh.click();
  await page.waitForFunction(() => document.querySelector('[data-goal-kind="rrsp"]')?.dataset.goalState === "identified");
  assert.equal(await resp.getAttribute("data-goal-state"), "unknown");
  await goal.locator("[data-goal-amount]").filter({hasText:"$3,600"}).waitFor();
  await goal.locator("[data-goal-percent]").filter({hasText:"60%"}).waitFor();
  assert.equal(await goal.getAttribute("data-goal-tone"), "observed");
  assert.equal(await goal.locator("[data-goal-arc]").getAttribute("stroke-dashoffset"), "40");
  assert.doesNotMatch(await goal.innerText(), /Partial transfer history|Goal due/);
  assert.match(await goal.getAttribute("aria-label"), /Partial transfer history/);
  assert.ok(await preview.evaluate(el => el.closest(".today-weekly-slot").previousElementSibling.classList.contains("today-goals")));
  mode.name = "old-sent";
  const oldResponse = page.waitForResponse(r => r.url() === goalsUrl && r.status() === 200);
  await refresh.click(); await oldResponse;
  await page.waitForFunction(() => document.querySelector('[data-goal-kind="rrsp"]')?.dataset.goalState === "unknown");
  assert.equal(await goal.locator("[data-goal-percent], [data-goal-amount]").count(), 0);
  mode.name = "legacy"; await refresh.click();
  await page.waitForFunction(() => document.querySelector('[data-goal-kind="rrsp"]')?.dataset.goalState === "unknown");
  assert.equal(await goal.locator("[data-goal-percent], [data-goal-amount]").count(), 0);
  assert.equal(await resp.locator("[data-goal-percent], [data-goal-amount]").count(), 0);
  await page.getByRole("navigation", { name: /^(Main|Mobile) navigation$/ }).getByRole("button", { name: "Finances", exact: true }).click();
  await page.getByRole("navigation", { name: "Finances", exact: true }).getByRole("button", { name: "Spending", exact: true }).click();
  const period = page.getByRole("group", {name: "Spending period"});
  assert.equal(await period.getByRole("button", { name: "Monthly", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("region",{name:"Monthly savings"}).locator(":scope > strong").filter({hasText:/^\$11\.75$/}).waitFor();
  if(width<=390) await page.locator(".finance-expense-charts").screenshot({path:resolve(output,`monthly-review-${width}-${motion}.png`)});
  await period.getByRole("button", { name: "Weekly", exact: true }).click(); await weeks.first().waitFor();
  assert.equal(await period.getByRole("button", { name: "Weekly", exact: true }).getAttribute("aria-pressed"), "true");
  await page.waitForFunction(() => scrollY === 0);
  return { width, height, motion, today, weekly, intermediateFrames: intermediate.length, maxSweepGap, maxAmountGap, samples: picks };
}

await mkdir(output, { recursive: true });
server.listen(0, "127.0.0.1"); await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || (process.platform === "win32" ? "chrome" : undefined), headless: true });
  const evidence = [];
  for (const [width, height] of [[390, 844], [320, 700], [1440, 1000]]) for (const motion of ["no-preference", "reduce"]) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: width < 860, hasTouch: width < 860, colorScheme: "light", locale: "en-CA", timezoneId: "UTC", reducedMotion: motion, serviceWorkers: "block" });
    try {
      const page = await context.newPage(); page.setDefaultTimeout(10000);
      const errors = [], forbidden = [];
      const pairingKey = randomUUID(), secondKey = randomUUID();
      const mode = { name: "previous", pending: null, goalReads: 0, weeklyPending: null, weeklyFail: false };
      const headers = { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type,x-familyhub-key", "access-control-allow-methods": "GET, OPTIONS" };
      await page.clock.setFixedTime(now);
      await page.addInitScript(() => {
        window.weeklyTransitions = [];
        if (!document.startViewTransition) return;
        const start = document.startViewTransition.bind(document);
        document.startViewTransition = update => {
          const before = document.querySelector(".weekly-shared-surface")?.className;
          const transition = start(update);
          void transition.ready.then(() => {
            window.weeklyTransitions.push({before, after: document.querySelector(".weekly-shared-surface")?.className});
          }, () => {});
          return transition;
        };
      });
      page.on("pageerror", e => errors.push(e.message));
      await context.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin === origin) return route.continue();
        if (url.origin !== worker && url.origin !== otherWorker) { forbidden.push(url.origin); return route.abort(); }
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        if (request.method() !== "GET" || request.headers()["x-familyhub-key"] !== (url.origin === worker ? pairingKey : secondKey)) {
          forbidden.push(request.method() + " " + url.pathname); return route.abort();
        }
        if (url.origin === otherWorker) {
          if (url.pathname === "/health") return route.fulfill({ headers, json: { ...responses["/health"], version: "scope-b" } });
          return route.fulfill({ status: 503, headers, json: { error: "Second fixture has no available source" } });
        }
        if (/^\/(bluecross|desjardins)\/status$/.test(url.pathname) && mode.insurerPending) await mode.insurerPending;
        if (url.pathname === "/invoices" && mode.claimPending) await mode.claimPending;
        if (weeklyReads.includes(url.pathname) && mode.weeklyPending) await mode.weeklyPending;
        if (weeklyReads.includes(url.pathname) && mode.weeklyFail) return route.fulfill({ status: 503, headers, json: { error: "Fictional weekly source unavailable" } });
        if (url.pathname === "/contributions/progress") {
          assert.equal(url.searchParams.get("sourceGoals"), "1", "Goal screens request the source-side projection");
          assert.equal(url.searchParams.get("ownerRules"), "1", "Goal screens require owner-classified destinations");
          mode.goalReads++;
        }
        if (url.pathname === "/contributions/progress" && mode.pending) await mode.pending;
        if (url.pathname === "/contributions/progress" && mode.name === "error") return route.fulfill({ status: 503, headers, json: { error: "Fictional unavailable source" } });
        const body = url.pathname === "/contributions/progress" ? goalsResponse(mode.name) : url.pathname === "/finances" && mode.observedRegister ? mode.observedRegister : url.pathname === "/finances" && mode.signed ? financeResponse(true) : responses[url.pathname];
        return route.fulfill({ status: body ? 200 : 404, headers, json: body ?? { error: "No synthetic fixture for this path" } });
      });
      await page.goto(origin + "/familyhub/");
      async function verifyInitialGoal() {
        // Sample the first painted confirmed goal, before waiting for the final value.
        const initialFrames = await page.evaluate(async () => {
          const frames = [];
          const deadline = performance.now() + 5000;
          return new Promise((resolve, reject) => {
            function sample() {
              const goal = document.querySelector('[data-goal-kind="rrsp"][data-goal-state="confirmed"]');
              const arc = goal?.querySelector("[data-goal-arc]");
              if (arc) {
                const value = parseFloat(goal.querySelector("[data-goal-percent]").textContent);
                frames.push({ value, sweep: 100 - parseFloat(getComputedStyle(arc).strokeDashoffset) });
                if (value === 50) return resolve(frames);
              }
              if (performance.now() > deadline) return reject(new Error("Initial RRSP animation did not finish"));
              requestAnimationFrame(sample);
            }
            sample();
          });
        });
        assert.ok(initialFrames.every(({ value, sweep }) => Math.abs(value - sweep) <= .51));
        assert.equal(initialFrames.some(({ value }) => value > 0 && value < 50), motion === "no-preference");
      }
      await Promise.all([verifyInitialGoal(), pairThroughSettings(page, worker, pairingKey, "dashboard-fixture")]);
      evidence.push(await collectDashboard(page, mode, width, height, motion));
      if(width<=390 && motion==="reduce") await checkObservedPlaidWeek(page,mode,width);
      if (width === 390) {
        const previousMode = mode.name;
        mode.name = "reached";
        await page.goto(origin + "/familyhub/");
        const goal = page.locator('button[data-goal-kind="rrsp"]');
        await goal.locator(".goal-reached-check").waitFor();
        assert.equal(await goal.locator("[data-goal-percent]").count(),0);
        assert.equal(Number(await goal.locator("[data-goal-arc]").getAttribute("stroke-dashoffset")),0);
        const check = goal.locator(".goal-reached-check");
        await check.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
        const centered = await check.evaluate(el => {
          const a = el.getBoundingClientRect(), b = el.parentElement.getBoundingClientRect();
          return Math.abs(a.x+a.width/2-b.x-b.width/2)<1 && Math.abs(a.y+a.height/2-b.y-b.height/2)<1;
        });
        assert.ok(centered,"Completion check is centered in the ring");
        await goal.click();
        await page.getByRole("dialog",{name:"RRSP personal goal"}).getByText("102%",{exact:true}).waitFor();
        await page.keyboard.press("Escape");
        mode.name = previousMode;
      }
      if (width === 390 && motion === "no-preference") {
        let releaseClaims, releaseInsurers;
        mode.claimPending = new Promise(resolve => { releaseClaims = resolve; });
        mode.insurerPending = new Promise(resolve => { releaseInsurers = resolve; });
        try {
          const insurerRequested = page.waitForRequest(r => r.url() === worker + "/bluecross/status" && r.method() === "GET");
          await page.goto(origin + "/familyhub/?view=reimbursements");
          await insurerRequested;
          await page.getByText("Checking sources…",{exact:true}).waitFor();
          const skeleton = page.locator(".claims-loading-cards");
          await skeleton.waitFor(); assert.equal(await skeleton.locator(".claims-loading-card").count(),3);
          releaseClaims(); mode.claimPending = null;
          await page.locator(".reimbursement-app-view").getByText(/Example clinic/).first().waitFor();
          await skeleton.waitFor({state:"detached"});
          assert.equal(await page.getByText(/Source notes/).count(), 0);
        } finally { releaseClaims(); mode.claimPending = null; releaseInsurers(); mode.insurerPending = null; }
        await page.getByRole("button", {name:/^Sources/}).click();
        await page.locator('[data-source="bluecross"] > summary').getByText("history unavailable",{exact:true}).waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".reimbursement-app-view").getByText(/Example clinic/).first().waitFor();
        await page.goto(origin + "/familyhub/");
        const plan = page.locator('button[data-goal-kind="rrsp"]');
        await plan.click();
        await page.getByRole("dialog", {name: "RRSP personal goal"}).getByRole("button", {name: "Open all contributions"}).click();
        await page.waitForURL(url => url.searchParams.get("view") === "contributions" || (url.searchParams.get("view") === "finances" && url.searchParams.get("tab") === "contributions"));
        await page.getByRole("navigation", {name: "Finances", exact: true}).getByRole("button", {name: "Contributions", exact: true}).and(page.locator('[aria-current="page"]')).waitFor();
        await pairThroughSettings(page, otherWorker, secondKey, "scope-b");
        await page.getByRole("button", { name: /Goals unavailable/ }).waitFor();
        assert.equal(await page.locator("[data-goal-amount]").count(), 0, "Switching the paired source clears the previous amounts");
        assert.doesNotMatch(await page.locator("main").innerText(), /\$3,600|\$1,000|\$120/);
        await page.getByRole("navigation", { name: /^(Main|Mobile) navigation$/ }).getByRole("button", { name: "Finances", exact: true }).click();
        await page.getByRole("navigation", {name: "Finances", exact: true}).getByRole("button", {name: "Spending", exact: true}).click();
        await page.getByRole("group", {name: "Spending period"}).getByRole("button", {name: "Weekly", exact: true}).click();
        await page.getByText(/Weekly spending is not established/).waitFor();
        assert.equal(await page.locator(".weekly-net, [data-goal-amount]").count(), 0);
      }
      if (width === 1440) await checkSignedReveal(page, mode, motion);
      assert.deepEqual(errors, []); assert.deepEqual(forbidden, []);
      console.log("PASS", width, height, motion, "paired dashboard, refresh, states, motion, weekly detail and keyboard return");
    } finally { await context.close(); }
  }
  await writeFile(resolve(output, "measurements.json"), JSON.stringify(evidence, null, 2) + "\n");
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
