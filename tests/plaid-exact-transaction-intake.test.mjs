import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FinanceLibrary } from '../apps/worker/src/finance-library.ts';
import { classifiedRows } from '../apps/worker/src/finance-model.ts';
import { prepareFinancesPluginImport, pluginAccountKey, pluginTransactionKey } from '../apps/worker/src/finances-plugin-import.ts';
import { readFinanceAccountHistory } from '../apps/worker/src/finance-account-history.ts';
import { seedPlaidRegister, plaidIntakeFixture, archiveBindings, originalIds, collection, plaidRow, exactId,
    bankLabel, bankReference, groceryRow, restaurantRow, attest, nativeAliasCapture } from './plaid-exact-intake-fixture.mjs';

async function temporary(t) {
    const directory = await mkdtemp(join(tmpdir(), 'familyhub-synthetic-plaid-labels-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

const preview = (library, batch) => library.import({ plaidLabelCollection: batch, apply: false });
const apply = (library, batch, plan) => library.import({ plaidLabelCollection: batch, apply: true,
    expectedRevision: plan.revision, previewToken: plan.previewToken });
const sha256 = input => createHash('sha256').update(input).digest('hex');

test('one-to-one labels preserve every other row field, totals, manual decisions, classification and account history', async t => {
    const directory = await temporary(t);
    const { library, before, batch, updatedLabels } = await plaidIntakeFixture(directory);
    const history = await readFinanceAccountHistory(directory, before.imports);
    const ledgerBytes = await readFile(join(directory, 'ledger.json'));
    const sourceFiles = await readdir(join(directory, 'sources'));
    const sourceDigests = () => Promise.all(sourceFiles.map(async name => sha256(await readFile(join(directory, 'sources', name)))));
    const originalDigests = await sourceDigests();
    const plan = await preview(library, batch);
    assert.equal(plan.capability, 'finance-plaid-corroborated-labels-v1');
    assert.equal(plan.revision, before.revision);
    assert.deepEqual(plan.counts, { received: 4, pending: 1, matched: 2, relabelled: 2, unchanged: 0,
        added: 0, aliasesAdded: 2, aliasesAlreadyPresent: 0, aliasesSkipped: 1, missing: 1, collisions: 0, insufficient: 0, conflicts: 0 });
    assert.deepEqual(await library.read(), before);
    assert.ok(!JSON.stringify(plan).includes('plaid-external-grocery'));

    const accepted = await apply(library, batch, plan);
    assert.deepEqual(accepted.counts, plan.counts);
    assert.equal(Object.hasOwn(accepted, 'state'), false);
    const after = await new FinanceLibrary(directory).read();
    const expected = structuredClone(before.data);
    for (const [id, label] of Object.entries(updatedLabels)) {
        expected.transactions.find(row => row.id === id).displayDescription = label;
    }
    assert.deepEqual(after.data, expected, 'including order, identities, dates, currencies, signed cents and immutable source narratives');
    const classes = state => classifiedRows(state).map(({id, nature, category, reviewed}) => ({id, nature, category, reviewed}));
    assert.deepEqual(classes(after), classes(before));
    assert.deepEqual(after.decisions, before.decisions);
    assert.deepEqual(after.decisionHistory, before.decisionHistory);
    assert.deepEqual(after.imports, before.imports);
    assert.equal(after.importedAt, before.importedAt);
    assert.deepEqual(await readFinanceAccountHistory(directory, after.imports), history);
    assert.deepEqual(await sourceDigests(), originalDigests);
    const newReceipt = after.plaidLabelReviews.at(-1);
    assert.ok(newReceipt);
    assert.equal(sha256(await readFile(join(directory, 'plaid-label-evidence', accepted.archiveHash + '.json'))), accepted.archiveHash);

    // Recover after a lost success response through an independent instance of the same library.
    const reader = new FinanceLibrary(directory);
    const repeat = await preview(reader, batch);
    assert.equal(repeat.alreadyImported, true);
    assert.equal((await apply(reader, batch, repeat)).alreadyImported, true);
    assert.deepEqual(await reader.read(), after);

    const backup = await readFile(join(directory, 'before-' + before.revision + '.json'));
    assert.deepEqual(backup, ledgerBytes);
    const restore = await temporary(t);
    await cp(join(directory, 'sources'), join(restore, 'sources'), { recursive: true });
    await cp(join(directory, 'plaid-label-account-proof.json'), join(restore, 'plaid-label-account-proof.json'));
    await writeFile(join(restore, 'ledger.json'), backup);
    const restored = new FinanceLibrary(restore);
    assert.deepEqual(await restored.read(), before);
    assert.deepEqual(await preview(restored, batch), plan);

    await originalIds(reader, '2026-11-23T12:00:00Z');
    const refreshed = await reader.read();
    for (const [id, display] of Object.entries(updatedLabels))
        assert.equal(refreshed.data.transactions.find(row => row.id === id).displayDescription, display);
    assert.deepEqual(refreshed.decisions, before.decisions);
});

test('the exact signed tuple, reviewed account and independent, specific source corroboration are all required', async t => {
    const directory = await temporary(t);
    const library = await seedPlaidRegister(directory);
    await originalIds(library);
    const before = await library.read();
    // Funding destination/suffix and a display name are never a unique payment reference.
    const cases = [
        ['date and amount only', plaidRow('date-and-amount')],
        ['identical source transaction ID only', plaidRow(exactId)],
        ['wrong sign', groceryRow({ amount: -124.50 })],
        ['wrong date', groceryRow({ date: '2026-04-17' })],
        ['one cent difference', groceryRow({ amount: 124.49 })],
        ['different currency', groceryRow({ iso_currency_code: 'USD' })],
        ['merchant-only resemblance', plaidRow('merchant', { merchant_name: bankLabel })],
        ['name-only resemblance', plaidRow('name-only', { name: bankLabel })],
        ['generic original text', plaidRow('generic', { original_description: 'TRANSFER' })],
        ['different explicit payment reference', restaurantRow({ payment_meta: { reference_number: 'OTHER-73XM2608' } })],
        ['same reference but different amount', restaurantRow({amount:54.01})],
        ['pending', groceryRow({ pending: true })],
        ['absent posted debit in November', plaidRow('fiction-nov20', {date:'2026-11-20', amount:137.83, original_description:'NEW FIXTURE NOV TRANSFER'})],
        ['correct resemblance on another mapped account', groceryRow(), 'bank'],
    ];
    for (const [reason, row, account] of cases) {
        const batch = collection(before, [row], account);
        await attest(directory, before, batch);
        const plan = await preview(library, batch);
        assert.equal(plan.counts.matched, 0, reason);
        assert.equal(plan.counts.relabelled, 0, reason);
        assert.equal(plan.counts.added, 0, reason);
        await apply(library, batch, plan);
        assert.deepEqual(await library.read(), before, reason);
    }
});

test('duplicate financial tuples on either side and multiple original Finances observations cannot be cherry-picked', async t => {
    const directory = await temporary(t);
    const library = await seedPlaidRegister(directory);
    await originalIds(library);
    await archiveBindings(library, [['repeat1', 'native-repeat-1', {payment_meta:{reference_number:bankReference}}]]);
    const before = await library.read();
    const collisions = [
        [groceryRow(), plaidRow('other-plaid-same-signed-tuple', { original_description: 'Different name' })],
        [plaidRow('canonical-collision', {date:'2026-09-11', amount:5, payment_meta:{reference_number:bankReference}})],
    ];
    for (const rows of collisions) {
        const batch = collection(before, rows);
        await attest(directory, before, batch);
        const plan = await preview(library, batch);
        assert.equal(plan.counts.collisions, rows.length);
        assert.equal(plan.counts.matched, 0);
        assert.equal(plan.counts.added, 0);
        await apply(library, batch, plan);
        assert.deepEqual(await library.read(), before);
    }
    await archiveBindings(library, [['groceries', 'second-native-groceries', {original_description:bankLabel}]]);
    const newer = await library.read();
    const batch = collection(newer, [groceryRow()]);
    await attest(directory, newer, batch);
    const ambiguous = await preview(library, batch);
    assert.equal(ambiguous.counts.collisions, 1);
    assert.equal(ambiguous.counts.relabelled, 0);
    await apply(library, batch, ambiguous);
    assert.deepEqual(await library.read(), newer);
});

test('original_description precedes normalized name; a structured bank reference permits a name fallback', async t => {
    const directory = await temporary(t);
    const library = await seedPlaidRegister(directory);
    await originalIds(library);
    const before = await library.read();
    for (const [fields, expected] of [
        [{original_description:'AB',name:'Longer normalized name',merchant_name:'Ignore this'}, 'AB'],
        [{name:'Fallback with merchant',merchant_name:'Ignore this'}, 'Fallback with merchant'],
        [{original_description:null,name:'Fallback without merchant',merchant_name:null}, 'Fallback without merchant'],
    ]) {
        const batch = collection(before, [restaurantRow(fields)]);
        const copy = await temporary(t);
        await cp(directory, copy, {recursive:true});
        const reader = new FinanceLibrary(copy);
        await attest(copy, before, batch);
        const plan = await preview(reader, batch);
        assert.equal(plan.counts.relabelled, 1);
        await apply(reader, batch, plan);
        assert.equal((await reader.read()).data.transactions.find(r => r.id === 'restaurant').displayDescription, expected);
    }
});

test('actual immutable CSV record can corroborate an independent original; the preparation alone cannot', async t => {
    const rawLine = '04/15/2026,' + bankLabel + ',124.50,,988.81';
    const bytes = Buffer.from('04/14/2026,OTHER FICTIONAL PURCHASE,3.62,,1113.31\r\n' + rawLine + '\r\n');
    const digest = sha256(bytes);
    for (const [name, record, useBytes, succeeds] of [
        ['correct retained record', 2, true, true], ['no original bytes', 2, false, false], ['wrong record', 1, true, false],
    ]) {
        const directory = await temporary(t);
        const library = await seedPlaidRegister(directory, bundle => {
            const row = bundle.bankActivities.find(r => r.id === 'groceries');
            row.source = {file:'fictional-statement.csv',sha256:digest,record};
        });
        const before = await library.read();
        if (useBytes) {
            const store = join(directory, 'plaid-label-statement-sources');
            await mkdir(store);
            await writeFile(join(store, digest + '.csv'), bytes);
        }
        const batch = collection(before, [groceryRow()]);
        await attest(directory, before, batch);
        const plan = await preview(library, batch);
        assert.equal(plan.counts.relabelled, Number(succeeds), name);
        assert.equal(plan.counts.added, 0, name);
        await apply(library, batch, plan);
        const after = await library.read();
        assert.equal(after.data.transactions.find(row => row.id === 'groceries').displayDescription,
            succeeds ? groceryRow().original_description : undefined, name);
        assert.equal(after.data.transactions.length, before.data.transactions.length, name);
    }
});

test('old insertion contract, missing private attestation, malformed pagination and a stale revision all fail closed', async t => {
    const directory = await temporary(t);
    const {library, before, batch} = await plaidIntakeFixture(directory);
    const planned = await preview(library, batch);
    const old = {...batch, schema:'familyhub.plaid-transactions-get.v1'};
    await assert.rejects(() => library.import({plaidCollection:old,apply:false}));
    await assert.rejects(() => library.import({plaidCollection:old,apply:true,expectedRevision:before.revision,previewToken:planned.previewToken}));
    for (const change of [
        value => { value.schema = old.schema; },
        value => { value.pages.pop(); },
        value => { value.pages[1].request.options.offset = 1; },
        value => { value.pages[1].request.options.include_original_description = false; },
        value => { delete value.pages[0].request.options.include_original_description; },
        value => { value.pages[1].response.item.item_id = 'unreviewed-item'; },
        value => { value.pages[1].response.transactions[0].account_id = 'unreviewed-account'; },
        value => { value.pages[1].response.transactions[0].transaction_id = value.pages[0].response.transactions[0].transaction_id; },
    ]) {
        const invalid = structuredClone(batch);
        change(invalid);
        await attest(directory, before, invalid);
        await assert.rejects(() => preview(library, invalid));
        await assert.rejects(() => apply(library, invalid, planned));
    }
    await rm(join(directory, 'plaid-label-account-proof.json'));
    await assert.rejects(() => preview(library, batch));
    await attest(directory, before, batch);
    const retyped = {...batch, accounts:[{...batch.accounts[0],accountId:'bank',identityFingerprint:before.data.accounts.find(a=>a.id==='bank').identity}]};
    await assert.rejects(() => preview(library, retyped));
    const altered = structuredClone(batch);
    altered.pages[0].response.transactions[0].name = 'Unauthorized capture variation';
    await assert.rejects(() => preview(library, altered));
    await assert.rejects(() => apply(library, batch, {...planned, previewToken:'wrong-synthetic-token'}));
    assert.deepEqual(await library.read(), before);
    await library.decide({id:'groceries', expectedRevision:before.revision, decision:{category:'household',nature:'expense',note:'Synthetic update'}});
    const newer = await library.read();
    await assert.rejects(() => apply(library, batch, planned));
    assert.deepEqual(await library.read(), newer);
});

test('unchanged labels still gain one exact alias under concurrency; normal refresh preserves old and new identities', async t => {
    const directory = await temporary(t);
    const library = await seedPlaidRegister(directory);
    await originalIds(library);
    await archiveBindings(library, [['mortgage', 'fiction-original-bank']], 'native-bank');
    const before = await library.read();
    const alias = 'FicTion-Plaid-Alias-01';
    const batch = collection(before,[groceryRow({transaction_id:alias, original_description:bankLabel})]);
    await attest(directory,before,batch);
    const planned = await preview(library,batch);
    assert.equal(planned.counts.unchanged, 1);
    assert.equal(planned.counts.aliasesAdded, 1);
    assert.equal(planned.counts.added, 0);
    const writes = await Promise.allSettled([apply(library,batch,planned), apply(library,batch,planned)]);
    assert.equal(writes.filter(result => result.status==='fulfilled').length,1);
    const after = await library.read();
    assert.equal(after.plaidLabelReviews.length,1);
    assert.deepEqual(after.data,before.data);
    assert.deepEqual(after.decisions,before.decisions);
    const fresh = new FinanceLibrary(directory);
    const replay = await preview(fresh,batch);
    assert.equal(replay.counts.aliasesAdded,0);
    assert.equal(replay.alreadyImported,true);
    assert.equal((await apply(fresh,batch,replay)).alreadyImported,true);
    assert.deepEqual(await fresh.read(),after);

    const conflict = collection(after,[restaurantRow({transaction_id:alias})]);
    await attest(directory,after,conflict);
    const contested = await preview(fresh,conflict);
    assert.equal(contested.counts.relabelled,0);
    assert.equal(contested.counts.aliasesAdded,0);
    assert.equal(contested.counts.conflicts,1);
    await apply(fresh,conflict,contested);
    assert.deepEqual(await fresh.read(),after);

    for (const [name,sourceId,scope,date,amount,recorded,excluded] of [
        ['persisted exact alias',alias,'native-card','2026-04-15',124.50,1,0],
        ['original native ID',exactId,'native-card','2026-04-15',124.50,1,0],
        ['casing differs',alias.toLowerCase(),'native-card','2026-04-15',124.50,0,1],
        ['known alias on another mapped account',alias,'native-bank','2026-06-01',2200,0,1],
        ['known alias on another date',alias,'native-card','2026-04-18',124.50,0,1],
    ]) {
        const capture = nativeAliasCapture(sourceId,{scope,date,amount});
        const plan = await fresh.import({collection:capture,apply:false});
        assert.equal(plan.transactionRun.added,0,name);
        assert.equal(plan.transactionRun.alreadyRecorded,recorded,name);
        assert.equal(plan.transactionRun.excluded,excluded,name);
        assert.deepEqual(await fresh.read(),after,name);
    }
    const input = nativeAliasCapture(alias,{date:'2026-04-18'});
    const raw = input.pages[0].result.items[0];
    const accountKey = pluginAccountKey(raw.item_id, raw.account_id);
    const resolutions = {[pluginTransactionKey(raw)]:{kind:'new'}};
    const {bundle} = prepareFinancesPluginImport(input.pages, {from:input.from,through:input.through,
        retrievedAt:input.retrievedAt,expectedRevision:after.revision,accounts:{[accountKey]:'card'},resolutions},after);
    assert.ok(bundle.bankActivities.some(row => row.id !== 'groceries'));
    await assert.rejects(() => fresh.import({bundle,apply:true,expectedRevision:after.revision}));
    assert.deepEqual(await fresh.read(),after);
});

test('a delayed capture cannot replace a newer label, and original verified source archives are required at apply', async t => {
    const directory = await temporary(t);
    const library = await seedPlaidRegister(directory);
    const archiveHash = await originalIds(library);
    const before = await library.read();
    const batch = collection(before,[restaurantRow()]);
    await attest(directory,before,batch);
    const first = await preview(library,batch);
    await apply(library,batch,first);
    const after = await library.read();
    for (const retrievedAt of ['2026-11-22T11:00:00Z',batch.retrievedAt]) {
        const older = collection(after,[restaurantRow({name:'Delayed normalization'})]);
        older.retrievedAt = retrievedAt;
        await attest(directory,after,older);
        await assert.rejects(() => preview(library,older));
        assert.deepEqual(await library.read(),after);
    }
    const later = collection(after,[restaurantRow({name:'Later reviewed label'})]);
    later.retrievedAt = '2026-11-23T12:00:00Z';
    await attest(directory,after,later);
    const intended = await preview(library,later);
    assert.equal(intended.counts.aliasesAlreadyPresent,1);
    assert.equal(intended.counts.aliasesAdded,0);
    await writeFile(join(directory,'sources',archiveHash+'.json'),'{}');
    await assert.rejects(() => apply(library,later,intended));
    assert.deepEqual(await library.read(),after);
});

test('equal generic bank narratives and destination references do not corroborate a transaction identity', async t => {
    const directory = await temporary(t);
    const library = await seedPlaidRegister(directory, bundle => {
        bundle.bankActivities.find(row=>row.id==='groceries').descriptionOriginal='ONLINE TRANSFER TO SAVINGS';
    });
    const generic = 'ONLINE TRANSFER TO SAVINGS';
    await archiveBindings(library,[['groceries',exactId,{original_description:generic,payment_meta:{reference_number:'TFR-TO89Y121'}}]]);
    const before = await library.read();
    const capture = collection(before,[groceryRow({original_description:generic,merchant_name:'Online Transfer',
        payment_meta:{reference_number:'TFR-TO89Y121'}})]);
    await attest(directory,before,capture);
    const result = await preview(library,capture);
    assert.equal(result.counts.insufficient,1);
    assert.equal(result.counts.aliasesSkipped,1);
    assert.equal(result.counts.relabelled,0);
    await apply(library,capture,result);
    assert.deepEqual(await library.read(),before);
});
