import test from "node:test";
import assert from "node:assert/strict";
import { accountVersionMonth, comparableMonthlyBalance, initialAccountSelection, sourceAccountVersions, selectAccountVersion, summarizeMonthlyAccounts, displayMonthlyCapture, historicalAccountVersions } from "../apps/web/src/finance-monthly-accounts.ts";
import { monthlyCapture, monthlyState, monthlyHistory } from "./finance-monthly-accounts-fixture.ts";
test("latest source version wins over a later legacy batch; captures are never added", () => { const s = monthlyState(), v = sourceAccountVersions(s.captures), r = selectAccountVersion(v, initialAccountSelection); assert.equal(r.month, "2026-11"); assert.equal(r.version?.origin, "source-capture"); assert.equal(summarizeMonthlyAccounts(r.version!, "", "CAD").netCents, 4875000); });
test("month and explicit date choose one autonomous version", () => { const v = sourceAccountVersions(monthlyState().captures); const old = selectAccountVersion(v, { ...initialAccountSelection, month: "2026-10" }); assert.equal(summarizeMonthlyAccounts(old.version!, "", "CAD").netCents, 4855000); const legacy = v.find(v => v.origin === "legacy-inventory")!; assert.equal(selectAccountVersion(v, { ...initialAccountSelection, month: "2026-11", versionId: legacy.id }).version?.id, legacy.id); assert.equal(summarizeMonthlyAccounts(legacy, "", "CAD").netCents, null); });
test("missing month or explicit missing capture remains unavailable, never zero or substituted", () => { const v = sourceAccountVersions(monthlyState().captures); assert.equal(selectAccountVersion(v, { ...initialAccountSelection, month: "2026-09" }).version, undefined); assert.equal(selectAccountVersion(v, { ...initialAccountSelection, month: "2026-11", versionId: "missing" }).version, undefined); });
test("currencies and exact selected account keys remain isolated", () => { const s = monthlyCapture(); s.snapshot.accounts[8].balance!.currency = "USD"; s.snapshot.accounts[8].netBalance!.currency = "USD"; const v = sourceAccountVersions([s])[0]; assert.equal(summarizeMonthlyAccounts(v, "", "CAD").netCents, 4825000); assert.equal(summarizeMonthlyAccounts(v, "", "USD").netCents, 50000); assert.equal(summarizeMonthlyAccounts(v, s.snapshot.accounts[8].sourceKey, "USD").netCents, 50000); assert.equal(summarizeMonthlyAccounts(v, "guessed-suffix", "CAD").netCents, null); });
test("assets minus signed debts equals the shared helper net without type-name inference", () => { const v = sourceAccountVersions([monthlyCapture()])[0], result = summarizeMonthlyAccounts(v, "", "CAD"); assert.equal(result.assetsCents, 5200000); assert.equal(result.debtsCents, 325000); assert.equal(result.assetsCents - result.debtsCents, result.netCents); assert.equal(result.complete, true); });
test("missing net or currency is excluded and counted; no fabricated zero", () => { const s = monthlyCapture(); s.snapshot.accounts[0].netBalance = null; s.snapshot.accounts[1].netBalance = null; s.snapshot.accounts[1].balance = null; const r = summarizeMonthlyAccounts(sourceAccountVersions([s])[0], "", "CAD"); assert.equal(r.unknownCount, 2); assert.equal(r.complete, false); assert.equal(r.netCents, 3775000); });
test("unknown coverage is a subtotal even with every numeric balance", () => { const s = monthlyCapture(); s.snapshot.coverage = "unknown"; assert.equal(summarizeMonthlyAccounts(sourceAccountVersions([s])[0], "", "CAD").complete, false); });
test("real net zero stays numeric zero", () => { const s = monthlyCapture(); s.snapshot.accounts = s.snapshot.accounts.slice(0, 1); s.snapshot.sourceAccountCount = 1; s.snapshot.accounts[0].balance!.amountCents = 0; s.snapshot.accounts[0].netBalance!.amountCents = 0; assert.equal(summarizeMonthlyAccounts(sourceAccountVersions([s])[0], "", "CAD").netCents, 0); });
test("superseded same-time revisions stay selectable but cannot win the default", () => { const old = monthlyCapture(), next = structuredClone(old); next.id = "0".repeat(64); next.snapshot.supersedesCaptureId = old.id; const v = sourceAccountVersions([next, old]); assert.equal(selectAccountVersion(v, initialAccountSelection).version?.id, next.id); assert.equal(selectAccountVersion(v, { ...initialAccountSelection, month: "2026-11", versionId: old.id }).version?.id, old.id); });
test("month boundary uses UTC consistently with displayed timestamp", () => { const s = monthlyCapture(); s.snapshot.collectedAt = "2026-11-01T00:15:00.000Z"; const r = selectAccountVersion(sourceAccountVersions([s]), initialAccountSelection); assert.equal(r.month, "2026-11"); assert.match(displayMonthlyCapture(s.snapshot.collectedAt), /Nov 1/); assert.match(displayMonthlyCapture(s.snapshot.collectedAt), /12:15:00 a.m..*UTC/); });
test("projections do not mutate captures or map identities by duplicate names", () => { const s = monthlyCapture(); s.snapshot.accounts[1].name = s.snapshot.accounts[0].name; const original = JSON.stringify(s); const rows = sourceAccountVersions([s])[0].rows; assert.equal(rows.length, 9); assert.notEqual(rows[0].id, rows[1].id); assert.equal(JSON.stringify(s), original); });

