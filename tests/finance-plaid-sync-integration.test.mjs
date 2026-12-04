import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preparePlaidOwnerGoalsFixture, sha } from "./plaid-owner-goals-fixture.mjs";
import { FinanceLibrary } from "../apps/worker/src/finance-library.ts";
import { PlaidTransactionRefresh } from "../apps/worker/src/finance-plaid-transaction-refresh.ts";
import { readPlaidSyncScope } from "../apps/worker/src/finance-plaid-sync-scope.ts";
import { readPlaidSyncManifest } from "../apps/worker/src/finance-plaid-sync-store.ts";
import { plaidAccountKey } from "../apps/worker/src/finance-plaid-provider.ts";
import { preparePlaidSyncContributionProof, readPlaidContributionRows } from "../apps/worker/src/contribution-plaid-proof.ts";
import { readOwnerTransferRules } from "../apps/worker/src/contribution-owner-rules.ts";
import { plaidContributionGoals } from "../apps/worker/src/contribution-plaid-goals.ts";
import { readContributionsView } from "../apps/worker/src/contributions-view.ts";

const now = new Date("2026-11-29T18:00:00Z");
const item = "fiction-item", sourceAccount = "fiction-source", accounts = [{account_id: sourceAccount}];
const ledgerId = id => "plaid:" + sha(JSON.stringify(["plaid", "transactions", item, id]));
const nowDay = now.toISOString().slice(0, 10);
const oldHold = "fiction-historical-authorization";

// Give the existing synthetic goal fixture the exact GET pages and request records that
// a pre-existing Item must have before it is eligible to use the migration anchor.
async function reviewedHistory(root) {
    const fixture = await preparePlaidOwnerGoalsFixture(root);
    const { proof, state, config } = fixture;
    const rawIds = ["retirement-1","retirement-2","retirement-3","education","savings","receiving-credit",
        "ambiguous","wrong-case","last-year","returned","reversal"];
    const rows = rawIds.map(id => {
        const booked = state.data.transactions.find(r => r.id === ledgerId(id));
        assert.ok(booked, "historical fixture must match exact original IDs");
        return {transaction_id:id,account_id:sourceAccount,date:booked.date,amount:booked.outflowCents/100,
            iso_currency_code:booked.currency,original_description:booked.description,name:"Fixture narrative",pending:false};
    });
    rows.push({...rows[0], transaction_id:oldHold, pending:true, date:"2026-11-22"});
    proof.pages = [];
    const historical = join(root, "finances", "plaid-sync-history");
    await mkdir(historical, {recursive:true});
    const requests = [], pageFacts = [];
    for (let offset = 0; offset < rows.length; offset += 6) {
        const subset = rows.slice(offset, offset + 6);
        const content = JSON.stringify({request_id:"fiction-history-" + offset, item:{item_id:item}, accounts,
            total_transactions:rows.length, transactions:subset});
        const digest = sha(content);
        await writeFile(join(historical, digest + ".json"), content, {mode:0o600});
        proof.pages.push(digest);
        requests.push({start_date:proof.from, end_date:proof.through,
            options:{account_ids:[sourceAccount], count:6, offset, include_original_description:true}});
        pageFacts.push({offset, returned:subset.length, pending:subset.filter(row=>row.pending).length});
        for (const row of subset) {
            if (row.pending) continue;
            state.data.transactions.find(r => r.id === ledgerId(row.transaction_id)).sources[0].sha256 = digest;
        }
    }
    proof.pagination = {total:rows.length, pages:pageFacts};
    config.ownerConfirmedPlaidGoals = Object.fromEntries(config.plans.map(p => [p.kind,p.id]));
    for (const plan of config.plans) plan.debitAccounts = ["bank"];
    await fixture.seal();
    await fixture.save();
    const account = state.data.accounts.find(a => a.id === "bank");
    await writeFile(join(root, "finances", "plaid-sync-scope.json"), JSON.stringify({
        schema:"familyhub.plaid-sync-scope.v1", mode:"operator-reviewed",
        issuerEvidenceSha256:proof.issuerEvidenceSha256, mappingEvidenceSha256:proof.mappingEvidenceSha256,
        accounts:[{sourceKey:plaidAccountKey(item,sourceAccount), accountId:account.id, type:account.type,
            currency:account.currency, identitySha256:sha(account.identity)}],
        bootstrap:{sealSha256:sha(JSON.stringify(proof)), requests},
    }), {mode:0o600});
    return fixture;
}

