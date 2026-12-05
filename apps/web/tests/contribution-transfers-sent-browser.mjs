/** Built PWA + read-only worker projection of isolated, synthetic statement and provider imports. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { readContributionsView } from "../../worker/dist/contributions-view.js";
import { prepareOwnerGoalFixture } from "../../../tests/owner-goal-fixture.mjs";
import { financeSite, openOfflineFinancePage } from "./offline-finance-page.mjs";

const output = resolve("output/playwright/contribution-transfers-sent");
await mkdir(output, { recursive: true });
const tempRoot = await realpath(tmpdir());
const browser = await chromium.launch({ headless: true,
    channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || (process.platform === "win32" ? "chrome" : undefined) });
const cardMoney = cents => cents % 100 === 0 ? money(cents).replace(/\.00$/, '') : money(cents);
const modes = ["clean", "mixed", "partial-at-goal", "empty", "wrong-bank", "no-policy"];
const money = cents => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);

try {
    for (const mode of modes) {
        const directory = await mkdtemp(join(tempRoot, "familyhub-owner-goal-browser-"));
        try {
            const fixtureMode = mode === "partial-at-goal" ? "mixed" : mode === "no-policy" ? "clean" : mode;
            const fixture = await prepareOwnerGoalFixture(directory, fixtureMode);
            if (mode === "partial-at-goal") {
                for (const p of fixture.config.plans) p.personalGoalCents = p.kind === "rrsp" ? 4375 : 2650;
                await writeFile(fixture.configFile, JSON.stringify(fixture.config));
            }
            if (mode === "no-policy") await unlink(fixture.policyFile);
            const state = await fixture.ledger.read();
            const ledgerFile = join(directory, "finances", "ledger.json");
            const originalLedger = await readFile(ledgerFile);
            assert.ok(fixture.config.plans.every(p => !state.data.accounts.some(a => a.id === p.targetAccountId)));
            for (const width of [320, 390]) {
                const reads = [];
                const { context, page, errors, unexpected } = await openOfflineFinancePage(browser, async (path, params) => {
                    if (path === "/finances") return state;
                    if (path === "/contributions/progress") {
                        reads.push(params.toString());
                        return readContributionsView(directory, await fixture.ledger.read(), new Date(fixture.retrievedAt),
                            params.get("sourceGoals") === "1", params.get("ownerRules") === "1");
                    }
                }, fixture.retrievedAt);
                try {
                    await page.setViewportSize({ width, height: 844 });
                    await page.goto(financeSite + "/familyhub/?view=finances");
                    await page.getByRole("button", {name: "Contributions", exact: true}).click();
                    for (const kind of ["rrsp", "resp"]) {
                        const card = page.getByRole("article", {name: kind.toUpperCase(), exact: true});
                        const button = card.getByRole("button", {name: "History: view transfers sent"});
                        await button.waitFor();
                        const total = kind === "rrsp" ? 4375 : 2650;
                        const sent = mode === "empty" ? 0 : ["wrong-bank", "no-policy"].includes(mode) ? null : total;
                        const complete = mode === "empty" || mode === "clean";
                        const plan = fixture.config.plans.find(p => p.kind === kind);
                        await card.locator(".contribution-identified dd").filter({hasText:sent === null ? "Not established" : cardMoney(sent)}).waitFor(); assert.equal(await card.locator(".contribution-identified dd").innerText(), sent === null ? "Not established" : cardMoney(sent));
                        assert.equal(await card.getByRole("progressbar").count(), complete ? 1 : 0);
                        const toggle = card.locator(".contribution-amount-toggle");
                        assert.equal(await toggle.locator("strong").innerText(), sent !== null ? cardMoney(Math.max(0, plan.personalGoalCents - sent)) : "Not established");
                        if (!complete && sent !== null) assert.match(await toggle.innerText(), /^Remaining/);
                        await toggle.click();
                        if (mode === "mixed" || mode === "partial-at-goal") {
                            assert.doesNotMatch(await card.innerText(), /Partial transfer history/);
                            assert.equal(await card.getByText(/A matching transfer is pending/).count(), 0, "Specific source limitations stay in the transfer details");
                        }
                        if (!complete) assert.doesNotMatch(await card.innerText(), /goal reached|goal exceeded/i);
                        if (sent === null) assert.doesNotMatch(await card.innerText(), /\$0\.00|\b0%/);
                        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
                        await button.focus(); await page.keyboard.press("Enter");
                        const sheet = page.getByRole("dialog", {name: "Transfers sent", exact: true});
                        await sheet.waitFor();
                        if (mode === "mixed" || mode === "partial-at-goal") {
                            await sheet.getByText("Coverage information",{exact:true}).click(); await sheet.getByText(/Partial transfer history/).waitFor();
                            const limitations = sheet.getByRole("list").filter({hasText: /A matching transfer is pending/});
                            assert.equal(await limitations.count(), kind === "rrsp" ? 1 : 0);
                        }
                        assert.doesNotMatch(await sheet.textContent(), /receipt by the plan|receiving account|bank receipt|other contribution records|inferred allocation/i);
                        const rows = sheet.locator(".contribution-payments li");
                        const expected = !sent ? [] : kind === "rrsp"
                            ? [["2026-10-12", "$11.25"], ["2026-10-11", "$32.50"]]
                            : [["2026-10-13", "$26.50"]];
                        assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(node =>
                            [node.querySelector("time").dateTime, node.querySelector("strong").textContent])), expected);
                        if (sent === 0) await sheet.getByText(/No eligible transfers were sent/).waitFor();
                        if (sent === null) await sheet.getByText(/records do not establish a transfer total/).waitFor();
                        if (mode === "mixed" && kind === "rrsp") await page.screenshot({path: join(output, "mixed-detail-" + width + ".png")});
                        await page.keyboard.press("Escape"); await sheet.waitFor({state:"hidden"});
                        assert.ok(await button.evaluate(el => el === document.activeElement));
                    }
                    const refresh = page.getByRole("button", {name:"Refresh contributions", exact:true});
                    const beforeRefresh = reads.length;
                    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === "/contributions/progress" && r.request().method() === "GET"), refresh.click()]);
                    await page.waitForFunction(() => document.querySelector(".contribution-refresh")?.getAttribute("aria-disabled") === "false");
                    assert.equal(reads.length, beforeRefresh + 1);
                    assert(reads.every(query => query === "sourceGoals=1&ownerRules=1"));
                    if (mode === "mixed") await page.screenshot({path: join(output, "mixed-" + width + ".png")});
                    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
                    console.log("PASS", width, mode, "Finances to both personal goals, recorded transfers and read-only refresh");
                } finally { await context.close(); }
            }
            assert.deepEqual(await readFile(ledgerFile), originalLedger);
        } finally {
            const actual = await realpath(directory); assert.equal(dirname(actual), tempRoot);
            await rm(actual, {recursive:true, force:true});
        }
    }
} finally { await browser.close(); }
