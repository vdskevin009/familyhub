import test from "node:test";
import assert from "node:assert/strict";
import { createPlaidAccountsProvider } from "../apps/worker/dist/finance-plaid-provider.js";
import { PlaidAccountConnections } from "../apps/worker/dist/finance-plaid-connections.js";

const accountIds = ["fixture-account-a", "fixture-account-b"];
const connection = { id: "fixture-connection", institution: "Fixture Bank", institutionId: "fixture-bank",
  itemId: "fixture-item", accountIds, accessToken: "access-production-fixture" };
const item = { item_id: connection.itemId, institution_id: connection.institutionId,
  billed_products: ["transactions"], products: ["transactions"], consented_products: ["transactions"] };
const sync = { cursor: "fixture-checkpoint", count: 100, options: { include_original_description: true } };
const get = { start_date: "2026-01-01", end_date: "2026-01-31", options: {
  account_ids: accountIds, offset: 0, count: 100, include_original_description: true } };

function fixture(replies = {}) {
  const requests = [];
  const vault = { connections: [connection], pending: null };
  const config = { clientId: "fixture-client", secret: "fixture-secret", ownerId: "fixture-owner", environment: "production" };
  const provider = createPlaidAccountsProvider(config, async (url, init) => {
    const route = new URL(url).pathname;
    assert.equal(url, "https://production.plaid.com" + route);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    const payload = JSON.parse(init.body);
    assert.equal(payload.access_token, connection.accessToken);
    assert.equal(payload.secret, config.secret);
    assert.equal(payload.client_id, config.clientId);
    const { access_token, secret, client_id, ...body } = payload;
    requests.push({ route, body });
    const defaults = {
      "/item/get": { item },
      "/accounts/get": { item, accounts: accountIds.map(account_id => ({ account_id })) },
      "/transactions/sync": { added: [], modified: [], removed: [], has_more: false, next_cursor: "fixture-new" },
      "/transactions/get": { item, transactions: [], total_transactions: 0 },
    };
    assert.ok(Object.hasOwn(defaults, route));
    const reply = Object.hasOwn(replies, route) ? replies[route] : defaults[route];
    return reply instanceof Response ? reply : Response.json(reply);
  });
  const worker = new PlaidAccountConnections("fixture", { async read() { return { captures: [] }; } }, {
    async load() { return structuredClone(vault); },
    async save() { assert.fail("Transaction read must never write the vault"); },
    async stat() { return { isFile: () => true, size: 1 }; },
  }, async () => provider);
  return { requests, worker };
}

test("selected existing connection permits only scoped transaction reads while balance status remains independent", async () => {
  const { requests, worker } = fixture();
  await assert.rejects(worker.withTransactionSource("missing", () => assert.fail()), /unavailable/);
  assert.equal(requests.length, 0);
  let finished;
  const outcome = await worker.withTransactionSource(connection.id, async source => {
    assert.deepEqual(Object.keys(source).sort(), ["accountIds", "get", "itemId", "sync"]);
    assert.equal(source.itemId, connection.itemId);
    assert.deepEqual(source.accountIds, accountIds);
    const status = await worker.status();
    assert.deepEqual(status.connections, [{ id: connection.id, institution: "Fixture Bank", lastCaptureId: null }]);
    assert.equal((await source.get(get)).total_transactions, 0);
    const page = await source.sync(sync);
    finished = source;
    return page.next_cursor;
  });
  assert.equal(outcome, "fixture-new");
  assert.deepEqual(requests, [
    { route: "/item/get", body: {} }, { route: "/accounts/get", body: {} },
    { route: "/transactions/get", body: get }, { route: "/transactions/sync", body: sync },
  ]);
  await assert.rejects(finished.sync(sync), /ended/);
  assert.equal(requests.length, 4);
});

