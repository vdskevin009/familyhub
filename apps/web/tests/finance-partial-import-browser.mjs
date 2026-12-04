/** First-load acceptance through the built PWA. Only local static files and synthetic GET responses are served. */
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { financeFixture } from "../../../tests/finance-fixture.mjs";
import { parseFinancePreparation } from "../../worker/dist/finance-import.js";
import { contributionRingFixture, sentGoalFixture } from "./contribution-ring-fixtures.mjs";

const site = "http://localhost:41378", worker = "https://fixture.invalid", root = resolve(process.env.FAMILYHUB_BROWSER_DIST || "apps/web/dist");
const output = resolve("output/playwright/finance-partial-import");
await mkdir(output, { recursive: true });
const transactionGap = {
    from: "2026-09-01", through: "2026-11-25", expected: 12, received: 10, added: 2,
    alreadyRecorded: 6, pending: 1, excluded: 1, reasons: ["missing-rows", "ambiguous-identity"],
};
const goalGap = { ...transactionGap, from: "2030-01-01", through: "2030-01-03" };
const ledger = { schema: 1, revision: "fixture", importedAt: null, decisions: {}, decisionHistory: [], imports: [],
    data: parseFinancePreparation(financeFixture()), transactionGaps: [transactionGap] };
ledger.transactionRefreshes = [{ retrievedAt: "2026-11-25T18:00:00Z", run: transactionGap }];
ledger.data.transactions.push({ ...ledger.data.transactions.find(row => row.id === "groceries"),
    id: "new-synthetic-expense", fingerprint: "new-synthetic-expense", date: "2026-11-03", outflowCents: 724 });
const contributions = contributionRingFixture("verified-zero");
const completeRrsp = contributions.plans[0].sourcePersonalGoal;
contributions.plans[0].sourcePersonalGoal = sentGoalFixture("rrsp", contributions.plans[0].personalGoalCents, null, "partial");
contributions.transactionGaps = [goalGap];
contributions.plans[0].from = "2029-12-01";
contributions.plans[1].from = "2030-01-04";
const browser = await chromium.launch({ headless: true,
    channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || (process.platform === "win32" ? "chrome" : undefined) });
