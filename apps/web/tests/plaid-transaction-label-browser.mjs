/** Labels on corroborated existing operations only. The mobile PWA and temporary ledger use synthetic inputs. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { classifiedRows } from "../../worker/src/finance-model.ts";
import { contributionsView } from "../../worker/src/contributions-view.ts";
import { ownerClassifiedGoalDebits, sentGoalPlanIdentity } from "../../worker/src/contribution-sent-goal.ts";
import { sourceExpenseKey } from "../../worker/src/finance-source-expenses-store.ts";
import { plaidIntakeFixture } from "../../../tests/plaid-exact-intake-fixture.mjs";
import { financeSite, openOfflineFinancePage } from "./offline-finance-page.mjs";
import { openFinanceFilters, openFinanceRegister } from "./finance-filter-helpers.mjs";

const today = "2026-12-01";
const output = resolve("output/playwright/plaid-transaction-label");
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, "fixture-"));
let browser;
try {
    const { library, before, batch, updatedLabels, absentLabel } = await plaidIntakeFixture(directory);
    const preview = await library.import({ plaidLabelCollection: batch, apply: false });
    assert.equal(preview.capability, "finance-plaid-corroborated-labels-v1");
    assert.deepEqual(await library.read(), before);
    const standardPlan = { id: "test-goal", kind: "rrsp", title: "Synthetic goal", currency: "CAD", from: "2026-04-01", through: today,
        sourceOwnerId: "fiction-owner", beneficiaryId: "fiction-owner", personalGoalCents: 50000, attribution: "confirmed", retrievedAt: null,
        debitAccounts: ["card"], targetAccountId: "rrsp", verifiedTransferTransactionIds: ["subscription"],
        exactTransferDescriptions: [updatedLabels.groceries] };
    const config = { schema: 1, timezone: "UTC", daysPerMonth: 30, plans: [standardPlan], sourcePersonalGoals: [{
        planId: standardPlan.id, kind: "rrsp", ownerId: standardPlan.sourceOwnerId, beneficiaryId: standardPlan.beneficiaryId,
        planIdentitySha256: sentGoalPlanIdentity(standardPlan), beneficiaryEvidenceSha256: "a".repeat(64),
        sources: [{ accountId: "card", itemId: "fiction-item", providerAccountId: "fiction-card",
            identityFingerprint: before.data.accounts.find(a => a.id === "card").identity, ownershipEvidenceSha256: "b".repeat(64) }],
        transfers: [{ id: "subscription", outcome: "sent", evidenceSha256: "c".repeat(64) }], references: [],
    }] };
    // Synthetic source evidence for the existing, independently identified debit. No
    // coverage receipt is supplied, so changing a display label cannot establish a total.
    const sourceKey = sourceExpenseKey("account", "fiction-item", "fiction-card");
    const evidence = { source: { revision: "empty", snapshots: [] }, archives: [],
        bindings: { accounts: { [sourceKey]: "card" }, transactions: { "fiction-subscription": "subscription" } },
        ownerEvidence: { accounts: new Map([["card",sourceKey]]), pending: [],
            originals: new Map([["subscription", { sourceKey, kind: "rrsp", reference: null }]]) } };
    const rules = { version: 1, institution: "FICTION BANK", rules: [
        {source:"owner-confirmed", plan:"REER", labelEquals:updatedLabels.groceries.toUpperCase()},
        {source:"owner-confirmed", plan:"CELI", labelEquals:"SYNTHETIC SAVINGS TRANSFER"},
        {source:"owner-confirmed", plan:"REER", labelSuffix:"QX01"},
        {source:"owner-confirmed", plan:"REEE", labelSuffix:"QX02"},
    ] };
    const projection = state => contributionsView(state, config, today, true, evidence,
        ownerClassifiedGoalDebits(state, config.plans, config.sourcePersonalGoals, rules, evidence, today), true);
    browser = await chromium.launch({ headless: true,
        channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || (process.platform === "win32" ? "chrome" : undefined) });
    const { context, page, errors, unexpected } = await openOfflineFinancePage(browser, async (path, query) => {
        if (path === "/finances") return library.read();
        if (path === "/contributions/progress") {
            assert.equal(query.get("sourceGoals"), "1");
            assert.equal(query.get("ownerRules"), "1");
            return projection(await library.read());
        }
    }, today + "T12:00:00Z");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const tabs = page.getByRole("navigation", { name: "Finances", exact: true });
    const section = page.getByRole("heading", { name: "Transactions", exact: true }).locator("..");
    const search = section.getByRole("searchbox");
    async function openRegister() {
        await page.goto(financeSite + "/familyhub/?view=finances");
        await tabs.getByRole("button", { name: "Spending", exact: true }).click();
        const filters = await openFinanceFilters(page);
        await filters.getByLabel("View", { exact: true }).selectOption("custom");
        await filters.getByLabel("From", { exact: true }).fill("2026-04-01");
        await filters.getByLabel("To", { exact: true }).fill("2026-11-30");
        await filters.getByRole("button", { name: "View results" }).click();
        await openFinanceRegister(page);
    }
    async function readCounts() {
        const counts = {};
        for (const scope of ["excluded", "expenses"]) {
            await section.getByLabel("Transactions shown").selectOption(scope);
            const summary = await section.getByText(/^\d+ transaction\(s\) (?:included in|excluded from) spending/).innerText();
            counts[scope] = Number.parseInt(summary, 10);
        }
        return counts;
    }
    await openRegister();
    const initialCounts = await readCounts();
    assert.ok(initialCounts.expenses > 0);
    assert.ok(initialCounts.excluded > 0);
    await library.import({ plaidLabelCollection: batch, apply: true, expectedRevision: preview.revision, previewToken: preview.previewToken });
    const after = await library.read();
    assert.deepEqual(after.data.transactions.map(row => row.id), before.data.transactions.map(row => row.id), "No operation was inserted or replaced.");
    const unchanged = projection(before).plans[0], projected = projection(after).plans[0];
    assert.deepEqual(projected.payments, unchanged.payments, "A display name matching a contribution rule cannot create a payment.");
    assert.deepEqual(projected.sourcePersonalGoal, unchanged.sourcePersonalGoal);
    assert.deepEqual(projected.sourcePersonalGoal.payments.map(r => r.id), ["subscription"], "The distinct reviewed payment remains visible.");
    assert.equal(projected.sourcePersonalGoal.status, "partial");
    await openRegister();
    assert.deepEqual(await readCounts(), initialCounts, "Spending and excluded transaction counts stay fixed.");
    assert.ok(typeof absentLabel === "string" && absentLabel.length > 0);
    await search.fill(absentLabel);
    assert.deepEqual(await readCounts(), { excluded: 0, expenses: 0 }, "An unmatched debit has no row in either register filter.");
    for (const [id, label] of Object.entries(updatedLabels)) {
        const old = classifiedRows(before).find(row => row.id === id);
        await search.fill(label);
        const button = section.locator(".finance-register").getByRole("button");
        await button.getByText(label, { exact: true }).waitFor();
        assert.equal(await button.count(), 1);
        assert.ok((await button.innerText()).includes(old.reviewed ? "Confirmed" : "Suggestion"));
        if (id === "groceries") {
            await button.scrollIntoViewIfNeeded();
            await page.screenshot({ path: join(output, "register-390.png"), animations: "disabled" });
        }
        await button.click();
        const editor = page.getByRole("dialog", { name: "Review transaction", exact: true });
        await editor.getByText(label, { exact: true }).waitFor();
        const original = editor.getByText(/Categories and name matching use the original description/);
        assert.ok((await original.innerText()).includes(old.description), "Show the exact original statement text separately.");
        assert.equal(await editor.getByLabel("Category", { exact: true }).inputValue(), old.category);
        assert.equal(await editor.getByLabel("Transaction type", { exact: true }).inputValue(), old.nature);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        if (id === "groceries") await page.screenshot({ path: join(output, "transactions-390.png"), animations: "disabled" });
        await page.keyboard.press("Escape");
        await editor.waitFor({ state: "hidden" });
    }
    await search.fill(before.data.transactions.find(row => row.id === "groceries").description);
    await section.getByRole("button").getByText(updatedLabels.groceries, { exact: true }).waitFor();
    await tabs.getByRole("button", { name: "Contributions", exact: true }).click();
    const goal = page.getByRole("article", { name: "RRSP" });
    assert.equal(await goal.locator(".contribution-identified dd").innerText(), "$18");
    await goal.getByRole("button", { name: "History: view transfers sent" }).click();
    const sheet = page.getByRole("dialog", { name: "Transfers sent" });
    const recorded = sheet.getByRole("heading", { name: "Recorded transfers" }).locator("..");
    assert.equal(await recorded.getByRole("listitem").count(), 1);
    assert.ok((await recorded.innerText()).includes("$18.00"));
    await page.screenshot({ path: join(output, "contributions-390.png"), animations: "disabled" });
    assert.deepEqual(await library.read(), after, "Read-only navigation and label search never rewrite the ledger.");
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    await context.close();
    console.log(`PASS 390px: ${before.data.transactions.length} ledger operations before and after; register ${initialCounts.expenses} spending and ${initialCounts.excluded} excluded. Original and provider labels verified; absent debit has zero matches; automatic and manual categories and contribution allocation unchanged.`);
} finally {
    await browser?.close();
    assert.equal(dirname(directory), output);
    await rm(directory, { recursive: true, force: true });
}
