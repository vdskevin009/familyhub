import { createHash } from "node:crypto";
import { plaidCurrentNet, type FinanceAccountCaptureSnapshot, type FinanceCaptureAccount } from "./finance-account-captures-model.js";

export const PLAID_ACCOUNTS_CAPABILITY = "finance-plaid-accounts-v1";
export const PLAID_MAX_ITEMS = 10;
export type PlaidProduct = "transactions" | "investments";
export type PlaidConfig = { clientId: string; secret: string; ownerId: string; environment: "production" | "sandbox" };
export type PlaidSelection = { institutionId: string; institution: string; accountIds: string[] };
export type PlaidItem = PlaidSelection & { itemId: string; accessToken: string };
type Route = "/link/token/create" | "/link/token/get" | "/item/public_token/exchange" | "/accounts/get" | "/item/get" | "/transactions/sync" | "/transactions/get";
type JsonObject = Record<string, unknown>;

/** Private worker capability. Raw provider pages must stay inside the guarded collector. */
export type PlaidTransactionSource = {
  itemId: string;
  accountIds: string[];
  banking?: PlaidTransactionSource;
  inventoryHash?: string;
  sync(body: JsonObject): Promise<JsonObject>;
  get(body: JsonObject): Promise<JsonObject>;
};

export class PlaidAccountError extends Error {}
class PlaidPaginationMutation extends PlaidAccountError {
  readonly code = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";
}
const invalid = () => new PlaidAccountError("Plaid returned unexpected account or connection data.");
const object = (value: unknown): JsonObject => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as JsonObject;
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const plaidAccountKey = (itemId: string, accountId: string) => "fsi_" + digest([itemId, accountId]);
export const plaidId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const token = (value: unknown, type: string, environment: PlaidConfig["environment"]): string => {
  if (!plaidId(value) || !value.startsWith(type + "-" + environment + "-")) throw invalid();
  return value;
};
const label = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) throw invalid();
  return value.trim();
};
export function verifyPlaidConfig(value: unknown): PlaidConfig {
  const config = object(value);
  if (!plaidId(config.clientId) || !plaidId(config.secret) || !plaidId(config.ownerId)
    || (config.environment !== "production" && config.environment !== "sandbox")) throw invalid();
  return { clientId: config.clientId, secret: config.secret, ownerId: config.ownerId, environment: config.environment };
}

// A size cap also applies to chunked responses without a declared length.
async function boundedProviderObject(response: Response): Promise<JsonObject> {
  const maxBytes = 4 * 1024 * 1024;
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw invalid();
      json += decoder.decode(value, { stream: true });
    }
    return object(JSON.parse(json + decoder.decode()));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function onlyKeys(body: JsonObject, permitted: string[]) {
  if (Object.keys(body).some(key => !permitted.includes(key))) throw invalid();
}

function sameAccounts(candidate: unknown, selected: string[]): boolean {
  if (!Array.isArray(candidate) || candidate.length !== selected.length) return false;
  const remaining = new Set(selected);
  return candidate.every(value => typeof value === "string" && remaining.delete(value));
}

function isoDay(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid();
  const date = Date.parse(value + "T00:00:00.000Z");
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value) throw invalid();
  return date;
}

