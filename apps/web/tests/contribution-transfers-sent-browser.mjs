/** First-load RRSP and RESP acceptance with fictional ledger rows, the actual worker projection and the built PWA. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { contributionsView } from "../../worker/dist/contributions-view.js";
import { respSentFixture } from "../../../tests/resp-sent-goal-fixture.mjs";
import { financeSite, openOfflineFinancePage } from "./offline-finance-page.mjs";

const output = resolve("output/playwright/contribution-transfers-sent");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true,
    channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || (process.platform === "win32" ? "chrome" : undefined) });
const scenarios = [
    { mode: "complete", status: "complete" },
    { mode: "partial", status: "partial" },
    { mode: "partial-at-goal", status: "partial" },
    { mode: "empty", status: "complete" },
    { mode: "unavailable", status: "unavailable" },
    { mode: "no-policy", status: "unavailable" },
];
const expectedPlans = [
    { kind: "resp", goal: 25000, identified: { id: "sent-one", date: "2026-04-12", amountCents: 9000 } },
    { kind: "rrsp", goal: 10000, identified: { id: "retirement-one", date: "2026-04-13", amountCents: 4500 } },
];
const money = cents => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
try {
    for (const { mode, status } of scenarios) {
        const { state, config, today, goalEvidence } = respSentFixture(mode === "partial-at-goal" ? "partial" : mode);
        if (mode === "partial-at-goal") {
            for (const plan of config.plans) {
                plan.personalGoalCents = expectedPlans.find(candidate => candidate.kind === plan.kind).identified.amountCents;
            }
        }
        if (mode === "no-policy") delete config.sourcePersonalGoals;
        const result = contributionsView(state, config, today, true, goalEvidence);
        assert.ok(config.plans.every(plan => !state.data.accounts.some(a => a.id === plan.targetAccountId)),
            "This fixture must establish both goals without a destination account in the register.");
        const reads = [];
        const { context, page, errors, unexpected } = await openOfflineFinancePage(browser, (path, params) => {
            if (path === "/finances") return state;
            if (path === "/contributions/progress") {
                reads.push([...params.entries()]);
                return contributionsView(state, config, today, params.get("sourceGoals") === "1", goalEvidence);
            }
        }, today + "T18:00:00Z");
        try {
            // Both the existing Finances tab and the saved Contributions link open a fresh page.
            const entry = mode === "partial" ? "?view=contributions" : "?view=finances&tab=contributions";
            await page.goto(financeSite + "/familyhub/" + entry);
            for (const { kind, goal: defaultGoal, identified } of expectedPlans) {
                const target = mode === "partial-at-goal" ? identified.amountCents : defaultGoal;
                const plan = result.plans.find(p => p.kind === kind);
                const goal = plan?.sourcePersonalGoal;
                const sent = mode === "empty" ? 0 : status === "unavailable" ? null : identified.amountCents;
                const remaining = status === "complete" ? target - sent : null;
                assert.equal(goal?.basis, "verified-outgoing-transfers");
                assert.equal(goal.status, status);
                assert.equal(goal.sentCents, sent);
                assert.equal(goal.remainingCents, remaining);
                assert.deepEqual(goal.payments, sent ? [identified] : []);
                const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: kind.toUpperCase(), exact: true }) });
                const action = card.getByRole("button", { name: "View transfers sent", exact: true });
                await action.waitFor();
                await card.getByText("Transfers sent", { exact: true }).waitFor();
                if (plan.beneficiaryName) assert.ok(await card.getByText(plan.beneficiaryName, { exact: true }).isVisible());
                const visible = await card.innerText();
                assert.doesNotMatch(visible, /not\s+confirmed|beneficiary needs confirmation|destination|credited|tax receipt|contribution room/i);
                if (sent === null) {
                    assert.match(visible, /Not established/);
                    assert.doesNotMatch(visible, /\$0\.00|\b0%/);
                } else {
                    assert.ok(visible.includes(money(sent)));
                    assert.ok(visible.includes(String(100 * sent / target) + "%"));
                }
                if (remaining !== null) assert.ok(visible.includes(money(remaining)));
                if (status === "partial") {
                    assert.match(visible, /Partial/i);
                    assert.ok(!visible.includes(money(target - sent)), "A subtotal cannot certify the remaining amount.");
                    assert.doesNotMatch(visible, /Goal (reached|exceeded)/i);
                }
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
                assert.deepEqual(reads, [[["sourceGoals", "1"]]], "The first GET requests the source-only projection.");
                if (kind === "resp") await page.screenshot({ path: join(output, mode + ".png") });
                await action.focus();
                await page.keyboard.press("Enter");
                const sheet = page.getByRole("dialog", { name: "Transfers sent", exact: true });
                await sheet.waitFor();
                assert.ok(await sheet.getByText(/Receipt by the plan and tax treatment require separate evidence/).isVisible());
                const recorded = sheet.locator("section").filter({ has: page.getByRole("heading", { name: "Recorded transfers", exact: true }) });
                assert.equal(await recorded.getByRole("listitem").count(), sent ? 1 : 0);
                if (sent) {
                    const payment = recorded.getByRole("listitem").filter({ has: page.locator('time[datetime="' + identified.date + '"]') });
                    assert.ok((await payment.innerText()).includes(money(sent)));
                } else if (status === "complete") {
                    assert.ok(await sheet.getByText(/No eligible transfers were sent/).isVisible());
                } else {
                    assert.ok(await sheet.getByText(/records do not establish a transfer total/).isVisible());
                }
                await page.keyboard.press("Escape");
                await sheet.waitFor({ state: "hidden" });
                assert.ok(await action.evaluate(el => el === document.activeElement));
            }
            const refresh = page.getByRole("button", { name: "Refresh contributions", exact: true });
            await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === "/contributions/progress" && response.request().method() === "GET"),
                refresh.click(),
            ]);
            await page.waitForFunction(() => document.querySelector(".contributions-view button[aria-disabled]")?.getAttribute("aria-disabled") === "false");
            assert.deepEqual(reads, [[["sourceGoals", "1"]], [["sourceGoals", "1"]]]);
            if (mode === "partial") {
                for (const {kind, identified} of expectedPlans) {
                    const card = page.getByRole("article", {name:kind.toUpperCase(), exact:true});
                    await card.getByRole("button", {name:"View transfers sent"}).click();
                    const sheet = page.getByRole("dialog", {name:"Transfers sent"});
                    assert.equal(await sheet.getByRole("listitem").filter({has:page.locator('time[datetime="' + identified.date + '"]')}).count(), 1);
                    await page.keyboard.press("Escape");
                    await sheet.waitFor({state:"hidden"});
                }
            }
            assert.deepEqual(errors, []);
            assert.deepEqual(unexpected, []);
            console.log("PASS 390x844 RRSP and RESP Transfers sent, first load and detail: " + mode);
        } finally {
            await context.close();
        }
    }
} finally {
    await browser.close();
}