try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block" });
    const page = await context.newPage(), errors = [], unexpected = [];
    await page.clock.setFixedTime(new Date("2030-01-04T18:00:00Z"));
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.message));
    await context.addInitScript(endpoint => localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: endpoint, ApiKey: "fixture" })), worker);
    await context.route("**/*", async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin === site && req.method() === "GET" && url.pathname.startsWith("/familyhub/")) {
            const file = resolve(root, url.pathname.slice("/familyhub/".length) || "index.html");
            if (!file.startsWith(root + sep)) throw Error("Invalid fixture asset path");
            try {
                const body = await readFile(file);
                const contentType = ({ ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" })[extname(file)] || "application/octet-stream";
                return route.fulfill({ body, contentType });
            } catch { return route.fulfill({ status: 404 }); }
        }
        if (url.origin !== worker || !["GET", "OPTIONS"].includes(req.method())) {
            unexpected.push(req.method() + " " + url.origin);
            return route.abort();
        }
        const headers = { "access-control-allow-origin": site, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "x-familyhub-key" };
        if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        const json = url.pathname === "/finances" ? ledger : url.pathname === "/contributions/progress" ? contributions :
            url.pathname === "/health" ? { status: "ok", capabilities: [] } : { accounts: [], items: [], jobs: [], state: "idle" };
        return route.fulfill({ json, headers });
    });
    const notice = page.getByRole("region", { name: "Partial transaction import" });
    const details = notice.getByRole("button", { name: "Details", exact: true });
    await page.goto(site + "/familyhub/?view=contributions");
    await notice.waitFor();
    const rrsp = page.getByRole("article", { name: "RRSP" }), resp = page.getByRole("article", { name: "RESP" });
    assert.equal(await rrsp.locator(".contribution-identified dd").innerText(), "Not established");
    assert.equal(await rrsp.getByRole("progressbar").count(), 0);
    assert.equal(await resp.getByRole("progressbar").count(), 1, "A nonoverlapping plan retains its confirmed coverage.");
    assert.equal(await details.getAttribute("aria-expanded"), "false");
    await details.focus();
    await page.keyboard.press("Enter");
    assert.equal(await details.getAttribute("aria-expanded"), "true");
    const counts = await notice.locator("dl div").evaluateAll(rows => Object.fromEntries(rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])));
    assert.deepEqual(counts, { Expected: "12", Received: "10", "Newly recorded": "2", "Already recorded": "6", Pending: "1", Excluded: "1" });
    assert.ok(await notice.getByText(/Source transfer:/).isVisible());
    assert.ok(await notice.getByText(/Matching:/).isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: join(output, "mobile-contributions.png") });
    await details.click();
    await rrsp.getByRole("button", { name: "History: view transfers sent" }).click();
    const remaining = page.getByRole("dialog").locator("dl div").filter({ has: page.getByText("Remaining to send", { exact: true }) });
    assert.equal(await remaining.locator("dd").innerText(), "Not established");
    await page.keyboard.press("Escape");
    await page.goto(site + "/familyhub/?view=finances&tab=expenses");
    await page.locator(".finance-category-total").waitFor();
    const spending = page.locator(".finance-category-total");
    assert.match(await spending.innerText(), /7\.24/);
    const monthNav = page.locator(".finance-scope .finance-month-rail");
    await monthNav.getByRole("button", { name: "Previous month" }).click();
    await monthNav.getByRole("button", { name: "Next month" }).click();
    assert.match(await spending.innerText(), /7\.24/);
    await notice.getByRole("button", { name: "Details" }).waitFor();
    await page.screenshot({ path: join(output, "mobile-spending.png") });
    const tabs = page.getByRole("navigation", { name: "Finances", exact: true });
    await tabs.getByRole("button", { name: "Trends" }).click();
    await page.locator("[data-trend-actual]").waitFor();
    assert.equal(await page.locator("[data-trend-actual]").getAttribute("data-trend-actual"), "724");
    ledger.transactionGaps = [];
    ledger.transactionRefreshes = [{ retrievedAt: "2026-12-16T18:00:00Z",
        run: { ...transactionGap, through: "2026-12-15", received: 12, added: 4, alreadyRecorded: 7, excluded: 0, reasons: [] } }];
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await notice.waitFor({ state: "hidden" });
    assert.equal(await page.locator("[data-trend-actual]").getAttribute("data-trend-actual"), "724", "Recovering coverage retains newer observations.");
    await tabs.getByRole("button", { name: "Spending" }).click();
    assert.match(await spending.innerText(), /7\.24/);
    await monthNav.getByRole("button", { name: "Next month" }).click();
    assert.match(await spending.innerText(), /Not established/);
    assert.doesNotMatch(await spending.innerText(), /Full period observed|\$0\.00/);
    await tabs.getByRole("button", { name: "Accounts" }).click();
    assert.equal(await notice.count(), 0);
    await tabs.getByRole("button", { name: "Contributions" }).click();
    await notice.waitFor();
    // The UI can clear the warning only when refreshed state from the worker clears it.
    contributions.transactionGaps = [];
    contributions.plans[0].sourcePersonalGoal = completeRrsp;
    await page.getByRole("button", { name: "Refresh contributions", exact: true }).click();
    await rrsp.getByRole("progressbar").waitFor();
    assert.equal(await notice.count(), 0);
    assert.match(await rrsp.locator(".contribution-identified dd").innerText(), /\$0\b/);
    // The latest posted Plaid row can be newer than the separate account snapshot.
    ledger.transactionRefreshes = [];
    ledger.plaidSyncHead = "a".repeat(64);
    ledger.data.transactions.push({ ...ledger.data.transactions.find(row => row.id === "groceries"),
        id: "plaid:" + "c".repeat(64), fingerprint: "c".repeat(64), date: "2029-06-15",
        description: "SAFEWAY FIXTURE CHECKPOINT", sources: [{name: "Plaid Transactions"}], outflowCents: 1923 });
    for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(site + "/familyhub/?view=finances&tab=expenses");
        await page.getByRole("button", {name: "Filters", exact: true}).first().click();
        await page.getByRole("button", {name: "Transaction register", exact: true}).click();
        await page.getByRole("heading", {name: "Transactions", exact: true}).waitFor();
        const payment = page.locator(".finance-register").getByText("SAFEWAY FIXTURE CHECKPOINT", {exact: true});
        await payment.first().waitFor();
        assert.equal(await payment.count(), 1, "One posted transaction, visible in its actual month");
        await page.screenshot({path:join(output, "plaid-sync-register-" + width + ".png")});
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    console.log("PASS 390x844: first-load partial details, scoped contribution goals, missing amount unknown, spending, trends, unaffected accounts, refreshed coverage.");
} finally {
    await browser.close();
}
