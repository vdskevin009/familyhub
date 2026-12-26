import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = await mkdtemp(join(tmpdir(), 'familyhub-bc-collector-'));
process.env.FAMILYHUB_WORKER_DATA = directory;
const { parsePortalPages, savePortalSnapshot, blueCrossAuthCookies, blueCrossSessionMarker, openBlueCrossMember } = await import('../apps/worker/dist/bluecross-collector.js');
const { claimPreparationPortals } = await import('../apps/worker/dist/claim-preparation.js');
const { initializeInvoices, initializeBlueCrossStatus, getBlueCrossStatus, syncBlueCrossPortal, planBlueCrossUpsert } = await import('../apps/worker/dist/invoices.js');
const { buildReconciliationSnapshot } = await import('../apps/worker/dist/reconciliation.js');
const { BlueCrossHistoryUnavailableError } = await import('../apps/worker/dist/bluecross-history-failure.js');

test('history collection starts on the trusted member home once, with no alternate entry after a challenge', async () => {
  const requests = [];
  await openBlueCrossMember({ goto: async url => { requests.push(url); return { status: () => 403 }; } });
  assert.deepEqual(requests, ['https://service.pac.bluecross.ca/member/']);
  assert.equal(requests[0], claimPreparationPortals['blue-cross']);
});

test('private session state excludes cookies from unrelated domains', () => {
  const cookies = [
    { domain: 'service.pac.bluecross.ca', name: 'synthetic-session' },
    { domain: '.pac.bluecross.ca', name: 'synthetic-parent' },
    { domain: 'pac.bluecross.ca.example.org', name: 'unrelated' },
    { domain: 'other.example.org', name: 'unrelated' }
  ];
  assert.deepEqual(blueCrossAuthCookies(cookies).map(cookie => cookie.name), ['synthetic-session', 'synthetic-parent']);
  assert.equal(blueCrossSessionMarker('https://service.pac.bluecross.ca', 'synthetic-profile'), 'synthetic-profile');
  assert.equal(blueCrossSessionMarker('https://other.example.org', 'synthetic-profile'), null);
  assert.equal(blueCrossSessionMarker('https://service.pac.bluecross.ca', ''), null);
});

const row = (service = 'Physiotherapy Treatment', paid = 80) => ({ service, paid });
function table(rows, grandPaid = rows.reduce((sum, item) => sum + item.paid, 0), grandClaimed = rows.length * 100) {
  const claimed = rows.length * 100;
  const paid = rows.reduce((sum, item) => sum + item.paid, 0);
  return `<table id="grdClaimsGrid"><thead><tr><th>Amount Claimed</th><th>Amount Paid</th></tr></thead><tbody>${rows.map((item, index) => `<tr rowId="${index}"><td>Sep 03, 2026</td><td>Jasmine Wing</td><td>${item.service}</td><td>$100.00</td><td>$${item.paid.toFixed(2)}</td><td>Sep 10, 2026</td><td>Details</td></tr>`).join('')}</tbody><tfoot><tr><td></td><td></td><td><div>Page Total</div><div>Grand Total</div></td><td><div>$${claimed.toFixed(2)}</div><div>$${grandClaimed.toFixed(2)}</div></td><td><div>$${paid.toFixed(2)}</div><div>$${grandPaid.toFixed(2)}</div></td></tr></tfoot></table>`;
}
const collection = rows => parsePortalPages([{ html: table(rows), hasNext: false }]);
const base = collection([row()]);
const initial = planBlueCrossUpsert([], base).items[0];
const expense = { ...initial, Id: 'test-expense', DocumentRole: 'expense', DocumentType: 'receipt', Insurer: null,
  Provider: 'Physiotherapy Treatment', ReimbursedAmount: null, DetectedAmount: 100, NeedsReview: false, Confidence: 99 };
const old = { ...initial, Id: 'old-claim', ClaimedService: 'Dental exam', Provider: 'Blue Cross · Dental exam' };
const seed = { items: [expense, old], corrections: [], decisions: [],
  matchDecisions: [{ reimbursementId: initial.Id, expenseId: expense.Id, decision: 'confirmed', at: '2026-09-11T00:00:00Z' }],
  unmatchedDecisions: [{ reimbursementId: old.Id, decision: 'ignored', at: '2026-09-11T00:00:00Z', reason: 'no-expense-match' }],
  workflowRecords: [{ ExpenseDocumentId: expense.Id, ManualStatus: 'closed', AutomaticStatus: 'open', ChangedAt: '2026-09-11T00:00:00Z', History: [] }],
  reviews: [], accounts: {} };