test("normal transaction review recovers a bounded gap, keeps failures retryable, and preserves Contributions on replay", async t => {
    const root = await mkdtemp(join(tmpdir(), "familyhub-synthetic-plaid-entry-"));
    t.after(() => rm(root, {recursive:true, force:true}));
    const fixture = await reviewedHistory(root);
    const directory = join(root,"finances"), ledgerPath = join(directory,"ledger.json");
    // The encrypted manifest and real finance write queue are used on both platforms.
    // Only the OS-bound key envelope is substituted when Windows DPAPI is unavailable.
    const keyStore = process.platform === "win32" ? undefined : {
        read: async path => JSON.parse(await readFile(path, "utf8")),
        write: async (path,value) => writeFile(path,JSON.stringify(value),{mode:0o600,flag:"wx"}),
    };
    const library = () => new FinanceLibrary(directory, keyStore);
    const manifest = (dir,head) => readPlaidSyncManifest(dir,head,keyStore);
    const rules = await readOwnerTransferRules(root);
    assert.ok(rules);
    const goals = async state => {
        const capture = await readPlaidContributionRows(root,state,rules,now,manifest);
        const result = plaidContributionGoals(state,fixture.config,nowDay,rules,capture);
        const rrsp = fixture.config.plans.find(p => p.kind === "rrsp").id;
        const resp = fixture.config.plans.find(p => p.kind === "resp").id;
        const sent = [result.plans.get(rrsp).sentCents,result.plans.get(resp).sentCents,result.tfsaTransfers.sourcePersonalGoal.sentCents];
        if (process.platform === "win32") {
            const screen = await readContributionsView(root,state,now,true,true);
            assert.deepEqual([rrsp,resp].map(id => screen.plans.find(p => p.id === id).sourcePersonalGoal.sentCents)
                .concat(screen.tfsaTransfers.sourcePersonalGoal.sentCents), sent);
        }
        return sent;
    };
    const pending = {transaction_id:"fiction-pending",account_id:sourceAccount,pending:true,date:"2026-11-27",
        amount:9.50,iso_currency_code:"CAD",original_description:"FIXTURE RETIREMENT",name:"Fiction transfer"};
    const retirement = {...pending, transaction_id:"New-Fixture-RRSP",pending:false,amount:12.45};
    const purchase = {...pending, transaction_id:"New-Fixture-Purchase",pending:false,date:"2026-11-29",amount:9.50,
        pending_transaction_id:pending.transaction_id, original_description:"Fixture grocery purchase"};
    let generation = 0, failWindow = true, failIncremental = true, getCalls = 0;
    const requests = [];
    const page = (next_cursor, extra = {}) => ({request_id:"fiction-run-" + ++generation,accounts,next_cursor,
        has_more:false,transactions_update_status:"HISTORICAL_UPDATE_COMPLETE",added:[],modified:[],removed:[],...extra});
    const source = {
        itemId:item, accountIds:[sourceAccount],
        get: async request => {
            getCalls++;
            assert.equal(request.start_date,fixture.proof.through);
            assert.equal(request.end_date,nowDay);
            assert.deepEqual(request.options.account_ids,[sourceAccount]);
            assert.equal(request.options.include_original_description,true);
            const offset = request.options.offset;
            assert.ok(offset === 0 || offset === 1);
            if (failWindow && offset === 1) throw Error("fixture source unavailable");
            return {request_id:"fiction-get-" + ++generation,item:{item_id:item},accounts,total_transactions:2,
                transactions:offset === 0 ? [retirement] : [pending]};
        },
        sync: async request => {
            requests.push(request.cursor);
            assert.equal(request.options.include_original_description,true);
            switch (request.cursor) {
                case "now": return page("temporary");
                case "temporary": return page("bounded-complete");
                case "bounded-complete": return page("intermediate",{has_more:true,
                    removed:[{account_id:sourceAccount,transaction_id:oldHold},{account_id:sourceAccount,transaction_id:pending.transaction_id}]});
                case "intermediate":
                    if (failIncremental) throw Error("fixture pagination interrupted");
                    return page("second-complete",{added:[purchase]});
                case "second-complete": return page("second-complete");
                default: throw Error("unexpected fixture cursor");
            }
        },
    };
    const connections = {withTransactionSource: async (id,read) => {assert.equal(id,"fiction");return read(source);}};
    const coordinator = () => new PlaidTransactionRefresh(root,library(),connections,{
        scope:readPlaidSyncScope, now:() => now,
        proof:(directory,before,candidate,delta,at) => preparePlaidSyncContributionProof(directory,before,candidate,delta,at,manifest),
    });
    const preview = service => service.request({action:"preview",id:"fiction"});
    const apply = (service,review) => service.request({action:"apply",review:review.review,expectedRevision:review.expectedRevision});
    const before = await library().read(), beforeBytes = await readFile(ledgerPath);
    assert.deepEqual(await goals(before), [8080,6190,7080]);
    const initial = coordinator();
    assert.equal((await initial.request({action:"status"})).status,"bootstrap-required");
    await assert.rejects(preview(initial), e => e.status === "source-incomplete");
    assert.deepEqual(await readFile(ledgerPath),beforeBytes);
    assert.equal((await library().readPlaidSyncHead()).headHash,null);
    failWindow = false;
    const catchup = await preview(initial);
    assert.equal(catchup.status,"review");
    assert.equal(catchup.mode,"catch-up");
    assert.equal(catchup.counts.added,1);
    assert.deepEqual(await readFile(ledgerPath),beforeBytes);
    const first = await apply(initial,catchup);
    assert.equal(first.status,"verified");
    assert.equal(first.alreadyApplied,false);
    const afterFirst = await library().read();
    assert.equal(afterFirst.data.transactions.length,before.data.transactions.length+1);
    assert.deepEqual(await goals(afterFirst),[9325,6190,7080]);
    assert.equal(afterFirst.data.transactions.some(r => r.id === ledgerId(pending.transaction_id)),false);
    assert.equal(afterFirst.data.transactions.some(row=>row.id===ledgerId(oldHold)),false);
    const boundedBytes = await readFile(ledgerPath), boundedGetCalls = getCalls;

    // Losing the in-memory service proves recovery reads the durable checkpoint.
    const restarted = coordinator();
    assert.equal((await restarted.request({action:"status"})).head,first.head);
    await assert.rejects(preview(restarted),e => e.status === "source-incomplete");
    assert.deepEqual(requests.slice(-2),["bounded-complete","intermediate"]);
    assert.deepEqual(await readFile(ledgerPath),boundedBytes);
    assert.equal((await library().readPlaidSyncHead()).manifest.cursor,"bounded-complete");
    failIncremental = false;
    const second = await preview(restarted);
    assert.deepEqual(requests.slice(-2),["bounded-complete","intermediate"]);
    assert.equal(second.mode,"incremental");
    assert.equal(second.counts.added,1);
    const saved = await apply(restarted,second);
    assert.equal(saved.status,"verified");
    const afterBytes = await readFile(ledgerPath);
    assert.equal((await apply(restarted,second)).alreadyApplied,true);
    const idle = await preview(coordinator());
    assert.equal(idle.status,"up-to-date");
    assert.equal(getCalls,boundedGetCalls);
    assert.deepEqual(await readFile(ledgerPath),afterBytes);
    const after = await library().read(), ids = after.data.transactions.map(r => r.id);
    assert.equal(new Set(ids).size,ids.length);
    assert.equal(ids.length,before.data.transactions.length+2);
    assert.equal(ids.includes(ledgerId(oldHold)),false, "Cancelling the older authorisation changes no posted row");
    for (const transaction of [retirement,purchase]) assert.equal(ids.filter(id => id === ledgerId(transaction.transaction_id)).length,1);
    assert.deepEqual(after.data.accounts,before.data.accounts);
    assert.deepEqual(after.decisions,before.decisions);
    assert.deepEqual(await goals(after),[9325,6190,7080]);
});