test('immutable historical values retain signs and source date, without source identity mapping',()=>{const h=monthlyHistory(),v=historicalAccountVersions(h.versions)[0];assert.equal(v.date,'2026-10-09');assert.equal(v.dateKind,'source');assert.equal(v.snapshot,undefined);assert.equal(summarizeMonthlyAccounts(v,'','CAD').netCents,4855000);assert.equal(v.rows.find(r=>r.kind==='credit')?.netCents,-125000);});

test('complete historical scope wins over partial hashes while latest source remains authoritative',()=>{const full=historicalAccountVersions(monthlyHistory().versions)[0],partial={...full,id:'z',coverage:'partial' as const,rows:full.rows.slice(0,2)};assert.equal(selectAccountVersion([partial,full],initialAccountSelection).version?.id,full.id);const source=sourceAccountVersions([monthlyCapture()])[0];source.coverage='partial';assert.equal(selectAccountVersion([full,source],initialAccountSelection).version?.id,source.id);});


test("only adjacent complete Plaid snapshots with the same identities, scope and currency can show a balance change", () => {
  const [prior,current] = monthlyState().captures;
  prior.snapshot.source="plaid"; current.snapshot.source="plaid";
  const project = () => sourceAccountVersions([prior,current]);
  let [a,b] = project();
  assert.equal(comparableMonthlyBalance(b,a,initialAccountSelection), 20000);
  assert.equal(comparableMonthlyBalance(b,a,{...initialAccountSelection,accountId:b.rows[0].id}), null);
  assert.equal(comparableMonthlyBalance(b,undefined,initialAccountSelection), null);
  assert.equal(comparableMonthlyBalance(b,{...a,superseded:true},initialAccountSelection), null);
  assert.equal(comparableMonthlyBalance(b,{...a,coverage:"partial"},initialAccountSelection), null);
  assert.equal(comparableMonthlyBalance(b,historicalAccountVersions(monthlyHistory().versions)[0],initialAccountSelection), null);
  prior.snapshot.accounts[0].netBalance=null;
  [a,b] = project();
  assert.equal(comparableMonthlyBalance(b,a,initialAccountSelection), null);
});
test("Plaid receipt month follows the device calendar without changing named archive dates",()=>{
  const r=monthlyCapture(); r.snapshot.source="plaid"; r.snapshot.collectedAt="2026-11-01T00:15:00.000Z";
  const local=new Date(r.snapshot.collectedAt), expected=local.getFullYear()+"-"+String(local.getMonth()+1).padStart(2,"0");
  const [version]=sourceAccountVersions([r]);
  assert.equal(accountVersionMonth(version),expected);
  assert.equal(selectAccountVersion([version],initialAccountSelection).month,expected);
});