const legacy = structuredClone(seed);
delete legacy.items[0].AttentionLevel;
await writeFile(join(directory, 'invoices.json'), JSON.stringify(legacy));
const legacyBytes = await readFile(join(directory, 'invoices.json'), 'utf8');
await initializeInvoices(true);
const remainedUnchanged = await readFile(join(directory, 'invoices.json'), 'utf8') === legacyBytes;
await writeFile(join(directory, 'invoices.json'), JSON.stringify(seed));
await initializeInvoices();
await initializeBlueCrossStatus();

test('CLI read-only initialization leaves an older invoice index byte-for-byte unchanged', () => {
  assert.equal(remainedUnchanged, true);
});

test('one row, multiple pages, and page totals use existing parser', () => {
  assert.equal(base.rows.length, 1);
  const first = table([row()], 140, 200);
  const second = table([row('Massage therapy', 60)], 140, 200);
  const pages = parsePortalPages([{ html: first, hasNext: true }, { html: second, hasNext: false }]);
  assert.equal(pages.pageCount, 2);
  assert.equal(pages.rows.length, 2);
  assert.equal(pages.complete, true);
});
test('known, new, changed, duplicate, and ambiguous rows are distinguished', () => {
  assert.equal(planBlueCrossUpsert([initial], base).unchanged, 1);
  assert.equal(planBlueCrossUpsert([], base).new, 1);
  const changed = collection([row('Physiotherapy Treatment', 70)]);
  const plan = planBlueCrossUpsert([initial], changed);
  assert.equal(plan.changed, 1);
  assert.equal(plan.items[0].Id, initial.Id);
  assert.equal(planBlueCrossUpsert([plan.items[0]], changed).unchanged, 1);
  const duplicate = parsePortalPages([{ html: table([row()]), hasNext: true }, { html: table([row()]), hasNext: false }]);
  assert.ok(duplicate.warnings.length);
  assert.equal(planBlueCrossUpsert([], duplicate).ambiguous, 1);
  assert.equal(planBlueCrossUpsert([initial, { ...initial, Id: 'other' }], changed).ambiguous, 1);
  const stable = parsePortalPages([{ html: table([row()]).replace('rowId="0"', 'rowId="0" data-claim-id="SAMPLE-123"'), hasNext: false }]);
  const stableChanged = parsePortalPages([{ html: table([row('Physiotherapy Treatment', 70)]).replace('rowId="0"', 'rowId="0" data-claim-id="SAMPLE-123"'), hasNext: false }]);
  assert.equal(stable.rows[0].identity, stableChanged.rows[0].identity);
  assert.equal(planBlueCrossUpsert(planBlueCrossUpsert([], stable).items, stableChanged).changed, 1);
});
test('a pending claim can gain a known payment but cannot erase a previously known payment', () => {
  const pending = parsePortalPages([{ html: table([row('Physiotherapy Treatment', 0)])
    .replace('<td>$0.00</td><td>Sep 10, 2026</td>', '<td>Pended</td><td>Sep 10, 2026</td>'), hasNext: false }]);
  assert.equal(pending.complete, true);
  const pendingItem = planBlueCrossUpsert([], pending).items[0];
  assert.equal(pendingItem.ReimbursedAmount, null);
  assert.equal(planBlueCrossUpsert([pendingItem], base).changed, 1);
  assert.equal(planBlueCrossUpsert([initial], pending).ambiguous, 1);
});
test('simultaneously listed paid and Pended processing rows remain separate and reviewable', () => {
  const both = parsePortalPages([{ html: table([row(), row('Physiotherapy Treatment', 0)])
    .replace('<td>$0.00</td><td>Sep 10, 2026</td>', '<td>Pended</td><td>Sep 28, 2026</td>'), hasNext: false }]);
  assert.equal(both.complete, true);
  const first = planBlueCrossUpsert([initial], both);
  assert.equal(first.unchanged, 1);
  assert.equal(first.new, 1);
  assert.equal(first.ambiguous, 0);
  assert.equal(first.items[0].PortalClaimStatus, 'pended');
  assert.equal(first.items[0].NeedsReview, true);
  const repeat = planBlueCrossUpsert([initial, ...first.items], both);
  assert.equal(repeat.unchanged, 2);
  assert.equal(repeat.new, 0);
  assert.equal(repeat.changed, 0);
});
test('malformed row, partial collection, and network failure are non-applicable', async () => {
  const malformed = parsePortalPages([{ html: table([row()]).replace('$80.00</td>', '$bad</td>'), hasNext: false }]);
  assert.equal(malformed.complete, false);
  const partial = parsePortalPages([{ html: table([row()], 140), hasNext: true }], 'Network timeout');
  assert.equal(partial.complete, false);
  await assert.rejects(syncBlueCrossPortal(true, false, async () => ({ status: 'success', collection: partial, snapshotPath: 'test' })), /incomplete/);
  await assert.rejects(syncBlueCrossPortal(false, false, async () => { throw new Error('Network timeout'); }), /network is unavailable/);
  const saved = JSON.parse(await readFile(join(directory, 'invoices.json'), 'utf8'));
  assert.equal(saved.items.length, seed.items.length);
});
test('expired session returns login-required without changing invoice ledger', async () => {
  const before = await readFile(join(directory, 'invoices.json'), 'utf8');
  const lastSuccess = getBlueCrossStatus().lastSuccess;
  const result = await syncBlueCrossPortal(false, false, async () => ({ status: 'login-required', authReason: 'credentials-rejected' }));
  assert.equal(getBlueCrossStatus().lastSuccess, lastSuccess);
  assert.equal(getBlueCrossStatus().authReason, 'credentials-rejected');
  assert.equal(result.status, 'login-required');
  assert.equal(await readFile(join(directory, 'invoices.json'), 'utf8'), before);
});
test('preview is non-destructive, apply preserves decisions and recomputes reconciliation; repeated apply is idempotent', async () => {
  const collector = async () => ({ status: 'success', collection: base, snapshotPath: 'test' });
  const before = await readFile(join(directory, 'invoices.json'), 'utf8');
  const preview = await syncBlueCrossPortal(false, false, collector);
  assert.equal(preview.new, 1);
  assert.equal(await readFile(join(directory, 'invoices.json'), 'utf8'), before);
  const applied = await syncBlueCrossPortal(true, false, collector);
  assert.equal(applied.new, 1);
  assert.equal(getBlueCrossStatus().latestResult.applied, true);
  assert.equal(getBlueCrossStatus().latestResult.new, 1);
  assert.ok(getBlueCrossStatus().lastAppliedAt);
  await initializeBlueCrossStatus();
  assert.equal(getBlueCrossStatus().latestResult.applied, true, 'applied status survives reload');
  assert.equal('snapshotPath' in getBlueCrossStatus().latestResult, false);
  const saved = JSON.parse(await readFile(join(directory, 'invoices.json'), 'utf8'));
  assert.equal(saved.items.some(item => item.Id === old.Id), true, 'old records remain');
  assert.deepEqual(saved.matchDecisions, seed.matchDecisions);
  assert.deepEqual(saved.unmatchedDecisions, seed.unmatchedDecisions);
  assert.equal(saved.workflowRecords.find(item => item.ExpenseDocumentId === expense.Id).ManualStatus, 'closed');
  const reconciliation = buildReconciliationSnapshot(saved.items.filter(item => item.Id !== old.Id), saved.matchDecisions);
  assert.equal(reconciliation.unmatched.length, 0);
  assert.equal(reconciliation.cases[0].MatchAssignments.length, 1);
  for (let index = 0; index < 2; index++) {
    const repeat = await syncBlueCrossPortal(true, false, collector);
    assert.equal(repeat.new, 0); assert.equal(repeat.changed, 0); assert.equal(repeat.unchanged, 1);
  }
  const repeated = JSON.parse(await readFile(join(directory, 'invoices.json'), 'utf8'));
  assert.equal(repeated.items.length, saved.items.length);
  const changed = collection([row('Physiotherapy Treatment', 70)]);
  const changedCollector = async () => ({ status: 'success', collection: changed, snapshotPath: 'test' });
  await assert.rejects(syncBlueCrossPortal(true, false, changedCollector), /incomplete or ambiguous/);
  const changedState = JSON.parse(await readFile(join(directory, 'invoices.json'), 'utf8'));
  assert.equal(changedState.items.find(item => item.Id === initial.Id).ReimbursedAmount, 80);
  assert.deepEqual(changedState.matchDecisions, seed.matchDecisions);
  await assert.rejects(syncBlueCrossPortal(true, false, changedCollector), /incomplete or ambiguous/);
  assert.equal(JSON.parse(await readFile(join(directory, 'invoices.json'), 'utf8')).items.length, saved.items.length);
});
test('snapshots are immutable audit inputs with minimal source facts', async () => {
  const path = await savePortalSnapshot(base);
  const contents = await readFile(path, 'utf8');
  assert.equal(JSON.parse(contents).rows.length, 1);
  assert.equal(contents.includes('grdClaimsGrid'), false);
  await savePortalSnapshot(base);
  assert.equal(await readFile(path, 'utf8'), contents);
});