test("unknown consent, item or account drift prevents any transaction call", async () => {
  for (const override of [
    { "/item/get": { item: { ...item, billed_products: [], available_products: ["transactions"] } } },
    { "/item/get": { item: { ...item, consented_products: ["investments"] } } },
    { "/item/get": { item: { ...item, item_id: "other-item" } } },
    { "/item/get": { item: { ...item, institution_id: "other-bank" } } },
    { "/accounts/get": { item: { ...item, error: { error_code: "ITEM_LOGIN_REQUIRED" } }, accounts: accountIds.map(account_id=>({account_id})) } },
    { "/accounts/get": { item, accounts: [{ account_id: accountIds[0] }] } },
    { "/accounts/get": { item, accounts: [...accountIds, "not-enrolled"].map(account_id => ({ account_id })) } },
    { "/accounts/get": { item, accounts: [accountIds[0], accountIds[0]].map(account_id => ({ account_id })) } },
  ]) {
    const { requests, worker } = fixture(override);
    let called = false;
    await assert.rejects(worker.withTransactionSource(connection.id, async () => { called = true; }), /verify|verified|selection|unexpected/);
    assert.equal(called, false);
    assert.equal(requests.some(request => request.route.startsWith("/transactions/")), false);
  }
});

test("reject unbounded history or unauthorised fields before transport", async () => {
  const { requests, worker } = fixture();
  await worker.withTransactionSource(connection.id, async source => {
    for (const body of [{ ...sync, cursor: "" }, { ...sync, cursor: null }, { ...sync, count: -1 },
      { ...sync, options: { include_original_description: true, days_requested: 180 } }]) {
      await assert.rejects(source.sync(body), /unexpected/);
    }
    for (const body of [{ ...get, start_date: "2025-12-31" }, { ...get, end_date: "2026-02-30" },
      { ...get, options: { ...get.options, offset: -1 } },
      { ...get, options: { ...get.options, account_ids: [accountIds[0]] } }]) {
      await assert.rejects(source.get(body), /unexpected/);
    }
  });
  assert.deepEqual(requests.map(request => request.route), ["/item/get", "/accounts/get"]);
});

test("known pagination mutation has a stable sanitized code; other failures carry no provider detail", async () => {
  const mutation = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";
  const providerDetail = "fixture-private-debug";
  for (const code of [mutation, "UNRECOGNISED_ERROR"]) {
    const { worker } = fixture({ "/transactions/sync": Response.json({ error_code: code,
      error_message: providerDetail }, { status: 400 }) });
    await assert.rejects(worker.withTransactionSource(connection.id, source => source.sync(sync)), error => {
      assert.equal(error.message.includes(providerDetail), false);
      assert.equal(error.code, code === mutation ? mutation : undefined);
      return true;
    });
  }
});

test("wrong item on bounded read and an oversized stream fail closed", async () => {
  const wrong = fixture({ "/transactions/get": { item: { ...item, item_id: "different" }, transactions: [] } });
  await assert.rejects(wrong.worker.withTransactionSource(connection.id, source => source.get(get)), /unexpected/);
  const oversized = fixture({ "/transactions/sync": new Response(" ".repeat(4 * 1024 * 1024 + 1)) });
  await assert.rejects(oversized.worker.withTransactionSource(connection.id, source => source.sync(sync)), /unexpected/);
});

test("banking recovery accepts verified investment metadata without importing investment rows", async ()=>{
  const metadata=accountIds.map((account_id,i)=>({account_id,type:i?"investment":"depository"}));
  const unexpected={account_id:accountIds[1],transaction_id:"fixture-investment-row"};
  const {requests,worker}=fixture({
    "/accounts/get":{item,accounts:metadata},
    "/transactions/get":{item,accounts:metadata,transactions:[],total_transactions:0},
    "/transactions/sync":{accounts:metadata,added:[unexpected],modified:[],removed:[],has_more:false,next_cursor:"fixture-new"},
  });
  await worker.withTransactionSource(connection.id,async source=>{
    assert.deepEqual(source.accountIds,accountIds);
    const banking=source.banking;
    assert.ok(banking);
    assert.match(banking.inventoryHash,/^[a-f0-9]{64}$/);
    assert.deepEqual(banking.accountIds,[accountIds[0]]);
    await assert.rejects(banking.get(get),/unexpected/);
    const narrowed={...get,options:{...get.options,account_ids:[accountIds[0]]}};
    const read=await banking.get(narrowed);
    assert.deepEqual(read.accounts,[metadata[0]]);
    assert.deepEqual((await banking.sync(sync)).added,[unexpected],"unexpected delta must not silently disappear");
    assert.deepEqual(requests.at(-2).body,narrowed);
  });
});
