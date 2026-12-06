/** Synthetic compact UI acceptance. All worker responses are isolated; no household or provider access. */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { join, resolve, extname, sep } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { FinanceLibrary } from "../../worker/dist/finance-library.js";
import { newContract, baselineKey, publicBaseline } from "../../worker/dist/savings-model.js";
import { trendsFixture } from "../../../tests/finance-trends-fixture.mjs";

const root = resolve("apps/web/dist"), temp = await mkdtemp(join(tmpdir(), "familyhub-compact-"));
const output = resolve("output/playwright/compact"); await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = resolve(root, "." + pathname.replace(/^\/familyhub/, ""));
    if (file !== root && !file.startsWith(root + sep)) return res.writeHead(403).end();
    try { res.setHeader("Content-Type", ({ ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" })[extname(file)] ?? "text/html"); res.end(await readFile(file === root || pathname.endsWith("/") ? join(root, "index.html") : file)); }
    catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const base = process.env.FAMILYHUB_TEST_BASE || `http://127.0.0.1:${server.address().port}/familyhub/`;
const first = { ...newContract("telecom", "synthetic-network"), name: "Synthetic internet package", provider: "TELUS", price: 120, taxesIncluded: true, needs: "Synthetic service match", cancellationFee: 0, annualLostDiscounts: 0,
    billing: { amount: 120, currency: "CAD", count: 1, unit: "months", asOf: "2026-09-05", source: "Synthetic original", taxesIncluded: true },
    services: [{ id: "network-main", name: "Synthetic internet", pricing: "documented", monthlyAmount: 120, taxesIncluded: true, source: "Synthetic original" }, { id: "network-included", name: "Synthetic included streaming", pricing: "included", monthlyAmount: null, taxesIncluded: null, source: "Synthetic original" }] };
const second = { ...newContract("subscription", "synthetic-music"), name: "Synthetic music", provider: "Spotify", price: 20, taxesIncluded: true, needs: "Synthetic music service", cancellationFee: 0, annualLostDiscounts: 0 };
const third = { ...newContract("other", "synthetic-unknown"), name: "Synthetic unknown amount", provider: "Unconfirmed source" };
const contracts = [first, second, third];
contracts.forEach(contract => { contract.updatedAt = "2026-10-10T12:00:00Z"; });
const offer = { provider: "Synthetic alternative", title: "Synthetic comparable offer", kind: "public-estimate", currentProvider: false, monthlyPrice: 80, promoMonths: 0, monthlyPriceAfterPromo: null, upfrontFees: 0, annualLostDiscounts: 0, taxesIncluded: true, comparable: true, differences: ["Synthetic service condition " + "long evidence ".repeat(35)], conditions: ["Eligibility must be confirmed from the dated source"], checkedAt: "2026-10-10T12:00:00Z", validUntil: "2026-10-31", sources: [{ title: "Synthetic offer source", url: "https://example.test/offer" }], liabilityLimit: null, collisionDeductible: null, comprehensiveDeductible: null, mortgageRate: null, termMonths: null, amortizationYears: null, rateType: "fixed", affectedContractIds: [first.id] };
const job = (contract, id, offers) => ({ id, contractId: contract.id, baselineKey: createHash("sha256").update(baselineKey(contract)).digest("hex"), baseline: publicBaseline(contract), status: "complete", createdAt: "2026-10-10T12:00:00Z", completedAt: "2026-10-10T12:01:00Z", report: { summary: "Synthetic report with all conditions retained. ".repeat(50) + " [Readable official source](https://example.test/source). " + "UNBROKEN".repeat(65), missing: ["Synthetic unresolved eligibility"], offers } });
const jobs = [job(first, "old-network", [{ ...offer, title: "Synthetic old offer" }]), job(first, "new-network", [{ ...offer, comparable: false, title: "Synthetic inapplicable offer" }, offer]), job(second, "music-job", [{ ...offer, title: "Synthetic music alternative", monthlyPrice: 10, affectedContractIds: [second.id] }]), job(third, "empty-job", [])];
jobs[0].createdAt = "2026-10-09T12:00:00Z"; jobs[0].completedAt = "2026-10-09T12:01:00Z";
let browser;
try {
    browser = await chromium.launch({ ...(process.env.FAMILYHUB_TEST_BROWSER_CHANNEL ? { channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL } : {}), headless: true });
    for (const width of [320, 390, 768, 1440]) {
        const fixture = trendsFixture();
        fixture.bundle.bankActivities.push({ ...fixture.bundle.bankActivities[0], id: "synthetic-recurring", sourceRowId: "synthetic-recurring", matchingFingerprint: "synthetic-recurring", transactionDate: "2026-09-05", descriptionOriginal: "TELUS SYNTHETIC", signedOutflowCents: 12000, debitCents: 12000, creditCents: null, accountId: "card" });
        fixture.decisions["synthetic-recurring"] = { nature: "expense", category: "other", note: "Synthetic source", updatedAt: "" };
        for (const [index, category] of ["pets", "jasmine-school", "transport", "health", "household", "other"].entries()) {
            const id = "synthetic-extra-category-" + index;
            fixture.bundle.bankActivities.push({ ...fixture.bundle.bankActivities[0], id, sourceRowId: id, matchingFingerprint: id, transactionDate: "2026-09-06", descriptionOriginal: "SYNTHETIC CATEGORY " + index, signedOutflowCents: 100 + index, debitCents: 100 + index, creditCents: null, accountId: "card" });
            fixture.decisions[id] = { nature: "expense", category, note: "Synthetic navigation fixture", updatedAt: "" };
        }
        const library = new FinanceLibrary(join(temp, String(width)));
        let finance = (await library.import({ bundle: fixture.bundle, apply: true, expectedRevision: "empty" })).state;
        for (const [id, decision] of Object.entries(fixture.decisions)) finance = await library.decide({ id, decision, expectedRevision: finance.revision });
        const before = JSON.stringify(finance), context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, serviceWorkers: "block", reducedMotion: "reduce" });
        const page = await context.newPage(), errors = [], writes = [];
        page.setDefaultTimeout(10000); page.on("pageerror", e => errors.push(e.message));
        await page.clock.setFixedTime(new Date("2026-10-11T12:00:00Z"));
        await page.addInitScript(() => localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: "https://synthetic-worker.invalid", ApiKey: "synthetic-key" })));
        await context.route("https://synthetic-worker.invalid/**", async route => {
            const request = route.request(), path = new URL(request.url()).pathname;
            const reply = body => route.fulfill({ json: body });
            if (request.method() === "OPTIONS") return reply({});
            if (request.method() !== "GET") { writes.push(path); return route.fulfill({ status: 403, json: { error: "No mutation in this test" } }); }
            if (path === "/finances") return reply(finance);
            if (path === "/groceries") return reply({ records: [] });
            if (path === "/notifications") return route.fulfill({ status: 503, json: { error: "Synthetic notification server unavailable" } });
            if (path === "/savings/contracts") return reply({ records: contracts.map(contract => ({ contract, revision: "synthetic-" + contract.id })) });
            if (path === "/savings/research") return reply({ jobs, schedule: null, daily: null });
            if (path === "/health") return reply({ status: "ok", codex: "available", version: "2.24.0" });
            if (path === "/invoices") return reply({ items: [], reconciliations: [], unmatchedReimbursements: [], setupRequired: true, accounts: [] });
            return reply({ state: "idle", accounts: [], jobs: [] });
        });
        const click = async locator => width < 500 ? locator.tap() : locator.click();
        const overflow = async locator => assert.equal(await locator.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
        const bounded = async dialog => {
            await overflow(dialog);
            assert(await dialog.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; }), "Dialog stays inside viewport");
        };
        await page.goto(base + "?view=finances&tab=expenses");
        await page.getByRole("heading", { name: "Where is the money going?", exact: true }).waitFor();
        assert.equal(await page.locator(".shell-tools button").count(),0,"No global header bell occupies the content header");
        assert.equal(await page.getByLabel("View", { exact: true }).inputValue(), "month");
        const tabs = await page.locator(".finance-tabs button").evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
        assert(tabs.every(top => Math.abs(top - tabs[0]) < 2), "Tabs remain on one line");
        assert.equal(await page.locator(".bottom-nav button").count(), 5);
        assert.deepEqual(await page.locator(".finance-spending-period").getByRole("button").allTextContents(), ["Yearly","Monthly","Weekly"]);
        const periodTabs = await page.locator(".finance-spending-period").evaluate(el=>{
            const row=el.getBoundingClientRect(), parent=el.parentElement.getBoundingClientRect(), tabs=[...el.querySelectorAll("button")].map(button=>button.getBoundingClientRect().width);
            return {left:Math.abs(row.left-parent.left),right:Math.abs(row.right-parent.right),equal:Math.abs(tabs[0]-tabs[1])<1};
        }); assert(periodTabs.equal && periodTabs.left<2 && periodTabs.right<2);
        assert.equal(await page.getByRole("button",{name:"View transactions",exact:true}).count(),0);
        const categories = page.locator(".finance-expense-charts > section").first();
        const groups=categories.locator('[data-expense-group]');
        assert(await groups.count()>1);
        assert.equal(await categories.locator('[data-finance-bar]:visible').count(),0);
        const more=groups.first().locator('summary');
        await more.focus(); await page.keyboard.press('Enter');
        const breakdown=groups.first().locator('[data-finance-bar]');
        await breakdown.first().waitFor();
        await breakdown.first().click();
        const payments = page.getByRole("dialog", { name: /^Payments/ });
        await payments.waitFor(); await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.closest(".finance-more-categories"));
        await click(more);

        const filters = page.getByRole("button", { name: /^Filters/ }), filterDialog = page.getByRole("dialog", { name: "Finance filters", exact: true });
        assert.equal(await filterDialog.isVisible(), false);
        const total = await page.locator(".finance-totals").first().innerText();
        const periods=page.getByRole("group",{name:"Spending period"});
        await periods.getByRole("button",{name:"Yearly",exact:true}).click();
        await page.getByRole("region",{name:"Yearly savings"}).waitFor();
        await periods.getByRole("button",{name:"Monthly",exact:true}).click();
        await page.getByRole("region",{name:"Monthly savings"}).waitFor();
        assert.equal(await page.locator(".finance-totals").first().innerText(),total);
        for (let i = 0; i < 3; i++) {
            await click(filters); await bounded(filterDialog); assert.equal(await filters.getAttribute("aria-expanded"), "true");
            await page.keyboard.press("Shift+Tab"); assert.equal(await filterDialog.getByRole("button", { name: "View results" }).evaluate(el => el === document.activeElement), true);
            await page.keyboard.press("Tab"); assert.match(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), /Close:/);
            await page.keyboard.press("Escape"); await page.waitForFunction(() => document.activeElement?.textContent?.startsWith("Filters"));
        }
        await click(filters); await filterDialog.getByLabel("View", { exact: true }).selectOption("year"); await filterDialog.getByRole("button", { name: "View results" }).click();
        assert.equal(await page.getByRole("button",{name:"Yearly",exact:true}).getAttribute("aria-pressed"),"true");
        await page.getByRole("button",{name:"Previous year",exact:true}).waitFor();
        await page.getByRole("region",{name:"Yearly savings"}).waitFor();
        await page.getByText("Monthly breakdown",{exact:true}).click();
        assert.equal(await page.locator(".yearly-spending-breakdown tbody tr").count(),12);
        await page.getByText("Monthly breakdown",{exact:true}).click();
        await click(filters); await filterDialog.getByLabel("View", { exact: true }).selectOption("month"); await filterDialog.getByLabel("Month", { exact: true }).selectOption("9"); await filterDialog.getByRole("button", { name: "View results" }).click();
        assert.equal(await page.locator(".finance-totals").first().innerText(), total);
        const info = page.getByRole("button", { name: "Information: How spending is calculated", exact: true });
        const headingAmount = await page.locator(".finance-category-total strong").boundingBox();
        const helpIcon = await info.boundingBox();
        assert.ok(Math.abs(headingAmount.y + headingAmount.height / 2 - helpIcon.y - helpIcon.height / 2) < 2, "Spending help shares the total row");
        await click(info); const infoDialog = page.getByRole("dialog", { name: "How spending is calculated", exact: true }); await bounded(infoDialog);
        assert.match(await infoDialog.innerText(), /Principal and interest/); await page.keyboard.press("Escape"); assert(await info.evaluate(el => el === document.activeElement));
        await page.screenshot({ path: join(output, `finances-${width}.png`) });
        const operations = page.locator('.finance-operations-panel');
        await click(filters); const registerAction=filterDialog.getByRole('button',{name:'Transaction register'}); await registerAction.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.activeElement?.id === 'finance-operations-title');
        await page.getByRole('button', { name: 'Back to spending', exact: true }).click();
        for (let repeat = 0; repeat < 3; repeat++) {
            await click(filters); await filterDialog.getByRole('button',{name:'Transaction register'}).click();
            await page.getByRole('heading', { name: 'Transactions', exact: true }).waitFor();
            assert.equal(await categories.isVisible(), false, 'Operation screen isolates the list');
            await overflow(operations);
            await operations.getByLabel('Search', { exact: true }).fill('SYNTHETIC');
            await operations.getByLabel('Sort transactions').selectOption('amount');
            await operations.getByLabel('Sort transactions').selectOption('date');
            await page.getByRole('button', { name: 'Back to spending', exact: true }).click();
            await page.waitForFunction(() => document.activeElement?.id === 'finance-scope-toggle');
            assert.equal(await categories.isVisible(), true);
        }
        await click(filters); await filterDialog.getByRole('button',{name:'Transaction register'}).click();
        assert.equal(await operations.getByLabel('Search', { exact: true }).inputValue(), 'SYNTHETIC', 'Back retains list filters');
        await page.screenshot({ path: join(output, `operations-${width}.png`) });
        await page.getByRole('button', { name: 'Back to spending', exact: true }).click();
        await page.getByRole('button', { name: 'Accounts', exact: true }).click();
        await page.getByRole('heading', { name: 'Received balances' }).waitFor();
        assert.match(await page.locator('.finance-view').innerText(), /Contributions are amounts paid in/);
        await page.screenshot({ path: join(output, `investments-${width}.png`) });

        await page.goto(base + "?view=savings");
        await page.getByRole("button", { name: /Open contract: Synthetic internet package/ }).waitFor();
        assert.equal(await page.locator(".shell-tools button").count(),0);
        await page.getByRole("button",{name:"Previous month",exact:true}).click();
        const disclosure = page.locator(".saved-comparisons > summary"), paid = page.getByRole("region", { name: "Payments during the period, tax included" });
        await page.waitForFunction(() => document.querySelector(".saved-comparisons .count-badge")?.textContent === "3");
        const paidBefore = await paid.innerText(); assert.match(paidBefore, /120\.00/);
        assert.equal(await page.locator(".recurring-package-service").count(), 0);
        const contractButton=page.getByRole("button",{name:"Open contract: Synthetic internet package",exact:true});
        for(let repeat=0;repeat<3;repeat++){
          await contractButton.focus();await page.keyboard.press("Enter");
          const contractPanel=page.getByRole("dialog",{name:"Contract · Synthetic internet package",exact:true});await contractPanel.waitFor();
          assert.equal(await contractPanel.locator('[data-service-id="network-included"]').count(),1);
            assert.match(await contractPanel.locator('[data-service-id="network-main"]').innerText(),/120\.00.*documented amount/);
            assert.match(await contractPanel.innerText(),/Phone and internet/);
            if(repeat===0){
              await contractPanel.getByRole('button',{name:'Edit',exact:true}).click();
              await page.getByRole('dialog',{name:'Edit contract',exact:true}).waitFor();
              await page.keyboard.press('Escape');await contractPanel.waitFor();
              await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-savings-edit'));
              assert.equal(await contractPanel.getByRole('button',{name:'Edit',exact:true}).evaluate(el=>el===document.activeElement),true,'Closing the editor returns focus to its contract action');
              await contractPanel.screenshot({path:join(output,`contract-${width}.png`)});
            }
            if(repeat===1){
              await contractPanel.getByRole('button',{name:'Compare public offers',exact:true}).click();
              await page.getByRole('dialog',{name:'Compare public offers',exact:true}).waitFor();
              await page.goBack();await contractPanel.waitFor();
              await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-savings-research'));
            }
          if(repeat===1)await page.goBack();else await page.keyboard.press("Escape");
          await contractPanel.waitFor({state:"hidden"});await page.waitForFunction(()=>document.activeElement?.classList.contains("recurring-package"));
        }
        await click(disclosure); assert.equal(await page.locator(".saved-comparison-list > button").count(), 3);
        await page.keyboard.press("Escape"); assert(await disclosure.evaluate(el => el === document.activeElement));
        await page.locator(".savings-toolbar select").selectOption("telecom"); assert.equal(await page.locator(".count-badge").filter({ hasText: /^1$/ }).count(), 1);
        await page.locator(".savings-toolbar select").selectOption("all"); assert.equal(await paid.innerText(), paidBefore);
        await click(disclosure);
        const lead = page.getByRole("button", { name: "Comparison for Synthetic internet package", exact: true });
        await lead.waitFor(); assert.match(await lead.innerText(), /2 offer/); assert.doesNotMatch(await lead.innerText(), /\$/);
        const result = page.getByRole("dialog", { name: "Synthetic internet package: comparison", exact: true });
        for (let i = 0; i < 3; i++) {
            await click(lead); await bounded(result);
            assert.equal(await result.getByLabel("Result history").inputValue(), "new-network");
            const chosen = result.locator('[id="comparison-offer-new-network-1"]');
            assert.equal(await chosen.getAttribute("open"), "");
            await chosen.locator(":scope > summary").click(); assert.equal(await chosen.getAttribute("open"), null);
            await page.keyboard.press("Enter"); assert.equal(await chosen.getAttribute("open"), "");
            assert.match(await chosen.innerText(), /Eligibility and conditions/);
            assert.equal(await chosen.getByRole("link", { name: "Synthetic offer source" }).getAttribute("href"), "https://example.test/offer");
            await chosen.getByText("Eligibility and conditions", { exact: true }).click(); assert.match(await chosen.innerText(), /Eligibility must be confirmed/);
            await chosen.getByText("Eligibility and conditions", { exact: true }).click();
            await page.keyboard.press("Escape"); await page.waitForFunction(() => document.activeElement?.classList.contains("comparison-lead"));
        }
        await click(lead); await result.locator(".comparison-context > summary").click(); await overflow(result.locator(".sheet-content"));
        assert.equal(await result.getByRole("link", { name: "Readable official source" }).getAttribute("href"), "https://example.test/source");
        await result.locator(".comparison-context > summary").click();
        await result.getByLabel("Result history").selectOption("old-network");
        assert.equal(await result.locator(".saved-offer").count(), 1); assert.match(await result.locator(".saved-offer > summary").innerText(), /Synthetic old offer/);
        await result.getByLabel("Result history").selectOption("new-network"); await result.locator(".saved-offer > summary").nth(1).click();
        await result.screenshot({ path: join(output, `comparison-${width}.png`) }); await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /Comparison for Synthetic music/ }).click();
        assert.equal(await page.getByRole("dialog", { name: "Synthetic music: comparison" }).getByLabel("Result history").inputValue(), "music-job"); await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /Open contract: Synthetic internet package/ }).click(); await page.getByRole("button", { name: "View comparison", exact: true }).click();
        await page.keyboard.press("Escape"); await page.getByRole("dialog", { name: "Contract · Synthetic internet package", exact: true }).waitFor();
        await page.waitForFunction(() => document.activeElement?.hasAttribute("data-savings-results"));
        assert.equal(await page.getByRole("button", { name: "View comparison", exact: true }).evaluate(el => el === document.activeElement), true, "Contract result link regains focus");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.classList.contains("recurring-package"));
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({ path: join(output, `services-${width}.png`), fullPage: true });
        await page.getByRole("button", { name: "Projects", exact: true }).filter({ visible: true }).click(); await page.locator(".project-tiles").getByRole("button", { name: "Groceries", exact: true }).click(); await page.getByRole("heading", { name: "Groceries", exact: true }).waitFor(); assert.match(page.url(), /view=groceries/);
        await page.getByRole("button", { name: "More", exact: true }).filter({ visible: true }).click(); assert.equal(await page.locator(".other-link strong").filter({ hasText: /^Groceries$/ }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Open notifications", exact: true }).count(), 0); await click(page.getByRole("button", { name: /^Notifications\b/ })); assert.match(page.url(), /view=notifications/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.deepEqual(writes, []); assert.equal(JSON.stringify(await library.read()), before); assert.deepEqual(errors, []);
        await context.close(); console.log(`PASS compact controls, comparison evidence/focus/touch and direct navigation at ${width}px`);
    }
} finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); await rm(temp, { recursive: true, force: true }); }
