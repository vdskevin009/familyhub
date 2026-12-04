import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { accountCaptureId, AccountCapturesConflict, FinanceAccountCapturesStore } from "./finance-account-captures-store.js";
import { validateFinanceAccountCaptureSnapshot } from "./finance-account-captures-model.js";
import { loadPrivate, savePrivate } from "./private-store.js";
import {
  createPlaidAccountsProvider, PLAID_MAX_ITEMS, plaidAccountKey, plaidId, PlaidAccountError, verifyPlaidConfig,
  type PlaidItem, type PlaidProduct, type PlaidTransactionSource,
} from "./finance-plaid-provider.js";

type Connection = PlaidItem & { id: string };
type LinkSession = { id: string; url: string; expiresAt: string; linkToken: string; product: PlaidProduct; exchanging: boolean };
type Vault = { connections: Connection[]; pending: LinkSession | null };
type AccountsProvider = ReturnType<typeof createPlaidAccountsProvider>;
type Provider = Omit<AccountsProvider, "withTransactionSource"> & Partial<Pick<AccountsProvider, "withTransactionSource">>;

const credentialsFile = (directory: string) => join(directory, "finance", "plaid-production-credentials.dpapi");
const vaultFile = (directory: string) => join(directory, "finance", "plaid-production-items.dpapi");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const notConfigured = () => new PlaidAccountError("Set up the Plaid Production credentials on your FamilyHub PC.");
const badVault = () => new PlaidAccountError("The private Plaid connection store could not be verified. Its files have been kept.");

