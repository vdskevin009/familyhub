import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlaidAccountsProvider } from "../apps/worker/dist/finance-plaid-provider.js";
import { PlaidAccountConnections } from "../apps/worker/dist/finance-plaid-connections.js";
import { FinanceAccountCapturesStore } from "../apps/worker/dist/finance-account-captures-store.js";

const config = { clientId: "fixture-client", secret: "fixture-secret", ownerId: "fixture-owner", environment: "production" };
const linkToken = "link-production-fixture";
const requestToken = "public-production-fixture";
const accessToken = "access-production-fixture";
const selected = ["bank_fixture", "card_fixture", "unknown_fixture"];
const institution = { institution_id: "ins_fixture", name: "Fixture Bank" };
const completed = {
  link_token: linkToken,
  metadata: { initial_products: ["transactions"], country_codes: ["CA"] },
  link_sessions: [{ finished_at: "2026-01-01T00:00:00Z", results: { item_add_results: [
    { public_token: requestToken, institution, accounts: selected.map(id => ({ id })) },
  ] } }],
};

function providerFixture() {
  const state = { requests: [], linkInfo: completed, short: false, failExchange: false, balance: 25.00 };
  const provider = createPlaidAccountsProvider(config, async (url, init) => {
    assert.equal(new URL(url).origin, "https://production.plaid.com");
    assert.equal(init.redirect, "error");
    const route = new URL(url).pathname;
    const body = JSON.parse(init.body);
    state.requests.push(route);
    assert.equal(body.client_id, config.clientId);
    assert.equal(body.secret, config.secret);
    switch (route) {
      case "/link/token/create":
        assert.deepEqual(body.products, ["transactions"]);
        assert.deepEqual(body.country_codes, ["CA"]);
        return Response.json({ link_token: linkToken, expiration: new Date(Date.now() + 900_000).toISOString(), hosted_link_url: "https://secure.plaid.com/hl/fixture" });
      case "/link/token/get":
        assert.equal(body.link_token, linkToken);
        return Response.json(state.linkInfo);
      case "/item/public_token/exchange":
        assert.equal(body.public_token, requestToken);
        if (state.failExchange) throw new Error("transport response lost");
        return Response.json({ item_id: "fixture-item", access_token: accessToken });
      case "/accounts/get":
        assert.equal(body.access_token, accessToken);
        assert.deepEqual(body.options.account_ids, selected);
        return Response.json({
          request_id: "fixture-" + state.requests.length,
          item: { item_id: "fixture-item", institution_id: institution.institution_id },
          accounts: [
            { account_id: selected[0], type: "depository", name: "Checking", mask: "4321", balances: { current: state.balance, iso_currency_code: "CAD" } },
            { account_id: selected[1], type: "credit", name: "Card", balances: { current: 10.28, iso_currency_code: "USD" } },
            ...(state.short ? [] : [{ account_id: selected[2], type: "other", name: "Unknown", balances: { current: null, iso_currency_code: null } }]),
          ],
        });
      default: assert.fail("Unexpected Plaid route");
    }
  });
  return { state, provider };
}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "familyhub-plaid-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const captures = new FinanceAccountCapturesStore(dir, "plaid");
  const vault = new Map();
  const local = {
    async load(path) {
      if (!vault.has(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return structuredClone(vault.get(path));
    },
    async save(path, value) { vault.set(path, structuredClone(value)); },
    async stat() { return { size: 100, isFile: () => true }; },
  };
  const { state, provider } = providerFixture();
  const restart = () => new PlaidAccountConnections(dir, captures, local, async () => provider);
  return { dir, captures, state, restart };
}

test("Hosted Link is exchanged once and explicitly selected balances are verified after durable import", async t => {
  const { captures, dir, state, restart } = await setup(t);
  let worker = restart();
  const started = await worker.start("transactions");
  const id = started.pending.id;
  assert.equal(started.pending.url, "https://secure.plaid.com/hl/fixture");
  assert.equal(JSON.stringify(started).includes(linkToken), false);
  state.linkInfo = { ...completed, link_sessions: [] };
  assert.equal((await worker.complete(id)).pending.id, id);
  assert.equal(state.requests.includes("/item/public_token/exchange"), false);
  state.linkInfo = completed;
  worker = restart();
  const linked = await worker.complete(id);
  assert.equal(linked.pending, null);
  assert.deepEqual(linked.connections, [{ id, institution: "Fixture Bank", lastCaptureId: null }]);
  await worker.complete(id);
  const imported = await worker.importAccounts(id);
  const capture = (await captures.read()).captures[0];
  assert.equal(imported.connections[0].lastCaptureId, capture.id);
  assert.equal(capture.snapshot.source, "plaid");
  assert.equal(capture.snapshot.coverage, "complete");
  assert.equal(capture.snapshot.accounts.find(row => row.kind === "depository").netBalance.amountCents, 2500);
  assert.deepEqual(capture.snapshot.accounts.find(row => row.kind === "credit").netBalance, {
    amountCents: -1028, currency: "USD", sourceAsOf: null, basis: "plaid-current-v1",
  });
  assert.equal(capture.snapshot.accounts.find(row => row.kind === "unknown").balance, null);
  for (const privateValue of [accessToken, requestToken, ...selected, '"mask"']) {
    assert.equal(JSON.stringify(capture).includes(privateValue), false);
  }
  worker = restart();
  assert.equal((await worker.status()).connections[0].lastCaptureId, capture.id);
  await worker.importAccounts(id);
  assert.equal((await captures.read()).captures.length, 1);
  state.short = true;
  await assert.rejects(worker.importAccounts(id), /unexpected/);
  assert.equal((await captures.read()).captures.length, 1);
  assert.equal(state.requests.filter(route => route === "/item/public_token/exchange").length, 1);
  assert.deepEqual((await new FinanceAccountCapturesStore(dir).read()).captures, []);
});

test("ambiguous exchange remains reserved after restart and cannot exchange twice", async t => {
  const { captures, state, restart } = await setup(t);
  const worker = restart();
  const id = (await worker.start("transactions")).pending.id;
  state.failExchange = true;
  await assert.rejects(worker.complete(id), /could not verify/);
  const after = restart();
  const resumed = await after.complete(id);
  assert.equal(resumed.pending.exchanging, true);
  assert.equal(resumed.pending.url, null);
  assert.deepEqual(resumed.connections, []);
  await assert.rejects(after.start("transactions"), /last bank link/);
  assert.equal(state.requests.filter(route => route === "/item/public_token/exchange").length, 1);
  assert.deepEqual((await captures.read()).captures, []);
});