test('history access failure is an error, stops retries and preserves saved coverage and ledger for preview/apply/automatic intake', async () => {
  const before = await readFile(join(directory, 'invoices.json'), 'utf8');
  const lastSuccess = getBlueCrossStatus().lastSuccess;
  const lastAppliedAt = getBlueCrossStatus().lastAppliedAt;
  assert.ok(lastSuccess);
  for (const [apply, automatic] of [[false, false], [true, false], [false, true]]) {
    let attempts = 0;
    await assert.rejects(syncBlueCrossPortal(apply, false, async () => {
      attempts++;
      const failure = new BlueCrossHistoryUnavailableError();
      failure.message += ' PRIVATE_PORTAL_TEXT';
      throw failure;
    }, automatic), error => error.message === new BlueCrossHistoryUnavailableError().message);
    assert.equal(attempts, 1, 'An uncertain history click must not restart the collector');
    await initializeBlueCrossStatus();
    const status = getBlueCrossStatus();
    assert.equal(status.state, 'error');
    assert.equal(status.authReason, undefined);
    assert.equal(status.retry.state, 'incomplete');
    assert.equal(status.latestResult, undefined);
    assert.equal(status.lastSuccess, lastSuccess);
    assert.equal(status.lastAppliedAt, lastAppliedAt);
    assert.equal(status.error, new BlueCrossHistoryUnavailableError().message);
    assert.equal(await readFile(join(directory, 'invoices.json'), 'utf8'), before);
  }
});
test('damaged optional sync status does not prevent the invoice worker from starting', async () => {
  await writeFile(join(directory, 'bluecross', 'status.json'), '{');
  await initializeBlueCrossStatus();
  assert.equal(getBlueCrossStatus().state, 'error');
});