export class PlaidAccountConnections {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private captures: FinanceAccountCapturesStore,
    private local = { load: loadPrivate<unknown>, save: savePrivate, stat },
    private provider = async (): Promise<Provider> => {
      let value: unknown;
      try { value = await this.local.load(credentialsFile(this.directory)); }
      catch (error) { if (missing(error)) throw notConfigured(); throw new PlaidAccountError("The worker could not unlock its Plaid credentials."); }
      const config = verifyPlaidConfig(value);
      if (config.environment !== "production") throw notConfigured();
      return createPlaidAccountsProvider(config);
    }) {}

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action);
    this.queue = run.catch(() => {});
    return run;
  }

  private async vault(): Promise<Vault> {
    try {
      const value = await this.local.load(vaultFile(this.directory)) as Vault;
      if (!value || !Array.isArray(value.connections) || value.connections.length > PLAID_MAX_ITEMS) throw badVault();
      for (const row of value.connections) {
        if (!plaidId(row.id) || !plaidId(row.itemId) || !plaidId(row.institutionId) || typeof row.institution !== "string"
          || !plaidId(row.accessToken) || !row.accessToken.startsWith("access-production-") || !Array.isArray(row.accountIds)
          || !row.accountIds.length || row.accountIds.length > 100 || !row.accountIds.every(plaidId)
          || new Set(row.accountIds).size !== row.accountIds.length) throw badVault();
      }
      for (const field of ["id", "itemId", "institutionId"] as const) {
        if (new Set(value.connections.map(connection => connection[field])).size !== value.connections.length) throw badVault();
      }
      const pending = value.pending;
      if (pending !== null && (!plaidId(pending.id) || !plaidId(pending.linkToken)
        || !pending.linkToken.startsWith("link-production-") || !/^https:\/\/secure\.plaid\.com\/hl\/[A-Za-z0-9_-]{1,256}$/.test(pending.url)
        || !Number.isFinite(Date.parse(pending.expiresAt)) || typeof pending.exchanging !== "boolean"
        || (pending.product !== "transactions" && pending.product !== "investments"))) throw badVault();
      return value;
    } catch (error) { if (missing(error)) return { connections: [], pending: null }; throw badVault(); }
  }

  private async save(vault: Vault) {
    try { await this.local.save(vaultFile(this.directory), vault); }
    catch { throw new PlaidAccountError("Plaid connection state could not be saved. Check connection status before retrying."); }
  }

  private latestCapture(connection: Connection, state: Awaited<ReturnType<FinanceAccountCapturesStore["read"]>>) {
    const keys = new Set(connection.accountIds.map(id => plaidAccountKey(connection.itemId, id)));
    return [...state.captures].reverse().find(capture => capture.snapshot.accounts.length === keys.size
      && capture.snapshot.accounts.every(account => keys.has(account.sourceKey)));
  }

  private async describe(vault: Vault) {
    const configured = await this.local.stat(credentialsFile(this.directory)).then(info => info.isFile() && info.size > 0, () => false);
    const pending = vault.pending && {
      id: vault.pending.id,
      expiresAt: vault.pending.expiresAt,
      exchanging: vault.pending.exchanging,
      url: !vault.pending.exchanging && Date.now() < Date.parse(vault.pending.expiresAt) ? vault.pending.url : null,
    };
    const state = vault.connections.length ? await this.captures.read() : { revision: "empty", captures: [] };
    const connections = vault.connections.map(connection => ({ id: connection.id, institution: connection.institution,
      lastCaptureId: this.latestCapture(connection, state)?.id ?? null }));
    return { configured, pending, connections };
  }

  status() { return this.serial(async () => this.describe(await this.vault())); }

  start(product: PlaidProduct) {
    return this.serial(async () => {
      const vault = await this.vault();
      if (vault.pending?.exchanging) throw new PlaidAccountError("The last bank link could not be verified. Review the Plaid Dashboard before trying to link again.");
      if (vault.pending) return this.describe(vault);
      if (vault.connections.length >= PLAID_MAX_ITEMS) throw new PlaidAccountError("The Plaid Trial connection limit has been reached.");
      const provider = await this.provider();
      vault.pending = { ...await provider.start(product), id: randomUUID(), product, exchanging: false };
      await this.save(vault);
      return this.describe(vault);
    });
  }

  complete(id: string) {
    return this.serial(async () => {
      const vault = await this.vault();
      const link = vault.pending;
      if (!link || link.id !== id || link.exchanging) return this.describe(vault);
      const provider = await this.provider();
      if (Date.now() > Date.parse(link.expiresAt) + 5 * 60 * 60 * 1000) {
        vault.pending = null;
        await this.save(vault);
        return this.describe(vault);
      }
      const linkResult = await provider.check(link.linkToken, link.product);
      if (linkResult.status === "pending" && Date.now() < Date.parse(link.expiresAt)) return this.describe(vault);
      if (linkResult.status !== "ready") {
        vault.pending = null;
        await this.save(vault);
        return this.describe(vault);
      }
      if (vault.connections.some(connection => connection.institutionId === linkResult.selection.institutionId)) {
        vault.pending = null;
        await this.save(vault);
        throw new PlaidAccountError("This institution is already connected. Import its existing connection.");
      }
      // Record the attempt before exchange. A lost response or durable-write failure cannot replay it.
      link.exchanging = true;
      await this.save(vault);
      const item = await provider.exchange(linkResult.publicToken, linkResult.selection);
      if (vault.connections.some(connection => connection.itemId === item.itemId)) throw badVault();
      const connection = { ...item, id };
      vault.connections.push(connection);
      vault.pending = null;
      await this.save(vault);
      return this.describe(vault);
    });
  }

  async withTransactionSource<T>(id: string, callback: (source: PlaidTransactionSource) => Promise<T>): Promise<T> {
    // Snapshot the existing selection under the vault lock. Read-only pagination
    // does not own this queue or block an independently requested balance capture.
    const item = await this.serial(async () => (await this.vault()).connections.find(connection => connection.id === id));
    if (!item) throw new PlaidAccountError("Plaid connection unavailable.");
    const provider = await this.provider();
    if (!provider.withTransactionSource) throw new PlaidAccountError("Transaction reads are unavailable.");
    return provider.withTransactionSource(item, callback);
  }

  importAccounts(id: string) {
    return this.serial(async () => {
      const vault = await this.vault();
      const item = vault.connections.find(connection => connection.id === id);
      if (!item) throw new PlaidAccountError("Plaid connection unavailable.");
      const provider = await this.provider();
      const snapshot = validateFinanceAccountCaptureSnapshot(await provider.read(item));
      const previous = await this.captures.read();
      const previousCapture = this.latestCapture(item, previous);
      if (previousCapture?.snapshot.sourceSha256 === snapshot.sourceSha256) return this.describe(vault);
      const result = await this.captures.save(snapshot, previous.revision).catch(error => {
        if (error instanceof AccountCapturesConflict) throw new PlaidAccountError("An account version changed. Reload before importing again.");
        throw error;
      });
      const idAtSave = accountCaptureId("source-capture", snapshot);
      if (!result.captures.some(capture => capture.id === idAtSave)) throw new PlaidAccountError("The saved Plaid version could not be confirmed.");
      return this.describe(vault);
    });
  }
}
