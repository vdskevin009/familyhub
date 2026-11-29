import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { financeFixture } from './finance-fixture.mjs';

const from = '2026-04-01', through = '2026-11-21', retrievedAt = '2026-11-22T12:00:00Z';
const exactId = 'FiCtIOn-Exact-01', otherId = 'FiCtIOn-Exact-02';
const bankLabel = 'SAFEWAY SYNTHETIC GARDEN CENTRE VICTORIA';
const bankReference = 'TXN-X73BP210';
const absentLabel = 'NEW FIXTURE NOV TRANSFER';
const plaidItem = 'fiction-plaid-item', plaidAccount = 'fiction-plaid-card';

export async function seedPlaidRegister(directory, customize = () => {}) {
    const { FinanceLibrary } = await import('../apps/worker/src/finance-library.ts');
    const library = new FinanceLibrary(directory);
    const bundle = financeFixture();
    bundle.bankActivities.find(row => row.id === 'groceries').descriptionOriginal = bankLabel;
    customize(bundle);
    await library.import({ bundle, apply: true, expectedRevision: 'empty' });
    return library;
}

/** Use the regular native source archive and its reviewed existing-row resolutions. */
async function archiveBindings(library, pairs, scope = 'native-card', observedAt = retrievedAt) {
    const { prepareFinancesPluginImport, pluginAccountKey, pluginTransactionKey } = await import('../apps/worker/src/finances-plugin-import.ts');
    const state = await library.read();
    const existing = pairs.map(([id]) => state.data.transactions.find(t => t.id === id));
    assert.ok(existing.every(row => row?.accountId === existing[0].accountId));
    const rows = existing.map((row, i) => ({ item_id: 'fixture-' + scope, account_id: scope, transaction_id: pairs[i][1],
        date: row.date, iso_currency_code: row.currency, amount: row.outflowCents / 100, normalized_amount: -row.outflowCents / 100,
        name: row.description, pending: false, ...pairs[i][2] }));
    const plan = { from: rows.map(r => r.date).sort()[0], through: rows.map(r => r.date).sort().at(-1),
        retrievedAt: observedAt, expectedRevision: state.revision, accounts: { [pluginAccountKey(rows[0].item_id, scope)]: existing[0].accountId },
        resolutions: Object.fromEntries(rows.map((row, i) => [pluginTransactionKey(row), { kind: 'existing', ledgerId: existing[i].id }])) };
    const pages = [{ requestCursor: null, result: { items: rows, result_count: rows.length, has_more: false, next_cursor: null,
        coverage: { dataset: 'transactions', availability: 'ready', state: 'full_history', is_complete_for_query: true, warning_codes: [] } } }];
    const { bundle } = prepareFinancesPluginImport(pages, plan, state);
    await library.import({ bundle, apply: true, expectedRevision: state.revision });
    return createHash('sha256').update(JSON.stringify(bundle)).digest('hex');
}

const originalIds = (library, observedAt) => archiveBindings(library, [
    ['groceries', exactId, { original_description: bankLabel }],
    ['restaurant', otherId, { payment_meta: { reference_number: bankReference } }],
], 'native-card', observedAt);

const plaidRow = (transaction_id, extra = {}) => ({
    transaction_id, account_id: plaidAccount, amount: 124.50, iso_currency_code: 'CAD', date: '2026-04-15',
    name: 'Fiction display name', pending: false, ...extra,
});
function collection(state, rows, mappedAccount = 'card') {
    const count = 2;
    const responseAccount = { account_id: plaidAccount, name: 'Fiction account', type: 'depository', subtype: 'checking' };
    const pages = [];
    for (let offset = 0; offset < rows.length || offset === 0; offset += count) {
        pages.push({
            request: { start_date: from, end_date: through, options: { account_ids: [plaidAccount],
                count, offset, include_original_description: true } },
            response: { item: { item_id: plaidItem }, accounts: [responseAccount],
                transactions: rows.slice(offset, offset + count), total_transactions: rows.length,
                request_id: 'fixture-request-' + offset },
        });
    }
    return { schema: 'familyhub.plaid-transaction-labels.v1', itemId: plaidItem, from, through, retrievedAt,
        accounts: [{ sourceAccountId: plaidAccount, accountId: mappedAccount,
            identityFingerprint: state.data.accounts.find(a => a.id === mappedAccount).identity }], pages };
}

