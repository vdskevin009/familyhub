import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FinanceLibrary } from '../apps/worker/src/finance-library.ts';
import { financeFeedQueries, prepareFinanceFeed } from '../apps/worker/src/finances-full-feed.ts';
import { pluginAccountKey, pluginTransactionKey } from '../apps/worker/src/finances-plugin-import.ts';
import { readContributionsView } from '../apps/worker/src/contributions-view.ts';
import { financeFixture } from './finance-fixture.mjs';
import { respSentFixture } from './resp-sent-goal-fixture.mjs';

const institution = 'Fiction Savings Ltd';
const exactLabel = 'SYNTHETIC RETIREMENT DEBIT';
const item = 'fixt-project', account = 'fixt-sender';
const from = '2026-10-10', through = '2026-10-31', retrievedAt = through + 'T19:00:00Z';
const native = (id, day, amount, merchant_name, extra = {}) => ({
    item_id: item, account_id: account, transaction_id: id, date: '2026-10-' + day,
    amount, pending: false, iso_currency_code: 'CAD', name: 'Bank Transfer', merchant_name, ...extra,
});

/** Prepare the regular read-only worker view with two fictitious plans and one sending account.
 * The caller provides a new, private temporary directory, also used by the browser smoke test. */
export async function prepareOwnerGoalFixture(directory, scenario = 'mixed') {
    const policy = { version: 1, institution, rules: [
        { source: 'owner-confirmed', plan: 'REER', labelEquals: exactLabel },
        { source: 'owner-confirmed', plan: 'CELI', labelEquals: 'SYNTHETIC SAVINGS DEBIT' },
        { source: 'owner-confirmed', plan: 'REER', labelSuffix: 'QX01' },
        { source: 'owner-confirmed', plan: 'REEE', labelSuffix: 'QX02' },
    ] };
    const rows = ['empty', 'ambiguous-pending-only'].includes(scenario) ? [] : [
        native('exact', 11, 32.50, exactLabel),
        native('suffix-retirement', 12, 11.25, 'FI123 TFR-TO EXQX01'),
        native('suffix-education', 13, 26.50, 'FI123 TFR-TO EXQX02'),
        native('tfsa', 14, 57.45, 'SYNTHETIC SAVINGS DEBIT'),
        native('credit', 15, -32.50, exactLabel),
    ];
    if (scenario === 'mixed') rows.push(
        native('pending', 16, 7.56, exactLabel, { pending: true }),
        native('ambiguous', 17, 51.79, null),
        native('legacy-only', 18, 77.77, 'LEGACY TRANSFER'),
        native('conflict', 19, 15.23, 'FI123 TFR-TO EXQX02'),
        native('unclassified-old-ref', 20, 17.38, 'FI123 TFR-TO EXQX01'),
        native('same-suffix-old-ref', 21, 24.19, 'FI123 TFR-TO EXQX02'),
    );
    if (scenario === 'pending') rows.push(native('pending', 16, 7.56, exactLabel, { pending: true }));
    if (scenario === 'ambiguous-pending-only') {
        rows.push(native('unsettled', 16, 8.42, 'FI123 TFR-TO EXQX02', { name: exactLabel, pending: true }));
    }

    const baseline = financeFixture();
    const sourceRow = baseline.bankActivities.find(row => row.accountId === 'bank');
    // Statement and native archives refer to one debit. Its existing immutable ID survives the import.
    const retained = { exact: exactLabel, conflict: exactLabel,
        'unclassified-old-ref': 'FI123 TFR-TO OLDUNKNOWN',
        'same-suffix-old-ref': 'FI123 TFR-TO OLDQX02' };
    for (const row of rows.filter(row => Object.hasOwn(retained, row.transaction_id))) {
        const cents = Math.round(row.amount * 100);
        const id = 'statement-' + row.transaction_id;
        baseline.bankActivities.push({ ...sourceRow, id, sourceRowId: id, matchingFingerprint: id,
            transactionDate: row.date, descriptionOriginal: retained[row.transaction_id],
            debitCents: cents, creditCents: null, signedOutflowCents: cents,
            source: { ...sourceRow.source, record: baseline.bankActivities.length + 100 } });
    }
    baseline.collectedOn = through;
    baseline.scope.to = through;
    const ledger = new FinanceLibrary(join(directory, 'finances'));
    await ledger.import({ bundle: baseline, apply: true, expectedRevision: 'empty' });
    const before = await ledger.read();
    const canonical = row => Object.hasOwn(retained, row.transaction_id)
        ? 'statement-' + row.transaction_id : 'finances:' + pluginTransactionKey(row);
    const ids = Object.fromEntries(rows.filter(row => !row.pending).map(row => [row.transaction_id, canonical(row)]));
    const mapping = { from, through, retrievedAt, expectedRevision: before.revision,
        accounts: { [pluginAccountKey(item, account)]: 'bank' },
        resolutions: Object.fromEntries(rows.filter(row => !row.pending).map(row => [pluginTransactionKey(row),
            Object.hasOwn(retained, row.transaction_id) ? { kind: 'existing', ledgerId: canonical(row) } : { kind: 'new' }])) };
    const queries = financeFeedQueries(mapping);
    const batch = (dataset, items) => ({ query: queries[dataset], pages: [{ requestCursor: null,
        result: { items, has_more: false, next_cursor: null, result_count: items.length, coverage: {
            dataset, availability: 'ready', state: 'full_history', is_complete_for_query: true, warning_codes: [] } } }] });
    const linked = { item_id: item, account_id: account, name: 'Fixture payer', balances: { iso_currency_code: 'CAD' } };
    const origin = scenario === 'wrong-bank' ? 'Another Fiction Institution' : institution;
    const evidence = { linkedAccounts: { institutions: [{ name: origin, accounts: [linked] }] },
        transactions: batch('transactions', rows), holdings: batch('investment_holdings', []), activity: batch('investment_transactions', []) };
    const { bundle } = prepareFinanceFeed(evidence, mapping, before);
    await ledger.import({ bundle, apply: true, expectedRevision: before.revision });

    const { config } = respSentFixture('empty');
    for (const plan of config.plans) {
        Object.assign(plan, { attribution: 'confirmed', from, through, retrievedAt,
            targetAccountId: 'unlinked-' + plan.kind, exactTransferDescriptions: ['LEGACY ' + plan.kind.toUpperCase() + ' TRANSFER'] });
    }
    const identity = before.data.accounts.find(a => a.id === 'bank').identity;
    for (const sent of config.sourcePersonalGoals) {
        Object.assign(sent.sources[0], { identityFingerprint: identity, itemId: item, providerAccountId: account });
        sent.transfers = [];
        if (sent.kind === 'rrsp' && ids['legacy-only']) {
            sent.transfers.push({ id: ids['legacy-only'], outcome: 'sent', evidenceSha256: 'd'.repeat(64) });
        }
    }
    await mkdir(join(directory, 'contributions'), { recursive: true });
    await mkdir(join(directory, 'finance'), { recursive: true });
    const configFile = join(directory, 'contributions', 'config.json');
    const policyFile = join(directory, 'finance', 'plaid-td-transfer-rules.json');
    await writeFile(configFile, JSON.stringify(config));
    await writeFile(policyFile, JSON.stringify(policy));
    const read = async () => readContributionsView(directory, await ledger.read(), new Date('2026-11-01T12:00:00Z'), true, true);
    return { directory, read, ids, ledger, bundle, config, policy, configFile, policyFile, retrievedAt };
}
