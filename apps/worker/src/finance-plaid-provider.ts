import { createHash } from "node:crypto";
import { plaidCurrentNet, type FinanceAccountCaptureSnapshot, type FinanceCaptureAccount } from "./finance-account-captures-model.js";

export const PLAID_ACCOUNTS_CAPABILITY = "finance-plaid-accounts-v1";
export const PLAID_MAX_ITEMS = 10;
export type PlaidProduct = "transactions" | "investments";
export type PlaidConfig = { clientId: string; secret: string; ownerId: string; environment: "production" | "sandbox" };
export type PlaidSelection = { institutionId: string; institution: string; accountIds: string[] };
export type PlaidItem = PlaidSelection & { itemId: string; accessToken: string };
type Route = "/link/token/create" | "/link/token/get" | "/item/public_token/exchange" | "/accounts/get";
type JsonObject = Record<string, unknown>;

export class PlaidAccountError extends Error {}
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

export function createPlaidAccountsProvider(config: PlaidConfig, send = fetch) {
  async function call(route: Route, body: JsonObject): Promise<JsonObject> {
    try {
      const response = await send("https://" + config.environment + ".plaid.com" + route, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: { "Content-Type": "application/json", "Plaid-Version": "2020-09-14" },
        body: JSON.stringify({ ...body, client_id: config.clientId, secret: config.secret }),
      });
      const payload = object(await response.json());
      if (response.ok && !payload.error_code) return payload;
      switch (payload.error_code) {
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