test.after(async () => { await rm(directory, { recursive: true, force: true }); });

test('portal completeness requires an observed and consistent grand total across pages', () => {
  const withoutGrand = table([row()])
    .replace('<div>Grand Total</div>', '')
    .replace('<div>$100.00</div><div>$100.00</div>', '<div>$100.00</div>')
    .replace('<div>$80.00</div><div>$80.00</div>', '<div>$80.00</div>');
  const absent = parsePortalPages([{html:withoutGrand,hasNext:false}]);
  assert.equal(absent.rows.length,1, 'the verified page subtotal must still be retained for review');
  assert.equal(absent.complete,false);
  const changed = parsePortalPages([
    {html:table([row()],150,300),hasNext:true},
    {html:table([row('Massage therapy',60)],140,200),hasNext:false}
  ]);
  assert.equal(changed.rows.length,2);
  assert.equal(changed.complete,false);
});

test('an exact claim ID cannot silently change the patient or service date', () => {
  const stable = table([row()]).replace('rowId="0"', 'rowId="0" data-claim-id="SYNTHETIC-ID"');
  const before = planBlueCrossUpsert([],parsePortalPages([{html:stable,hasNext:false}])).items;
  for (const altered of [stable.replace(/(<td>Sep 03, 2026<\/td>)<td>[^<]+<\/td>/,'$1<td>Unknown fixture person</td>'), stable.replace('Sep 03, 2026','Sep 04, 2026')]) {
    const next = planBlueCrossUpsert(before,parsePortalPages([{html:altered,hasNext:false}]));
    assert.equal(next.ambiguous,1);
    assert.deepEqual(next.items,[]);
  }
});

test('repeated claim identities cannot count as complete even with different page markup and matching totals', () => {
  const first=table([row()],160,200).replace('rowId="0"', 'rowId="0" data-claim-id="SYNTHETIC-REPEAT"');
  const second=first.replace('rowId="0"','rowId="1"');
  const result=parsePortalPages([{html:first,hasNext:true},{html:second,hasNext:false}]);
  assert.equal(result.rows.length,2);
  assert.equal(result.complete,false);
  assert.equal(planBlueCrossUpsert([],result).ambiguous,1);
});
