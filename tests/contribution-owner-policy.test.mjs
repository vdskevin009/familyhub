import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeInstitutionName, ownerRuleDestination, readOwnerTransferRules } from "../apps/worker/src/contribution-owner-rules.ts";

function fixturePolicy() {
    return { version: 1, institution: "  Fiction   Credit Union  ", rules: [
        { plan: "REER", source: "owner-confirmed", labelEquals: "SYNTHETIC RETIREMENT PLAN" },
        { plan: "CELI", source: "owner-confirmed", labelEquals: "SYNTHETIC SAVINGS PLAN" },
        { plan: "REER", source: "owner-confirmed", labelSuffix: "FICTRET" },
        { plan: "REEE", source: "owner-confirmed", labelSuffix: "FICTEDU" },
    ] };
}

async function store(t) {
    const directory = await mkdtemp(join(tmpdir(), "familyhub-fictional-owner-policy-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(join(directory, "finance"));
    const file = join(directory, "finance", "plaid-td-transfer-rules.json");
    return {
        read: () => readOwnerTransferRules(directory),
        save: policy => writeFile(file, JSON.stringify(policy)),
        saveRaw: text => writeFile(file, text),
    };
}

test("the four reviewed rules classify whole labels and structured destination suffixes independently of file order", async t => {
    const input = fixturePolicy();
    input.rules.reverse();
    const fixture = await store(t);
    assert.equal(await fixture.read(), null);
    await fixture.save(input);
    const rules = await fixture.read();
    assert.equal(rules.institution, normalizeInstitutionName(" fiction credit   union "));
    assert.notEqual(rules.institution, normalizeInstitutionName("Fiction Credit Union Other"));
    assert.equal(normalizeInstitutionName("  "), null);
    for (const [label, expected] of [
        [" synthetic    retirement plan ", "rrsp"],
        ["SYNTHETIC SAVINGS PLAN", "tfsa"],
        ["FX001 TFR-TO LONGFICTRET", "rrsp"],
        ["fx002 tfr-to longfictedu", "resp"],
        ["SYNTHETIC RETIREMENT PLAN ADDENDUM", null],
        ["UNRELATED PURCHASE FICTRET", null],
        ["FX003 TFR-TO FICTEDUREVERSAL", null],
        [null, null],
    ]) {
        assert.equal(ownerRuleDestination(rules, label), expected);
    }
});

test("incomplete, duplicated and unreviewed private rule sets produce the same redacted error", async t => {
    const fixture = await store(t);
    const invalid = /^Error: Private contribution rules are unavailable or invalid\.$/;
    for (const alter of [
        p => p.rules.pop(),
        p => p.rules.push({ ...p.rules[0], labelEquals: "FIFTH SYNTHETIC LABEL" }),
        p => { p.rules[2].plan = "CELI"; },
        p => { p.rules[1].plan = "REER"; },
        p => { p.rules[1].labelEquals = p.rules[0].labelEquals; },
        p => { p.rules[2].labelSuffix = p.rules[3].labelSuffix; },
        p => { p.rules[0].labelEquals = p.rules[2].labelSuffix; },
        p => { p.rules[0].source = "unreviewed"; },
        p => { p.rules[0].labelSuffix = "EXTRA"; },
        p => { p.rules[2].labelSuffix = "X"; },
        p => { p.rules[1].labelEquals = "  unnormalized   label "; },
        p => { p.version = 2; },
        p => { p.institution = " "; },
    ]) {
        const input = fixturePolicy();
        alter(input);
        await fixture.save(input);
        await assert.rejects(fixture.read(), invalid);
    }
    for (const content of ["invalid input", "x".repeat(65_537)]) {
        await fixture.saveRaw(content);
        await assert.rejects(fixture.read(), invalid);
    }
});

test("individually valid selectors cannot resolve a row that matches twice", async t => {
    const fixture = await store(t);
    const input = fixturePolicy();
    input.rules[0].labelEquals = "FX005 TFR-TO LONGFICTEDU";
    await fixture.save(input);
    let rules = await fixture.read();
    assert.equal(ownerRuleDestination(rules, input.rules[0].labelEquals), "ambiguous");
    assert.equal(ownerRuleDestination(rules, "FX006 TFR-TO DIFFERENTFICTEDU"), "resp");
    input.rules[0].labelEquals = "FX007 TFR-TO LONGFICTRET";
    await fixture.save(input);
    rules = await fixture.read();
    assert.equal(ownerRuleDestination(rules, input.rules[0].labelEquals), "ambiguous");
});
