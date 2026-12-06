/** Synthetic bulk/undo acceptance. Never connects to the installed worker or real financial records. */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, mkdir, rm, cp } from "node:fs/promises";
import { join, resolve, extname, sep } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { FinanceLibrary, FinanceConflict } from "../../worker/dist/finance-library.js";
import { categoryFixture, categoryDecisions } from "../../../tests/finance-category-fixture.mjs";
import { openFinanceRegister, openFinanceFilters } from "./finance-filter-helpers.mjs";
const root = resolve("apps/web/dist"), temp = await mkdtemp(join(tmpdir(), "fh-category-browser-"));
const output = resolve("output/playwright/finance-changes"); await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname, file = resolve(root, "." + pathname.replace(/^\/familyhub/, ""));
    if (file !== root && !file.startsWith(root + sep)) return res.writeHead(403).end();
    try { res.setHeader("Content-Type", ({ ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" })[extname(file)] ?? "text/html"); res.end(await readFile(file === root || pathname.endsWith("/") ? join(root, "index.html") : file)); }
    catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const base = process.env.FAMILYHUB_TEST_BASE || `http://127.0.0.1:${server.address().port}/familyhub/`;
let browser;
try {
    browser = await chromium.launch({ ...(process.env.FAMILYHUB_TEST_BROWSER_CHANNEL ? { channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL } : {}), headless: true });
    for (const width of [320, 390, 768, 1440]) {
        let finance = new FinanceLibrary(join(temp, String(width)));
        let initial = (await finance.import({ bundle: categoryFixture(), apply: true, expectedRevision: "empty" })).state;
        for (const [id, decision] of Object.entries(categoryDecisions)) initial = await finance.decide({ id, decision, expectedRevision: initial.revision });
        const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: "dark", serviceWorkers: "block", reducedMotion: "reduce", hasTouch: width < 500 });
        const page = await context.newPage(), errors = [], requests = [];
        let mode = "normal", release, gets = 0, failGet = false;
        page.on("pageerror", error => errors.push(error.message)); page.setDefaultTimeout(10000);
        await page.clock.setFixedTime(new Date("2026-10-11T12:00:00Z"));
        await page.addInitScript(() => localStorage.setItem("familyhub.worker.v1", JSON.stringify({ Endpoint: "https://synthetic-worker.invalid", ApiKey: "synthetic-key" })));
        await context.route("https://synthetic-worker.invalid/**", async route => {
            const request = route.request(), path = new URL(request.url()).pathname;
            const reply = (body, status = 200) => route.fulfill({ status, json: body });
            if (request.method() === "OPTIONS") return reply({});
            if (path === "/finances") { gets++; if (failGet) { failGet = false; return reply({ error: "Synthetic read unavailable" }, 503); } return reply(await finance.read()); }
            if (path === "/finances/changes") {
                const action = request.postDataJSON(); requests.push(action);
                const currentMode = mode; mode = "normal";
                if (currentMode === "hold") await new Promise(resolve => { release = resolve; });
                if (currentMode === "offline") return route.abort("connectionfailed");
                if (currentMode === "old-worker") return reply({ error: "Not found" }, 404);
                try {
                    const result = await finance.change(action);
                    if (currentMode === "lost-later") {
                        await finance.decide({ id: "number", expectedRevision: result.revision, decision: { nature: "expense", category: "travel", note: "Newer independent synthetic choice" } });
                    }
                    if (currentMode.startsWith("lost")) return route.abort("connectionfailed");
                    return reply(result);
                } catch (e) { if (e instanceof FinanceConflict && e.message.startsWith("Another change was saved.")) {
                        // Shipped paired workers may still return this exact French conflict.
                        return reply({ error: "Une autre modification a été enregistrée. Rechargez la décision du PC avant de réessayer." }, 409);
                    }
                    return reply({ error: e.message }, e instanceof FinanceConflict ? 409 : 400); }
            }
            if (request.method() !== "GET") throw new Error("Unexpected synthetic write " + path);
            if (path === "/health") return reply({ status: "ok", version: "2.25.0", codex: "available" });
            if (path === "/invoices") return reply({ items: [], reconciliations: [], unmatchedReimbursements: [], setupRequired: true, accounts: [] });
            return reply({ state: "idle", accounts: [], jobs: [], schedule: null, daily: null });
        });
        await page.goto(base + "?view=finances&tab=expenses");
        await page.getByRole("heading", { name: "Where is the money going?", exact: true }).waitFor();
        const total = page.locator(".compact-finance-totals"), box = await total.boundingBox();
        assert.ok(box.height <= 120, `Total too tall: ${box.height}px at ${width}`);
        assert.equal(await total.locator(":scope > div").count(), 1);
        assert.equal(await total.evaluate(el => el.closest("section")?.querySelector(".expense-group-list") !== null), true);
        assert.doesNotMatch(await total.innerText(), /unconfirmed suggestions|transactions to review/);
        await total.getByRole("button", { name: /How spending is calculated/ }).click();
        await page.getByRole("dialog", { name: "How spending is calculated", exact: true }).getByText(/unconfirmed suggestions/).waitFor();
        await page.keyboard.press("Escape");
        await page.screenshot({ path: join(output, "total-" + width + ".png") });
        const filters = await openFinanceFilters(page);
        await filters.getByLabel("View", { exact: true }).selectOption("custom");
        await filters.getByLabel("From", { exact: true }).fill("2026-09-01");
        await filters.getByLabel("To", { exact: true }).fill("2026-09-30");
        await filters.getByLabel("Account", { exact: true }).selectOption("card");
        await filters.getByRole("button", { name: "View results" }).click();
        if (width <= 390) {
            // Give this workflow its own synthetic ledger so the legacy register scenarios retain their original state.
            const originalLedger = finance, scenarioDir = join(temp, "payment-review-" + width);
            await cp(join(temp,String(width)),scenarioDir,{recursive:true});
            finance = new FinanceLibrary(scenarioDir);
            const group = page.locator('[data-expense-group="Needs review"]');
            await group.locator("summary").click();
            await group.getByRole("button", {name:/^Uncategorized/}).click();
            const payments = page.getByRole("dialog", {name:"Payments · Uncategorized",exact:true});
            const action = payments.getByRole("button",{name:/MAPLE MARKET 01.*Change category/}).first();
            await action.waitFor();
            assert.equal(await page.locator("html").getAttribute("data-theme"),"dark");
            assert.equal(await payments.getByRole("searchbox",{name:"Search this category"}).count(),0);
            assert.equal(await payments.locator(".finance-category-overview").count(),0);
            assert.doesNotMatch(await payments.locator(".compact-heading").innerText(),/Amount, highest first/);
            const visibleLabel=action.getByText("Change category",{exact:true});
            assert.ok(await visibleLabel.isVisible());
            const capture=async (screen,name)=>{
                assert.ok(await screen.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
                await page.screenshot({path:join(output,`${name}-${width}.png`),animations:"disabled"});
            };
            await capture(payments,"payments");
            await action.focus(); await page.keyboard.press("Enter");
            const change=page.getByRole("dialog",{name:"Change category",exact:true});
            const search=change.getByRole("searchbox",{name:"Search categories"});
            await search.waitFor();
            assert.ok(await change.getByRole("button",{name:/Uncategorized Current/}).getAttribute("aria-pressed")==="true");
            await change.getByRole("button",{name:"Groceries",exact:true}).click();
            assert.equal(await change.getByRole("button",{name:"Groceries",exact:true}).getAttribute("aria-pressed"),"true");
            await capture(change,"change-category");
            await search.fill("travel");
            await change.getByRole("button",{name:"Travel",exact:true,pressed:false}).waitFor();
            await search.fill("");
            const next=change.getByRole("button",{name:"Review similar transactions",exact:true});
            await next.press("Enter");
            const review=page.getByRole("dialog",{name:"Review similar transactions",exact:true});
            await review.getByRole("heading",{name:"Original transaction"}).waitFor();
            const checks=review.getByRole("checkbox");
            for(let i=1;i<await checks.count();i++) await checks.nth(i).uncheck();
            await review.getByText("1 similar selected + original",{exact:true}).waitFor();
            await capture(review,"review-similar-selection");
            await review.getByRole("button",{name:"Change selection",exact:true}).scrollIntoViewIfNeeded();
            await capture(review,"review-similar");
            assert.equal(requests.length,0,"opening and selecting cannot write");
            await review.getByRole("button",{name:"Change selection",exact:true}).click();
            await page.waitForFunction(()=>document.activeElement?.textContent==="Review similar transactions");
            await page.keyboard.press("Escape"); await payments.waitFor();
            await page.waitForFunction(()=>document.activeElement?.hasAttribute("data-payment-id"));
            await action.press("Enter");
            await change.getByRole("button",{name:"Groceries",exact:true}).click();
            await next.click();
            await review.getByRole("button",{name:"Save original only",exact:true}).click();
            await payments.waitFor();
            assert.equal(requests.length,1); assert.equal(requests[0].id,"a"); assert.equal(requests[0].allSameName,false);
            await payments.getByText("History and undo",{exact:true}).click();
            await payments.getByRole("button",{name:"Undo 1 decision(s)",exact:true}).first().click();
            await action.waitFor(); assert.deepEqual((await finance.read()).decisions,initial.decisions);
            await action.click(); await change.getByRole("button",{name:"Groceries",exact:true}).click(); await next.click();
            for(let i=1;i<await checks.count();i++) await checks.nth(i).uncheck();
            const before=requests.length;
            await review.getByRole("button",{name:"Apply to 2 transactions",exact:true}).click(); await payments.waitFor();
            const applied=requests.slice(before);
            assert.equal(applied.length,2); assert.ok(applied.every(r=>!r.allSameName));
            const ids=new Set(applied.map(r=>r.id)); assert.ok(ids.has("a")); assert.equal(ids.size,2);
            const result=await finance.read();
            assert.deepEqual(result.data,initial.data);
            for (const row of initial.data.transactions) {
                if(!ids.has(row.id)) assert.deepEqual(result.decisions[row.id],initial.decisions[row.id]);
            }
            await payments.getByRole("button",{name:"Close category",exact:true}).click();
            finance=originalLedger;
            requests.length=0;
            await page.reload(); await page.getByRole("heading",{name:"Where is the money going?",exact:true}).waitFor();
            const reset=await openFinanceFilters(page);
            await reset.getByLabel("View",{exact:true}).selectOption("custom");
            await reset.getByLabel("From",{exact:true}).fill("2026-09-01"); await reset.getByLabel("To",{exact:true}).fill("2026-09-30");
            await reset.getByLabel("Account",{exact:true}).selectOption("card"); await reset.getByRole("button",{name:"View results"}).click();
        }
        await openFinanceRegister(page);
        const register = page.getByRole("heading", { name: "Transactions", exact: true }).locator("..").locator(".finance-register");
        const editor = page.getByRole("dialog", { name: "Change category", exact: true });
        const open = async () => { await openFinanceRegister(page); await register.getByRole("button").filter({ hasText: /MAPLE MARKET 01/ }).first().click(); await editor.waitFor(); };
        // Optional amount order retains the original classification workflow.
        await page.getByLabel("Sort transactions").selectOption("amount");
        assert.match(await register.locator(".finance-service").first().innerText(), /MAPLE MÁRKET 01/);
        const filterOptions = await page.getByLabel("Category", { exact: true }).locator("option").allTextContents();
        const alphabetical = values => [...values].sort((a, b) => a.localeCompare(b, "en-CA", { sensitivity: "base" }));
        assert.deepEqual(filterOptions.slice(1), alphabetical(filterOptions.slice(1)), "Category filter is alphabetical (French), excluding All");

        await open();
        const checkbox = editor.getByRole("checkbox", { name: /Review similar transactions/ });
        assert.equal(await checkbox.isChecked(), false);
        const editorOptions = await editor.getByLabel("Category", { exact: true }).locator("option").allTextContents();
        assert.deepEqual(editorOptions, alphabetical(editorOptions), "Editor category names are ascending alphabetical");
        await editor.getByLabel("Category", { exact: true }).selectOption("groceries");
        if (!await editor.getByLabel("Decision note").isVisible()) await editor.getByText("Note and audit", { exact: true }).click();
        await editor.getByLabel("Decision note").fill("Only this synthetic row note");
        await checkbox.check();
        assert.match(await editor.innerText(), /10 transactions to save out of 11.*all available history/s);
        await editor.getByText("Sources and evidence").click(); assert.match(await editor.innerText(), /original.csv.*SHA-256/s);
        assert.equal(await editor.evaluate(el => el.scrollWidth > el.clientWidth), false);
        await editor.screenshot({ path: join(output, "bulk-" + width + ".png") });
        mode = "hold"; const count = requests.length, beforeGets = gets;
        const saveNext = editor.getByRole("button", { name: "Save and next (10 transactions)", exact: true });
        await saveNext.evaluate(el => { el.click(); el.click(); });
        await editor.getByRole("status").filter({ hasText: "Saving on your PC" }).waitFor();
        assert.equal(await editor.getByLabel("Category", { exact: true }).isDisabled(), true);
        assert.equal(await editor.getByLabel("Transaction type", { exact: true }).isDisabled(), true);
        assert.equal(await editor.getByLabel("Decision note").isDisabled(), true);
        assert.equal(await checkbox.isDisabled(), true); assert.equal(await saveNext.isDisabled(), true);
        assert.equal(requests.length - count, 1);
        assert.equal(requests.at(-1).allSameName, true, "Save & Next submits bulk flag just like Save");
        assert.equal(requests.at(-1).expectedCount, 10);
        release();
        await editor.getByText("MAPLE MARKET 02", { exact: true }).waitFor();
        assert.equal(await editor.isVisible(), true, "Save & Next keeps the editor open");
        assert.equal(await checkbox.count(), 0, "Next unrelated merchant is not bulk-selected");
        await page.keyboard.press("Escape");
        assert.equal(gets, beforeGets, "Bulk Save & Next must not re-fetch the whole ledger");
        const saved = await finance.read(); assert.equal(saved.operations.length, 1); assert.equal(saved.operations[0].count, 10);
        assert.equal(saved.decisions.b.category, "groceries"); assert.equal(saved.decisions.usd.category, "groceries");
        for (const id of ["refund", "transfer", "repayment", "investment", "review", "duplicate", "c"]) {
            assert.equal(saved.decisions[id].nature, initial.decisions[id].nature); assert.equal(saved.decisions[id].note, initial.decisions[id].note);
        }
        await page.reload(); await page.getByRole("heading", { name: "Where is the money going?", exact: true }).waitFor();
        await openFinanceRegister(page);
        await page.getByText("Recent changes", { exact: true }).click();
        await page.getByRole("button", { name: /^Undo change to 10 transactions/ }).click();
        await page.getByRole("status").filter({ hasText: "10 previous decisions restored" }).waitFor();
        assert.deepEqual((await finance.read()).decisions, initial.decisions);
        await open(); assert.equal(await checkbox.isChecked(), false);
        await editor.getByLabel("Category", { exact: true }).selectOption("restaurants");
        if (!await editor.getByLabel("Decision note").isVisible()) await editor.getByText("Note and audit", { exact: true }).click();
        await editor.getByLabel("Decision note").fill("Synthetic lost response draft");
        mode = "lost";
        await editor.getByRole("button", { name: "Save decision", exact: true }).click();
        await editor.getByRole("alert").filter({ hasText: "Save not confirmed" }).waitFor();
        assert.equal(await editor.getByLabel("Decision note").inputValue(), "Synthetic lost response draft");
        const retryId = requests.at(-1).requestId, opCount = (await finance.read()).operations.length;
        await editor.getByRole("button", { name: "Save decision", exact: true }).click();
        await editor.waitFor({ state: "hidden" });
        assert.equal(requests.at(-1).requestId, retryId); assert.equal((await finance.read()).operations.length, opCount);
        // An external concurrent decision is retained; the displayed draft cannot overwrite it.
        await open(); await editor.getByLabel("Category", { exact: true }).selectOption("travel");
        const concurrent = await finance.read(); await finance.decide({ id: "a", expectedRevision: concurrent.revision, decision: { nature: "expense", category: "pets", note: "Newer synthetic choice" } });
        await editor.getByRole("button", { name: "Save decision", exact: true }).click();
        await editor.getByRole("alert").filter({ hasText: /Another change/ }).waitFor();
        assert.equal(await editor.getByLabel("Category", { exact: true }).inputValue(), "travel");
        assert.equal(await editor.getByRole("button", { name: "Save decision", exact: true }).isDisabled(), true);
        await editor.getByRole("button", { name: "Reload the decision from your PC and replace this draft" }).click();
        await page.getByText("Saved data was reloaded from the PC. No new bank connection was made.", { exact: true }).waitFor({ state: "attached" });
        assert.equal(await editor.getByLabel("Category", { exact: true }).inputValue(), "pets");
        assert.equal(await editor.getByLabel("Decision note").inputValue(), "Newer synthetic choice");
        await page.keyboard.press("Escape");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.deepEqual((await finance.read()).data, initial.data); assert.deepEqual(errors, []);
        if (width === 1440) {
            await open(); await editor.getByLabel("Category", { exact: true }).selectOption("restaurants");
            mode = "lost-later"; await editor.getByRole("button", { name: "Save decision", exact: true }).click();
            await editor.getByRole("alert").filter({ hasText: "Save not confirmed" }).waitFor();
            failGet = true; await editor.getByRole("button", { name: "Save decision", exact: true }).click();
            await editor.getByRole("alert").filter({ hasText: "Synthetic read unavailable" }).waitFor();
            await editor.getByRole("status").filter({ hasText: /Decision saved. Reload/ }).waitFor();
            await editor.getByRole("button", { name: "Reload the decision from your PC and replace this draft" }).click();
            await page.getByText("Saved data was reloaded from the PC. No new bank connection was made.", { exact: true }).waitFor({ state: "attached" });
            assert.equal(await editor.getByLabel("Category", { exact: true }).inputValue(), "restaurants");
            mode = "old-worker"; await editor.getByRole("button", { name: "Save decision", exact: true }).click();
            await editor.getByRole("alert").filter({ hasText: /2.25.0/ }).waitFor();
            await page.keyboard.press("Escape");
        }
        // The added category uses the same explicit single/bulk and persisted summary paths.
        await open();
        const category = editor.getByLabel("Category", { exact: true });
        assert.equal(await category.getByRole("option", { name: "Jasmine school", exact: true }).count(), 1);
        await category.selectOption("jasmine-school");
        assert.equal(await checkbox.isChecked(), false);
        await editor.getByRole("button", { name: "Save decision", exact: true }).click();
        await editor.waitFor({ state: "hidden" });
        assert.equal((await finance.read()).operations.at(-1).count, 1);
        await open(); await checkbox.check();
        await editor.getByRole("button", { name: "Apply to 11", exact: true }).click();
        await editor.waitFor({ state: "hidden" });
        const school = await finance.read();
        assert.equal(school.decisions.confirmed.category, "jasmine-school");
        assert.equal(school.decisions.refund.nature, "refund");
        assert.equal(school.decisions.repayment.nature, "repayment");
        assert.deepEqual(school.data, initial.data);
        await page.reload(); await page.getByRole("heading", { name: "Where is the money going?", exact: true }).waitFor();
        await page.locator('[data-expense-group="Family & Health"] > summary').click();
        await page.getByRole("button", { name: /^Jasmine school/ }).waitFor();
        await open(); assert.equal(await category.inputValue(), "jasmine-school");
        assert.equal(await editor.evaluate(el => el.scrollWidth > el.clientWidth), false);
        await page.keyboard.press("Escape");
        assert.deepEqual(errors, []);
        // Change one original plus one chosen match through the same reviewed entry point.
        await open(); await editor.getByLabel("Search categories").fill("Trav");
        await category.selectOption("travel"); await checkbox.check();
        const choices=editor.locator(".similar-transactions input:not(:disabled)");
        const beforeSelection=await finance.read(), firstRequest=requests.length;
        for(let i=1;i<await choices.count();i++) await choices.nth(i).uncheck();
        await editor.getByRole("button",{name:"Apply to 2",exact:true}).click();
        await editor.waitFor({state:"hidden"});
        const afterSelection=await finance.read(), applied=requests.slice(firstRequest);
        assert.equal(applied.length,2);
        assert(applied.every(request=>!request.allSameName));
        const selectedIds=new Set(applied.map(request=>request.id));
        assert.equal(selectedIds.size,2);
        for(const [id,value] of Object.entries(beforeSelection.decisions)) {
          if(!selectedIds.has(id)) assert.deepEqual(afterSelection.decisions[id],value);
        }
        assert.deepEqual(beforeSelection.data,afterSelection.data);
        console.log(`Finance changes ${width}px: bulk Save & Next, amount/category sorting, undo/retry/conflict, compact total and school persistence passed`);
        await context.close();
    }
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); await rm(temp, { recursive: true, force: true }); }