export function createPlaidAccountsProvider(config: PlaidConfig, send = fetch) {
  async function call(route: Route, body: JsonObject, bounded = false): Promise<JsonObject> {
    try {
      const response = await send("https://" + config.environment + ".plaid.com" + route, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: { "Content-Type": "application/json", "Plaid-Version": "2020-09-14" },
        body: JSON.stringify({ ...body, client_id: config.clientId, secret: config.secret }),
      });
      const payload = bounded ? await boundedProviderObject(response) : object(await response.json());
      if (response.ok && !payload.error_code) return payload;
      switch (payload.error_code) {
        case "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION":
          if (route === "/transactions/sync") throw new PlaidPaginationMutation("The transaction pages changed during collection.");
          throw invalid();
        case "ITEM_LOGIN_REQUIRED": throw new PlaidAccountError("Your bank requires authorization again. Review the connection in Plaid before another import.");
        case "INVALID_API_KEYS": throw new PlaidAccountError("Plaid rejected the worker credentials for this environment.");
        case "UNAUTHORIZED_ENVIRONMENT": case "PRODUCT_NOT_ENABLED":
          throw new PlaidAccountError("The Plaid Dashboard has not enabled this environment or product.");
        default: throw new PlaidAccountError("Plaid could not complete this request. Check the Plaid Dashboard activity.");
      }
    } catch (error) {
      if (error instanceof PlaidAccountError) throw error;
      throw new PlaidAccountError("The worker could not verify a response from Plaid.");
    }
  }

  return {
    async start(product: PlaidProduct) {
      const result = await call("/link/token/create", {
        client_name: "FamilyHub", user: { client_user_id: config.ownerId },
        country_codes: ["CA"], language: "en", products: [product],
        hosted_link: { url_lifetime_seconds: 900 },
      });
      const url = result.hosted_link_url;
      const expiry = typeof result.expiration === "string" ? Date.parse(result.expiration) : NaN;
      if (typeof url !== "string" || !/^https:\/\/secure\.plaid\.com\/hl\/[A-Za-z0-9_-]{1,256}$/.test(url)
        || !Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 1_200_000) throw invalid();
      return { url, expiresAt: new Date(expiry).toISOString(), linkToken: token(result.link_token, "link", config.environment) };
    },

    async check(linkToken: string, product: PlaidProduct) {
      const result = await call("/link/token/get", { link_token: linkToken });
      if (result.link_token !== linkToken || !Array.isArray(result.link_sessions)) throw invalid();
      const metadata = object(result.metadata);
      if (JSON.stringify(metadata.initial_products) !== JSON.stringify([product])
        || JSON.stringify(metadata.country_codes) !== '["CA"]') throw invalid();
      const sessions = result.link_sessions.map(object).filter(session => session.finished_at);
      if (!sessions.length) return { status: "pending" as const };
      if (sessions.length !== 1) throw invalid();
      const session = sessions[0];
      const results = session.results == null ? {} : object(session.results);
      const adds = results.item_add_results ?? [];
      if (!Array.isArray(adds) || adds.length > 1) throw invalid();
      if (!adds.length && !session.on_success) return { status: "closed" as const };
      const item = object(adds[0] ?? session.on_success);
      const details = adds.length ? item : object(item.metadata);
      const institution = object(details.institution);
      if (!plaidId(institution.institution_id) || !Array.isArray(details.accounts)
        || details.accounts.length < 1 || details.accounts.length > 100) throw invalid();
      const accountIds = details.accounts.map(value => object(value).id);
      if (!accountIds.every(plaidId) || new Set(accountIds).size !== accountIds.length) throw invalid();
      return { status: "ready" as const, publicToken: token(item.public_token, "public", config.environment),
        selection: { institutionId: institution.institution_id, institution: label(institution.name), accountIds } };
    },

    async exchange(publicToken: string, selection: PlaidSelection): Promise<PlaidItem> {
      const result = await call("/item/public_token/exchange", { public_token: publicToken });
      if (!plaidId(result.item_id)) throw invalid();
      return { ...selection, itemId: result.item_id, accessToken: token(result.access_token, "access", config.environment) };
    },

    async withTransactionSource<T>(item: PlaidItem, callback: (source: PlaidTransactionSource) => Promise<T>): Promise<T> {
      const auth = { access_token: token(item.accessToken, "access", config.environment) };
      const matchesItem = (value: unknown) => {
        const returned = object(value);
        if (returned.item_id !== item.itemId || returned.institution_id !== item.institutionId || returned.error != null) throw invalid();
        return returned;
      };
      const entry = matchesItem((await call("/item/get", auth, true)).item);
      // available_products alone means this call could enable a new product.
      if (entry.error != null || !Array.isArray(entry.billed_products) || !entry.billed_products.includes("transactions")
        || (entry.products != null && (!Array.isArray(entry.products) || !entry.products.includes("transactions")))
        || (entry.consented_products != null && (!Array.isArray(entry.consented_products) || !entry.consented_products.includes("transactions")))) {
        throw new PlaidAccountError("Existing Transactions access could not be verified for this connection.");
      }

      // /sync without an account filter covers the entire Item. A newly linked account
      // or a changed selection invalidates this scope before any transaction request.
      const inventory = await call("/accounts/get", auth, true);
      matchesItem(inventory.item);
      if (!Array.isArray(inventory.accounts)
        || !sameAccounts(inventory.accounts.map(row => object(row).account_id), item.accountIds)) {
        throw new PlaidAccountError("The current Plaid account selection has changed. Review the transaction scope.");
      }
      let open = true;
      const checked = (body: JsonObject) => {
        if (!open) throw new PlaidAccountError("The transaction read has ended.");
        const options = object(object(body).options);
        if (options.include_original_description !== true) throw invalid();
        return options;
      };
      const makeSource = (accountIds:string[], excluded:ReadonlySet<string>, inventoryHash?:string):PlaidTransactionSource => {
        const visible = (value:JsonObject) => {
          if (!excluded.size) return value;
          if (!Array.isArray(value.accounts)) throw invalid();
          const found = new Set<string>();
          const accounts=value.accounts.filter(v=>{
            const id=object(v).account_id;
            if (!plaidId(id) || !item.accountIds.includes(id) || found.has(id)) throw invalid();
            found.add(id);
            return !excluded.has(id);
          });
          // Filter only account metadata. An unexpected transaction or removal
          // remains in the response and fails the downstream strict scope check.
          return {...value,accounts};
        };
        return {
          itemId:item.itemId,accountIds:[...accountIds],...(inventoryHash?{inventoryHash}:{}),
          async sync(body) {
            const options = checked(body);
            onlyKeys(body, ["cursor", "count", "options"]);
            onlyKeys(options, ["include_original_description"]);
            if (typeof body.cursor !== "string" || !/^[A-Za-z0-9+/=_-]{1,256}$/.test(body.cursor)
              || !Number.isInteger(body.count) || Number(body.count) < 1 || Number(body.count) > 500) throw invalid();
            return visible(await call("/transactions/sync", { ...auth, cursor: body.cursor, count: body.count,
              options: { include_original_description: true } }, true));
          },
          async get(body) {
            const options = checked(body);
            onlyKeys(body, ["start_date", "end_date", "options"]);
            onlyKeys(options, ["account_ids", "count", "offset", "include_original_description"]);
            const start = isoDay(body.start_date);
            const end = isoDay(body.end_date);
            if (start > end || end - start > 30 * 86_400_000 || !sameAccounts(options.account_ids, accountIds)
              || !Number.isInteger(options.count) || Number(options.count) < 1 || Number(options.count) > 500
              || !Number.isSafeInteger(options.offset) || Number(options.offset) < 0 || Number(options.offset) >= 2400) throw invalid();
            const result = await call("/transactions/get", { ...auth, start_date: body.start_date, end_date: body.end_date,
              options: { account_ids: [...accountIds], count: options.count, offset: options.offset,
                include_original_description: true } }, true);
            matchesItem(result.item);
            return visible(result);
          },
        };
      };
      try {
        const source=makeSource(item.accountIds,new Set());
        const selected=inventory.accounts.map(v=>{
          const account=object(v);
          return [account.account_id as string,account.type] as const;
        });
        if (selected.every(([,kind])=>kind==="credit" || kind==="depository" || kind==="investment")) {
          const active=selected.filter(([,kind])=>kind!=="investment").map(([id])=>id);
          const exclusions=new Set(selected.filter(([,kind])=>kind==="investment").map(([id])=>id));
          if (active.length) source.banking=makeSource(active,exclusions,
            digest([...selected].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)));
        }
        return await callback(source);
      } finally { open = false; }
    },

    async read(item: PlaidItem): Promise<FinanceAccountCaptureSnapshot> {
      const result = await call("/accounts/get", { access_token: item.accessToken, options: { account_ids: item.accountIds } });
      const collectedAt = new Date().toISOString();
      const returned = object(result.item);
      const selected = new Set(item.accountIds);
      if (returned.item_id !== item.itemId || returned.institution_id !== item.institutionId
        || !Array.isArray(result.accounts) || result.accounts.length !== selected.size) throw invalid();
      const accounts = result.accounts.map((value): FinanceCaptureAccount => {
        const row = object(value);
        if (!plaidId(row.account_id) || !selected.delete(row.account_id)) throw invalid();
        const balances = object(row.balances);
        const currency = balances.iso_currency_code;
        const current = balances.current;
        if (current !== null && (typeof current !== "number" || !Number.isFinite(current))) throw invalid();
        const amountCents = current === null ? null : Math.round(current * 100);
        if (amountCents !== null && (!Number.isSafeInteger(amountCents) || Math.abs(amountCents) > 1e12)) throw invalid();
        const kind = row.type === "depository" || row.type === "investment" || row.type === "credit" || row.type === "loan" ? row.type : "unknown";
        const account: FinanceCaptureAccount = {
          provider: "plaid", sourceKey: plaidAccountKey(item.itemId, row.account_id),
          institution: item.institution, name: label(row.name), kind, credit: null, netBalance: null,
          balance: amountCents !== null && typeof currency === "string" && /^[A-Z]{3}$/.test(currency)
            ? { amountCents, currency, sourceAsOf: null } : null,
        };
        account.netBalance = plaidCurrentNet(account);
        return account;
      });
      accounts.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));
      return { schemaVersion: 1, source: "plaid", collectedAt, coverage: "complete",
        sourceAccountCount: accounts.length, sourceSha256: digest(accounts), supersedesCaptureId: null, accounts };
    },
  };
}
