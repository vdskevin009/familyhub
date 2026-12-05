/** Synthetic browser acceptance for contribution goals; never accesses bank or worker data. */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { once } from "node:events";
import { contributionRingFixture } from "./contribution-ring-fixtures.mjs";

const root = resolve(process.env.FAMILYHUB_BROWSER_DIST || "apps/web/dist");
const output = resolve("output/playwright/" + (process.env.CONTRIBUTIONS_TEST_THEME_CSS ? "contribution-goals-dark-token-check" : "contribution-goals"));
await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const file = resolve(root, "." + pathname.replace(/^\/familyhub/, ""));
  if (!pathname.startsWith("/familyhub/") || (file !== root && !file.startsWith(root + sep))) return res.writeHead(403).end();
  try {
    const bytes = await readFile(file === root || pathname.endsWith("/") ? join(root, "index.html") : file);
    res.setHeader("Content-Type", ({ ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" })[extname(file)] || "text/html");
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const base = origin + "/familyhub/";
const fake = "https://synthetic-worker.invalid";
let browser;
const measurements = [];
try {
  browser = await chromium.launch({ headless: true, channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || (process.platform === "win32" ? "chrome" : undefined) });
  const matrix = [[320, "no-preference"], [390, "no-preference"], [390, "reduce"], [768, "no-preference"], [1440, "no-preference"]];
  for (const [width, motion] of matrix) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, locale: width === 390 && motion === "reduce" ? "en-CA" : "fr-CA", serviceWorkers: "block", reducedMotion: motion, colorScheme: motion === "reduce" ? "dark" : "light" });
    const page = await context.newPage(), errors = [], allWrites = [], unexpected = [];
    page.setDefaultTimeout(9000); page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(endpoint => localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: endpoint, ApiKey: "fixture-only" })), fake);
    let mode = "ready";
    let releaseRequest;
    const requested = [];
    await context.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== fake) { unexpected.push(url.hostname); return route.abort(); }
      const headers = { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "x-familyhub-key" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() !== "GET") { allWrites.push(req.method() + ":" + url.pathname); return route.abort(); }
      if (url.pathname === "/health") return route.fulfill({ json: { status: "ok", capabilities: [] }, headers });
      if (url.pathname === "/finances") return route.fulfill({ json: { schema: 1, revision: "empty", data: null, imports: [], decisions: {}, decisionHistory: [] }, headers });
      if (url.pathname !== "/contributions/progress") return route.fulfill({ json: { items: [], records: [], jobs: [], state: "idle" }, headers });
      requested.push(mode);
      if (releaseRequest) await releaseRequest;
      const fixture = contributionRingFixture(["cadence","multi-series","ambiguous-series"].includes(mode) ? "partial" : mode);
      if (mode === "cadence") {
        fixture.evaluatedOn = "2030-02-01";
        const days = ["2030-01-04","2030-01-11","2030-01-18","2030-01-25","2030-02-01"];
        fixture.plans[0].deadline = "2030-02-16";
        Object.assign(fixture.plans[0].sourcePersonalGoal,{sentCents:4375,payments:days.map((date,i)=>({date,id:"cadence-"+i,amountCents:875}))});
      }
      if (mode==="multi-series" || mode==="ambiguous-series") {
        fixture.evaluatedOn="2030-02-01";
        const days=["2029-12-07","2029-12-14","2029-12-21","2029-12-28","2030-01-04","2030-01-11","2030-01-18","2030-01-25","2030-02-01",
                    "2029-12-04","2029-12-19","2030-01-01","2030-01-15","2030-01-30"];
        if(mode==="ambiguous-series") days.push("2030-01-30");
        const payments=days.map((date,i)=>({id:"synthetic-rhythm-"+i,date,amountCents:650}));
        Object.assign(fixture.plans[0],{from:"2029-12-01",deadline:"2030-02-16"});
        Object.assign(fixture.plans[0].sourcePersonalGoal,{sentCents:days.length*650,payments});
      }
      if (["ready", "increase"].includes(mode)) { fixture.plans[0].from = "2029-05-01"; fixture.plans[1].from = "2030-01-01"; }
      // Simulate an unchanged older worker serving its known French display rationale.
      if (mode === "ready") fixture.plans[0].inferredPayments[0].rationale = "Même référence de destination que des virements antérieurs explicitement attribués. Réception bancaire non vérifiée.";
      return route.fulfill({ status: mode === "offline" ? 503 : 200, json: fixture, headers });
    });
    const rrsp = page.locator(".contribution-card").filter({has:page.getByRole("heading",{name:"RRSP",exact:true})});
    const resp = page.locator(".contribution-card").filter({has:page.getByRole("heading",{name:"RESP",exact:true})});
    const rings = page.locator("[data-contribution-ring]");
    const neutralRings = page.locator("[data-contribution-unconfirmed]");
    const identifiedRings = page.locator("[data-contribution-identified]");
    const refresh = page.getByRole("button", { name: "Refresh contributions", exact: true });
    const show = rrsp.getByRole("button", { name: "History: view transfers sent", exact: true });
    const progress = rrsp.getByRole("progressbar");
    const dialog = page.getByRole("dialog");
    const reload = async state => {
      mode = state;
      const response = page.waitForResponse(res => res.request().method() === "GET" && res.url() === fake + "/contributions/progress?sourceGoals=1&ownerRules=1");
      await refresh.click();
      await response;
      await page.waitForFunction(() => document.querySelector(".contribution-refresh")?.getAttribute("aria-disabled") === "false");
    };
    const words = locator => locator.innerText().then(content => content.replace(/\s+/g, " "));
    async function sampleRing(final, from = 0) {
      const frames = await page.evaluate(async final => {
        const sampled = [];
        const start = performance.now();
        return new Promise((done, fail) => {
          function sample() {
            const ring = document.querySelector("[data-contribution-ring]");
            const number = Number(ring?.querySelector(".contribution-ring-number")?.textContent.replace(/[^0-9.]/g, ""));
            const arc = ring?.querySelector("[data-ring-fill]");
            if (Number.isFinite(number) && arc) sampled.push({ number, sweep: 100 - parseFloat(getComputedStyle(arc).strokeDashoffset) });
            if (number === Math.round(final) && arc && Math.abs(100 - parseFloat(getComputedStyle(arc).strokeDashoffset) - final) < .005) return done(sampled);
            if (performance.now() - start > 3000) return fail(new Error("Goal animation did not finish"));
            requestAnimationFrame(sample);
          }
          sample();
        });
      }, final);
      assert.ok(frames.every(({ number, sweep }) => Math.abs(number - sweep) <= .51), JSON.stringify(frames));
      const inFlight = frames.filter(({ number }) => number > from && number < final);
      assert.equal(inFlight.length > 0, motion === "no-preference" && from < final);
      return inFlight.length;
    }
    let releaseCold;
    releaseRequest = new Promise(resolve => { releaseCold = resolve; });
    await page.goto(base + "?view=contributions");
    const busyCards = page.locator(".contribution-card[aria-busy=true]");
    await busyCards.first().waitFor();
    assert.equal(await busyCards.locator(".card-skeleton").count(), 3);
    assert.equal(await busyCards.first().locator(".card-skeleton").evaluate(e => e.getAnimations().length), motion === "reduce" ? 0 : 1);
    assert.doesNotMatch(await busyCards.first().innerText(), /loading/i);
    releaseCold(); releaseRequest = null;
    await show.waitFor();
    assert.equal(await busyCards.count(), 0);
    assert.equal(await rrsp.getByText("Behind pace", { exact: true }).count(), 1);
    assert.equal(await resp.getByText("On track", { exact: true }).count(), 1);
    await sampleRing(37.5);
    assert.equal(await page.locator("html").getAttribute("lang"), "en-CA", "System/browsing language must not override the product language");
    assert.equal(await page.getByRole("heading", { name: "RRSP", exact: true }).count(), 1);
    assert.equal(await page.getByRole("heading", { name: "RESP", exact: true }).count(), 1);
    if (process.env.CONTRIBUTIONS_TEST_FONT) await page.addStyleTag({ content: "body { font-family: " + process.env.CONTRIBUTIONS_TEST_FONT + " !important; }" });
    if (process.env.CONTRIBUTIONS_TEST_THEME_CSS) {
      await page.addStyleTag({ path: process.env.CONTRIBUTIONS_TEST_THEME_CSS });
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    }
    assert.equal(await rings.count(), 2);
    assert.equal(await neutralRings.count(), 0);
    assert.equal(await identifiedRings.count(), 0);
    assert.equal(await progress.getAttribute("value"), "37.5");
    assert.equal(await rrsp.locator(".contribution-ring-centre").innerText(), "38%");
    const order = await rrsp.evaluate(card => card.querySelector(".contribution-ring").getBoundingClientRect().left >= card.querySelector(".contribution-summary").getBoundingClientRect().right);
    assert.ok(order, "Goal amounts sit to the left of the ring");
    assert.equal(await progress.getAttribute("aria-label"), "RRSP: progress toward your personal goal");
    assert.match(await progress.getAttribute("aria-valuetext"), /^37\.5% of goal\./);
    assert.match(await words(rrsp), /\$1,500\b.+\$2,500\b/);
    assert.equal(await page.locator(".contributions-view").getByRole("heading", { name: "Contributions", exact: true }).count(), 0);
    const toggle = rrsp.locator(".contribution-amount-toggle");
    await toggle.focus();
    assert.match(await toggle.innerText(), /Remaining\s+\$2,500\b/);
    assert.equal(await toggle.locator(".contribution-amount-value").evaluate(el => getComputedStyle(el).animationName), motion === "reduce" ? "none" : "contribution-value-in");
    await page.keyboard.press("Space");
    assert.match(await toggle.innerText(), /Personal goal\s+\$4,000\b/);
    const compactHistory = await show.boundingBox();
    assert.ok(compactHistory.height >= 44 && compactHistory.width >= 44 && compactHistory.width < 105, "History stays a compact labeled action");
    assert.equal(await show.innerText(), "History");
    const footer = await rrsp.locator(".contribution-card-footer").boundingBox();
    const toggleBox = await toggle.boundingBox();
    assert.ok(toggleBox.height >= 44 && toggleBox.x + toggleBox.width <= compactHistory.x && Math.abs(toggleBox.y - compactHistory.y) < 2);
    assert.ok(footer.y > (await rrsp.locator(".contribution-ring").boundingBox()).y);
    assert.match(await words(resp), /40\s*%/);
    assert.equal(await rrsp.locator("time").count(), 0, "History remains in the detail sheet");
    assert.doesNotMatch(await words(rrsp), /\$123\.45|\$400\.00/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const contrast = await rrsp.evaluate(el => {
      const text = getComputedStyle(el.querySelector(".contribution-ring-number"));
      const card = getComputedStyle(el);
      const fill = getComputedStyle(el.querySelector("[data-ring-fill]"));
      const track = getComputedStyle(el.querySelector(".contribution-ring-track"));
      const l = value => value.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => { const x = n / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0);
      const ratio = (a,b) => (Math.max(l(a),l(b)) + .05) / (Math.min(l(a),l(b)) + .05);
      return { centre: ratio(text.color, card.backgroundColor), arc: ratio(fill.stroke, track.stroke) };
    });
    assert.ok(contrast.centre >= 4.5);
    assert.ok(contrast.arc >= 3);
    const geometry = await page.locator(".contribution-cards").evaluate(el => ({
      height: Math.round(el.getBoundingClientRect().height),
      detailActionBottoms: [...el.querySelectorAll(".contribution-open")].map(button => Math.round(button.getBoundingClientRect().bottom))
    }));
    if (motion === "no-preference") await page.screenshot({ path: resolve(output, "goals-" + width + ".png") });
    await show.focus(); await page.keyboard.press("Enter");
    await dialog.waitFor();
    const recorded = dialog.locator("section").filter({ has: page.getByRole("heading", { name: "Recorded transfers" }) });
    assert.equal(await recorded.getByRole("listitem").count(), 1);
    assert.match(await words(recorded), /\$1,500\.00/);
    assert.doesNotMatch(await dialog.textContent(), /bank receipt|bank has not confirmed|receiving account|receipt by the plan|other contribution records|inferred allocation|forecast weekly|Réception bancaire/i);
    assert.equal(await dialog.getByText(/Estimated additional transfers/).count(), 0, "One payment cannot establish a cadence");
    for (const key of ["Tab", "Shift+Tab", "Tab", "Tab"]) {
      await page.keyboard.press(key); assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
    }
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
    assert.ok(await show.evaluate(el => el === document.activeElement));

    mode = "increase";
    let resolveRequest;
    releaseRequest = new Promise(resolve => { resolveRequest = resolve; });
    await refresh.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-disabled") === "true");
    await page.keyboard.press("Enter");
    resolveRequest(); releaseRequest = null;
    await page.waitForFunction(() => document.querySelector(".contribution-card progress")?.value === 40);
    assert.ok(await refresh.evaluate(el => el === document.activeElement));
    assert.equal(requested.filter(x => x === "increase").length, 1, "Pending refresh blocks a second Enter without dropping focus");
    const countAtChange = await sampleRing(40, 37.5);
    await reload("increase");
    await page.waitForFunction(() => document.querySelector(".contribution-card progress")?.value === 40);
    assert.equal(await rrsp.locator("[data-ring-fill]").evaluate(el => el.getAnimations().length), 0, "Equal authoritative refresh is not animated");

    if (width === 390) {
      for (const [state, label] of [["verified-zero", /^0\s*%/], ["tiny-real", /^<\s*0\.01\s*%/], ["near-target", /^<\s*100\s*%/], ["at-target", /^100\s*%/], ["near-over", /^>\s*100\s*%/], ["exceeded", /^125\s*%/]]) {
        await reload(state);
        await page.waitForFunction(re => new RegExp(re).test(document.querySelector(".contribution-card progress")?.getAttribute("aria-valuetext") || ""), label.source);
        assert.match(await progress.getAttribute("aria-valuetext"), label);
        if (state === "near-target") assert.doesNotMatch(await words(rrsp), /goal reached|goal exceeded/i);
        if (state === "at-target") {
          assert.match(await words(rrsp), /goal reached/i);
          await rrsp.locator(".contribution-ring-centre .goal-reached-check").waitFor();
          assert.equal(await rrsp.locator(".goal-reached-check").count(), 1);
          assert.equal(await rrsp.locator("[data-contribution-ring]").getAttribute("data-goal-tone"), "reached");
        }
        if (state === "exceeded") {
          assert.equal(await progress.getAttribute("value"), "100", "The ring saturates, while the text still reports 125%");
          assert.match(await words(rrsp), /goal (?:reached|exceeded)/i);
        }
        if (state === "verified-zero") {
          assert.equal(await rrsp.locator(".contribution-identified dd").innerText(), "$0");
          assert.equal(await progress.getAttribute("value"), "0");
          assert.equal(await neutralRings.count(), 0, "Verified zero has the regular solid ring and numeric semantics");
          assert.equal(await rrsp.locator(".contribution-ring-track").evaluate(el => getComputedStyle(el).strokeDasharray), "none");
        }
      }
    }
    // Historical envelopes may carry a positive recipient value, projected payments, inferred
    // allocation and source dates. None can stand in for a missing outgoing projection.
    for (const [state, title, neutralCount, subtotalCount] of [
      ["partial", "Transfers observed", 0, 2],
      ["partial-empty", "Not established", 2, 0],
      ["old-sent", "Not established", 2, 0], ["legacy-ready", "Not established", 2, 0], ["legacy-authority", "Not established", 1, 0],
      ["legacy-both", "Not established", 2, 0], ["legacy-unknown-beneficiary", "Not established", 2, 0],
      ["legacy-zero", "Not established", 1, 0], ["source-unavailable", "Not established", 2, 0],
      ["no-goal", "Private goal not configured", 0, 0], ["malformed", "Data unavailable", 0, 0],
      ["offline", "Data unavailable", 0, 0],
    ]) {
      await reload(state);
      await rrsp.getByText(title).first().waitFor();
      assert.equal(await rings.count(), 0, state);
      assert.equal(await neutralRings.count(), neutralCount, state);
      assert.equal(await identifiedRings.count(), subtotalCount, state);
      assert.equal(await progress.count(), 0, state);
      assert.doesNotMatch(await words(rrsp), /goal reached|goal exceeded|remaining to send/i, state);
      if (subtotalCount) {
        const ring = rrsp.locator("[data-contribution-identified]");
        await ring.locator(".contribution-ring-number").filter({hasText:/38%/}).waitFor(); assert.equal(await ring.locator(".contribution-ring-number").evaluate(e => e.firstChild.textContent), "38%");
        assert.equal(await ring.locator(".contribution-ring-centre > :not(.contribution-ring-number)").count(), 0);
        assert.doesNotMatch(await words(rrsp), /Partial transfer history/);
        assert.equal(await ring.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
      } else {
        assert.doesNotMatch(await words(rrsp), /[0-9]%|\$0\.00|\$1,500\.00|\$123\.45|\$400\.00/, state);
      }
      if (state.startsWith("legacy-") || state === "old-sent") {
        await show.click();
        await dialog.waitFor();
        assert.doesNotMatch(await dialog.textContent(), /bank receipt|bank has not confirmed|receiving account|receipt by the plan|other contribution records|inferred allocation|forecast weekly|\$1,500\.00/i);
        assert.equal(await dialog.locator(".contribution-payments time").count(), 0);
        assert.ok((await dialog.locator("summary").allTextContents()).every(label => ["Weekly plan assumption","Coverage information"].includes(label)));
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
    }
    await reload("ready");
    await show.waitFor(); assert.equal(await rings.count(), 2);
    assert.equal(await rrsp.locator("[data-ring-fill]").evaluate(el => el.getAnimations().length), 0, "A lost/unknown source invalidates the animation baseline");
    const more = page.getByRole("button", { name: "More", exact: true }); await more.last().click();
    await page.getByRole("button", { name: "Finances", exact: true }).last().click();
    await page.getByRole("button", { name: "Contributions", exact: true }).click(); await show.waitFor();
    await page.goBack(); await page.getByRole("heading", { name: "More", exact: true }).waitFor();
    await page.goForward(); await page.getByRole("button", { name: "Contributions", exact: true }).click(); await show.waitFor();
    await reload("known-type-only");
    for (const [kind, amount] of [["RRSP","$17.50"],["RESP","$11.25"],["TFSA","$8.25"]]) {
      const card = page.getByRole("article", {name:kind, exact:true});
      assert.equal(await card.getByRole("progressbar").count(), 0);
      if (kind !== "TFSA") {
        assert.doesNotMatch(await words(card), /without a goal assignment|View unassigned transfers/i);
        assert.equal(await card.getByText(amount, {exact:true}).count(), 0);
        assert.equal(await card.locator("[data-contribution-unconfirmed]").count(),1);
        continue;
      }
      await card.getByText(amount, {exact:true}).waitFor();
      assert.doesNotMatch(await words(card), /Partial transfer history/);
      assert.doesNotMatch(await words(card), /personal goal|%|remaining/i);
      const details = card.getByRole("button",{name:"History: view transfers sent",exact:true});
      await details.focus(); await page.keyboard.press("Enter"); await dialog.waitFor();
      assert.deepEqual(await dialog.locator(".contribution-payments strong").allTextContents(),[amount]);
      assert.deepEqual(await dialog.locator("p time").evaluateAll(nodes=>nodes.map(n=>n.dateTime)),["2030-01-01","2030-01-04"]);
      await page.keyboard.press("Escape"); await dialog.waitFor({state:"hidden"});
      assert.ok(await details.evaluate(el=>document.activeElement===el));
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    if (width <= 390) {
      await page.getByRole("heading", {name:"Finances", exact:true}).click();
      await page.evaluate(()=>scrollTo({top:0,behavior:"instant"}));
      await page.screenshot({path:resolve(output,`posted-transfers-${width}-${motion}.png`),fullPage:true});
    }
    await page.clock.setFixedTime(new Date("2030-02-01T12:00:00Z"));
    await reload("cadence");
    await rrsp.getByText("Estimated additional transfers: $17.50").waitFor();
    const remainingToggle = rrsp.locator(".contribution-amount-toggle");
    await remainingToggle.focus();
    assert.match(await remainingToggle.innerText(),/Remaining/);
    assert.match(await remainingToggle.getAttribute("aria-label"),/3,956.25/);
    await rrsp.locator(".estimated-ring-arc").waitFor({ state: "visible" });
    await show.click(); await dialog.getByRole("button",{name:"Estimated",exact:true}).click();
    assert.equal(await dialog.locator(".estimate-schedule li").count(),2);
    await page.keyboard.press("Escape");
    for (const [example,count] of [["multi-series",2],["ambiguous-series",1]]) {
      await reload(example); await show.focus(); await page.keyboard.press("Enter");
      const months=dialog.locator(".contribution-payments details");
      assert.equal(await months.first().evaluate(el=>el.open),true);
      assert.equal(await months.nth(1).evaluate(el=>el.open),false);
      if (example==="multi-series" && width<=390) await dialog.screenshot({path:resolve(output,`history-recorded-${width}-${motion}.png`)});
      await dialog.getByRole("button",{name:"Estimated",exact:true}).click();
      assert.equal(await dialog.locator(".estimate-schedule h4").count(),count);
      if (example==="multi-series" && width<=390) await dialog.screenshot({path:resolve(output,`history-estimated-${width}-${motion}.png`)});
      await page.keyboard.press("Escape");
    }
    if(width <= 390) await rrsp.screenshot({path:resolve(output,`estimated-rrsp-${width}-${motion}.png`)});
    await reload("no-tfsa-observation");
    const tfsa = page.getByRole("article",{name:"TFSA",exact:true});
    await tfsa.getByText("Not established",{exact:true}).waitFor();
    assert.doesNotMatch(await words(tfsa), /\$0\.00|%/);
    assert.deepEqual(errors, []); assert.deepEqual(allWrites, []); assert.deepEqual(unexpected, []);
    measurements.push({ width, motion, locale: width === 390 && motion === "reduce" ? "en-CA" : "fr-CA", contrast, geometry, countAtChange, workerRequests: requested.length, writes: allWrites.length });
    await context.close();
    console.log("PASS", width, motion, "goal ring states, actuals/history, contrast, focus and refresh animation");
  }
  await writeFile(resolve(output, "report.json"), JSON.stringify({ browser: browser.version(), measurements }, null, 2));
} finally { await browser?.close(); server.close(); }