export async function attest(directory, state, batch) {
    const { makePlaidLabelAccountProof } = await import('../apps/worker/src/finance-plaid-label-account-proof.ts');
    const evidence = { linkedSourceSha256: 'a'.repeat(64), archivedResponseSha256: 'b'.repeat(64) };
    await writeFile(join(directory, 'plaid-label-account-proof.json'),
        JSON.stringify(makePlaidLabelAccountProof(state, batch, evidence)));
}

const groceryRow = (extra = {}) => plaidRow('plaid-external-grocery', {
    original_description: 'Safeway Synthetic Garden Centre - Victoria',
    name: 'Longer normalized merchant text that is not the bank description', merchant_name: 'Synthetic Garden Centre', ...extra,
});
const restaurantRow = (extra = {}) => plaidRow('plaid-external-restaurant', {
    date: '2026-05-10', amount: 54, payment_meta: { reference_number: bankReference },
    name: 'Fiction revised merchant', merchant_name: 'Ignored display merchant', ...extra,
});

/** A local register, complete source pages and a separate synthetic account attestation. */
export async function plaidIntakeFixture(directory) {
    const library = await seedPlaidRegister(directory);
    await originalIds(library);
    const current = await library.read();
    await library.decide({ id: 'restaurant', expectedRevision: current.revision,
        decision: { nature: 'expense', category: 'travel', note: 'Explicit synthetic classification' } });
    const before = await library.read();
    const confirmed = [groceryRow(), restaurantRow()];
    const updatedLabels = { groceries: confirmed[0].original_description, restaurant: confirmed[1].name };
    const batch = collection(before, [...confirmed,
        plaidRow('fixture-nov-absent', { date: '2026-11-20', amount: 137.83, name: absentLabel, original_description: absentLabel }),
        plaidRow('fixture-pending', { date: '2026-11-21', amount: 67.35, name: 'Pending row', pending: true }),
    ]);
    await attest(directory, before, batch);
    return { library, before, batch, updatedLabels, absentLabel };
}

export { archiveBindings, originalIds, collection, plaidRow, exactId, otherId, bankLabel, bankReference, groceryRow, restaurantRow };

/** An hourly native refresh with the complete original transaction and a verified linked account. */
export function nativeAliasCapture(transactionId, {scope='native-card', date='2026-04-15',
    amount=124.50, retrievedAt='2026-11-24T12:00:00Z'} = {}) {
    const accounts = [{item_id:'fixture-' + scope, account_id:scope}];
    const from = '2026-01-01', through = '2026-11-21';
    const query = {query_type:'transactions',date:{op:'between',val:[from,through]},include_transfers:true};
    const coverage = {dataset:'transactions',availability:'ready',state:'full_history',is_complete_for_query:true,warning_codes:[]};
    const rawLinkedAccounts = {isError:false,structuredContent:{coverage:[coverage],
        institutions:[{status:'linked',accounts,account_coverage:{...coverage,dataset:'accounts'}}]}};
    const cycleId = createHash('sha256').update(JSON.stringify([retrievedAt,rawLinkedAccounts])).digest('hex');
    const row = {...accounts[0],transaction_id:transactionId,date,amount,normalized_amount:-amount,pending:false,
        iso_currency_code:'CAD',name:'New description from native refresh'};
    return {from,through,retrievedAt,query,cycleId,linkedAccounts:accounts,linked:{cycleId,collectedAt:retrievedAt,rawLinkedAccounts},
        pages:[{cycleId,collectedAt:retrievedAt,query,requestCursor:null,result:{coverage,has_more:false,next_cursor:null,
            result_count:1,items:[row]}}]};
}
