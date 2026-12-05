/** Browser regression for the built PWA. The paired endpoint is fully fictional and read-only. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { emptyPlan } from "../../worker/dist/grocery-planning.js";
import { emptyMortgage } from "../../worker/dist/mortgage-model.js";
import { contributionRingFixture } from "./contribution-ring-fixtures.mjs";
import { contrastRatio } from "./theme-test-colour.mjs";

const root = resolve(process.env.FAMILYHUB_BROWSER_DIST || "apps/web/dist");
const baseline = process.env.FAMILYHUB_STUDIO_BASELINE === "1";
const output = resolve("output/playwright/studio-motion", baseline ? "before" : "after");
const release = JSON.parse(await readFile(resolve(root, "release.json"), "utf8"));
await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const file = resolve(root, path.slice("/familyhub/".length) || "index.html");
  if (!path.startsWith("/familyhub/") || !file.startsWith(root + sep)) return res.writeHead(404).end();
  try {
    const data = await readFile(file);
    res.setHeader("content-type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" })[extname(file)] || "application/octet-stream");
    res.end(data);
  } catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const app = origin + "/familyhub/";
const worker = "https://studio-fixture.invalid";
const errors = [], writes = [], external = [], measurements = [];
const now = new Date();
const sourceDay = now.toISOString().slice(0, 10);
const claim = { Id: "studio-fixture-claim", Member: "unknown", Provider: "Example clinic", ServiceDate: sourceDay,
  OriginalAmount: 200, ReimbursedAmount: 80, PotentialRemaining: 120, Currency: "CAD", NextInsurer: "Desjardins",
  Action: "submit-secondary", Summary: "Synthetic reimbursement", Confidence: .95, DocumentIds: [], WorkflowStatus: "open" };
const snapshot = { items: [], reconciliations: [claim], busy: false, setupRequired: false, cleanupSuggestions: [],
  importantMail: [], unmatchedReimbursements: [], ignoredUnmatchedReimbursements: [], learning: { decisions: 0, undoable: [] },
  accounts: [], progress: {}, lastSuccess: now.toISOString(), coverage: { since: sourceDay, complete: false, heldMessages: 1 } };
const responses = {
  "/invoices": snapshot,
  "/savings/contracts": { schema: 1, records: [], documents: [] },
  "/savings/research": { jobs: [], schedule: null, daily: null },
  "/finances": { schema: 1, revision: "fictional", data: null, decisions: {}, imports: [], decisionHistory: [] },
  "/groceries/planning": emptyPlan(),
  "/groceries": { schema: 1, revision: "fictional", records: [] },
  "/mortgage": emptyMortgage(),
  "/opportunity-actions": { schema: 1, revision: "fictional", decisions: {}, history: [] },
  "/notifications": { schema: 1, revision: "fictional", events: [], preferences: {}, devices: [], sourceErrors: [], scannedAt: null, pushConfigured: false, publicKey: null },
  "/health": { status: "ok", capabilities: [] },
};
const fit = async page => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1), false);
const capture = (page, name) => page.screenshot({ path: resolve(output, name + ".png"), animations: "disabled" });
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || undefined });
  for (const [width, scheme, motion] of [
    [320, "light", "no-preference"], [320, "dark", "no-preference"], [390, "light", "no-preference"], [390, "dark", "no-preference"],
    [390, "dark", "reduce"], [1440, "light", "no-preference"], [1440, "dark", "reduce"],
  ]) {
    const key = [width, scheme, motion].join("-");
    const mobile = width < 760;
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile, colorScheme: scheme, reducedMotion: motion, locale: "fr-CA", serviceWorkers: "block" });
    const activate = control => mobile ? control.tap() : control.click();
    let mode = "ready";
    await context.addInitScript(endpoint => localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: endpoint, ApiKey: "fictional-only" })), worker);
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== worker) { external.push(url.hostname); return route.abort(); }
      const headers = { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type,x-familyhub-key", "access-control-allow-methods": "GET, OPTIONS" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() !== "GET") { writes.push(req.method() + " " + url.pathname); return route.abort(); }
      if (url.pathname === "/contributions/progress") {
        const snapshot = contributionRingFixture(mode);
        if (baseline) for (const plan of snapshot.plans) delete plan.sourcePersonalGoal;
        return route.fulfill({ headers, json: snapshot });
      }
      return route.fulfill({ headers, json: responses[url.pathname] ?? { items: [], records: [], status: "ok" } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(app);
    const nav = page.getByRole("navigation", { name: width < 760 ? "Mobile navigation" : "Main navigation", exact: true });
    const primary = page.locator(".opportunity-first");
    await primary.getByRole("heading", { name: "Review this reimbursement", exact: true }).waitFor();
    await primary.getByRole("link", { name: "Check evidence", exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "en-CA");
    assert.equal(await page.locator("html").getAttribute("data-theme"), scheme, "Unconfigured theme follows System");
    await page.getByRole("button", { name: /1 partial source/ }).waitFor();
    const prioritize = await page.evaluate(() => ({
      button: document.querySelector(".opportunity-first a").getBoundingClientRect().bottom,
      summary: document.querySelector(".today-benefits")?.getBoundingClientRect().top ?? null,
      nav: document.querySelector(".bottom-nav").getBoundingClientRect().top,
    }));
    if (baseline) {
      await page.getByText("Partial coverage", { exact: true }).waitFor();
      assert.ok(prioritize.button < prioritize.summary, "An actionable item still precedes totals");
    } else {
      assert.equal(prioritize.summary, null, "Secondary totals do not compete with the lead action");
      await page.getByRole("button", { name: /1 partial source/ }).click();
      await page.getByRole("dialog", { name: "Source status" }).getByText("Partial coverage", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
    }
    if (width < 760) assert.ok(prioritize.button <= prioritize.nav, "The lead action is above the mobile nav");
    assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
    const contrast = await primary.evaluate(el => {
      const title = el.querySelector("h3"), link = el.querySelector("a");
      return [getComputedStyle(title).color, getComputedStyle(el).backgroundColor, getComputedStyle(link).color, getComputedStyle(link).backgroundColor];
    });
    assert.ok(contrastRatio(contrast[0], contrast[1]) >= 4.5);
    assert.ok(contrastRatio(contrast[2], contrast[3]) >= 4.5);
    await fit(page);
    await capture(page, "today-" + key);

    if (!baseline && width < 760) {
      await nav.evaluate(el => {
        window.studioMotion = [];
        el.addEventListener("transitionrun", event => window.studioMotion.push([event.pseudoElement, event.propertyName]));
      });
    }
    await activate(nav.getByRole("button", { name: "Finances", exact: true }));
    await page.getByRole("heading", { name: "Finances", exact: true }).waitFor();
    assert.equal(await nav.getByRole("button", { name: "Finances", exact: true }).getAttribute("aria-current"), "page");
    if (!baseline && width < 760) {
      assert.equal(await nav.getAttribute("data-animate"), "pointer");
      if (motion === "no-preference") {
        await page.waitForFunction(() => window.studioMotion.some(([pseudo, property]) => pseudo === "::before" && property === "transform"));
        const navMove = await nav.evaluate(el => {
          const style = getComputedStyle(el, "::before");
          return { duration: parseFloat(style.transitionDuration) * 1000, property: style.transitionProperty };
        });
        assert.equal(navMove.property, "transform");
        assert.ok(navMove.duration > 0 && navMove.duration <= 220);
      } else {
        assert.equal(await nav.evaluate(el => getComputedStyle(el, "::before").transitionDuration), "0s");
        assert.deepEqual(await page.evaluate(() => window.studioMotion), []);
      }
    }

    await page.getByRole("button", { name: "Contributions", exact: true }).click();
    const rrsp = page.getByRole("article", { name: "RRSP", exact: true });
    const progress = rrsp.getByRole("progressbar");
    const show = rrsp.getByRole("button", { name: baseline ? "View RRSP contributions" : "History: view transfers sent", exact: true });
    await show.waitFor();
    assert.equal(await progress.getAttribute("value"), "37.5");
    if (!baseline) assert.equal(await rrsp.locator(".contribution-amount-toggle").getAttribute("data-mode"),"remaining");
    assert.match(await rrsp.innerText(), baseline ? /\$2,500\.00/ : /\$2,500\b/);
    if (!baseline) assert.equal(await page.getByRole("button", { name: "Refresh", exact: true }).count(), 0, "Contributions does not offer a competing ledger refresh");
    assert.equal(await page.getByRole("button", { name: "Refresh contributions", exact: true }).count(), 1);
    await fit(page);
    await capture(page, "contributions-verified-" + key);

    const dialog = page.getByRole("dialog");
    await show.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    if (!baseline) {
      assert.equal(await dialog.getAttribute("data-enter"), "instant");
      assert.equal(await dialog.evaluate(el => getComputedStyle(el).animationName), motion === "reduce" ? "none" : "history-up");
    }
    for (const k of ["Tab", "Shift+Tab", "Tab"]) {
      await page.keyboard.press(k);
      assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await show.evaluate(el => el === document.activeElement), "Keyboard close returns to its trigger");

    await activate(show);
    await dialog.waitFor();
    if (!baseline) {
      const appearance = await dialog.evaluate(el => ({ animation: getComputedStyle(el).animationName, duration: parseFloat(getComputedStyle(el).animationDuration) * 1000 }));
      assert.equal(appearance.animation, motion === "reduce" ? "none" : "sheet-enter");
      assert.ok(appearance.duration <= 235);
    }
    if (width === 390) await capture(page, "contributions-details-" + key);
    await dialog.getByRole("button", { name: /^Close / }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await show.evaluate(el => el === document.activeElement), "Pointer close returns to its trigger");

    mode = baseline ? "legacy-authority" : "partial";
    const refresh = page.getByRole("button", { name: "Refresh contributions", exact: true });
    await refresh.click();
    await rrsp.getByText(baseline ? "Partial data. Progress unconfirmed." : "Transfers observed").waitFor();
    assert.equal(await progress.count(), 0);
    assert.doesNotMatch(await rrsp.innerText(), /Amount remaining|Remaining to send|Goal reached|Goal exceeded/);
    let identifiedContrast = null;
    let neutralContrast = null;
    if (!baseline) {
      const observed = rrsp.locator("[data-contribution-identified]");
      await observed.locator(".contribution-ring-number").filter({hasText:/38%/}).waitFor(); assert.equal(await observed.locator(".contribution-ring-number").evaluate(e => e.firstChild.textContent), "38%");
      assert.equal(await observed.locator(".contribution-ring-centre > :not(.contribution-ring-number)").count(), 0);
      assert.doesNotMatch(await rrsp.innerText(), /Partial transfer history/);
      assert.match(await rrsp.innerText(), /\$1,500\b/);
      assert.equal(await rrsp.locator("[data-ring-fill], progress, meter, [aria-valuenow], [aria-valuetext]").count(), 0);
      const tone = await observed.evaluate(el => {
        const fill = getComputedStyle(el.querySelector("[data-identified-fill]")).stroke;
        const track = getComputedStyle(el.querySelector(".contribution-ring-track")).stroke;
        const certainty = el.querySelector(".contribution-ring-number");
        return { fill, track, ink: getComputedStyle(certainty).color, surface: getComputedStyle(el.closest(".contribution-card")).backgroundColor,
          animations: el.getAnimations({ subtree: true }).length, labelWidth: certainty.getBoundingClientRect().width, circleWidth: el.querySelector("svg").getBoundingClientRect().width };
      });
      assert.equal(tone.animations, 0);
      assert.ok(tone.labelWidth + 14 < tone.circleWidth);
      identifiedContrast = { arc: contrastRatio(tone.fill, tone.track), label: contrastRatio(tone.ink, tone.surface) };
      assert.ok(identifiedContrast.arc >= 3 && identifiedContrast.label >= 4.5);
      await fit(page);
      if (width === 390) { await refresh.blur(); await capture(page, "contributions-observed-" + key); }

      mode = "legacy-zero";
      await refresh.click();
      await rrsp.locator(".contribution-identified dd").filter({ hasText: /^Not established$/ }).waitFor();
      const neutral = rrsp.locator("[data-contribution-unconfirmed]");
      await neutral.waitFor();
      assert.equal(await neutral.innerText(), "—");
      assert.equal(await observed.count(), 0);
      assert.doesNotMatch(await rrsp.innerText(), /\b0\s*%|\$0\.00/);
      assert.equal(await rrsp.locator("[data-ring-fill], progress, meter, [aria-valuenow], [aria-valuetext]").count(), 0);
      const evidence = await neutral.evaluate(el => {
        const stroke = getComputedStyle(el.querySelector(".contribution-ring-dashed"));
        const text = el.querySelector(".contribution-ring-centre");
        return { stroke: stroke.stroke, dash: stroke.strokeDasharray, fill: stroke.fill, text: getComputedStyle(text).color,
          surface: getComputedStyle(el.closest(".contribution-card")).backgroundColor,
          animations: el.getAnimations({ subtree: true }).length, textWidth: text.firstElementChild.getBoundingClientRect().width, circleWidth: el.querySelector("svg").getBoundingClientRect().width };
      });
      assert.notEqual(evidence.dash, "none");
      assert.equal(evidence.fill, "none");
      assert.equal(evidence.animations, 0);
      assert.ok(evidence.textWidth + 14 < evidence.circleWidth, "Unconfirmed label fits inside the dashed ring");
      neutralContrast = { dash: contrastRatio(evidence.stroke, evidence.surface), label: contrastRatio(evidence.text, evidence.surface) };
      assert.ok(neutralContrast.dash >= 3 && neutralContrast.label >= 4.5);
    }
    await fit(page);
    if (width === 390) { await refresh.blur(); await capture(page, "contributions-partial-" + key); }
    if (!baseline && width === 390 && motion === "no-preference") {
      mode = "verified-zero";
      await refresh.click();
      await page.waitForFunction(() => document.querySelector(".contribution-card progress")?.value === 0);
      assert.match(await progress.getAttribute("aria-valuetext"), /^0% of goal\./);
      assert.equal(await rrsp.locator("[data-contribution-unconfirmed]").count(), 0);
      assert.equal(await rrsp.locator(".contribution-ring-track").evaluate(el => getComputedStyle(el).strokeDasharray), "none");
      await refresh.blur(); await capture(page, "contributions-zero-" + key);
    }

    await nav.getByRole("button", { name: "Today", exact: true }).focus();
    await page.keyboard.press("Enter");
    await primary.getByRole("link", { name: "Check evidence", exact: true }).waitFor();
    if (!baseline && width < 760) assert.equal(await nav.getAttribute("data-animate"), null, "Keyboard navigation snaps immediately");
    await page.goBack();
    await page.getByRole("heading", { name: "Finances", exact: true }).waitFor();
    if (!baseline && width < 760) assert.equal(await nav.getAttribute("data-animate"), null, "Back does not replay the last pointer animation");
    measurements.push({ width, scheme, motion, firstActionBottom: Math.round(prioritize.button), summaryTop: Math.round(prioritize.summary), heroTextContrast: contrastRatio(contrast[0], contrast[1]), actionTextContrast: contrastRatio(contrast[2], contrast[3]), neutralContrast, identifiedContrast });
    await context.close();
    console.log("PASS", key, baseline ? "baseline capture" : "action hierarchy, exact navigation, ring states, overlay/focus and motion");
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  assert.deepEqual(external, []);
  await writeFile(resolve(output, "report.json"), JSON.stringify({ release: release.revision, browser: browser.version(), measurements, errors, writes, external }, null, 2));
} finally { await browser?.close(); server.close(); }
