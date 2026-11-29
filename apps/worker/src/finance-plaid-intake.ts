import { createHash } from "node:crypto";
import type { FinanceAccount, FinanceState, FinanceTransaction } from "./finance-model.js";
import { financeTimestamp } from "./finance-observations.js";

type Fields = Record<string, unknown>;
export type PlaidIntakeBinding = { transactionId: string; ledgerId: string };
export type PlaidIntakeCounts = {
    received: number; pending: number; matched: number; relabelled: number; unchanged: number; added: number;
    missing: number; collisions: number; insufficient: number; conflicts: number;
    aliasesAdded: number; aliasesAlreadyPresent: number; aliasesSkipped: number;
};
export type PlaidBankEvidence = {
    sourceId: string; ledgerId: string | null; originalDescription?: string | null; bankReference?: string | null;
};
export type PlaidLabelIndex = {
    byOriginal: ReadonlyMap<string,string>;
    evidenceByFacts: ReadonlyMap<string, readonly PlaidBankEvidence[]>;
    statementOriginals: ReadonlyMap<string,string>;
    plaidByLedger?: ReadonlyMap<string,string>;
    auditLedgerByPlaid?: ReadonlyMap<string,string>;
};
export type PlaidIntakePlan = {
    transactions: FinanceTransaction[]; bindings: PlaidIntakeBinding[]; counts: PlaidIntakeCounts; evidenceHash: string; retrievedAt: string;
};
const limit = 30_000;
const invalid = (): never => { throw new Error("Plaid transaction evidence or account mapping is invalid."); };
const inconsistent = (): never => { throw new Error("The transaction identity index is inconsistent."); };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function fields(value: unknown, allowed?: readonly string[]): Fields {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (allowed && Object.keys(value).some(key => !allowed.includes(key)))) return invalid();
    return value as Fields;
}
function list(value: unknown, maximum: number): unknown[] {
    return Array.isArray(value) && value.length <= maximum ? value : invalid();
}
function opaqueId(value: unknown): string {
    // Validate without modifying the provider's original case, spaces or Unicode.
    if (typeof value !== "string" || !/\S/u.test(value) || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value)) return invalid();
    return value;
}
function day(value: unknown): string {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid();
    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value ? value : invalid();
}
function size(value: unknown, maximum: number): number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : invalid();
}
function amountCents(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return invalid();
    const cents = Math.round(value * 100);
    return Math.abs(cents) <= 1e13 && Math.abs(value * 100 - cents) <= 0.000001 ? cents : invalid();
}
function description(row: Fields): string {
    // Plaid calls original_description the financial institution's transaction description.
    // GET also returns name when the optional original description is unavailable.
    const text = row.original_description;
    if (text != null && typeof text !== "string") return invalid();
    const label = typeof text === "string" && /\S/u.test(text) ? text : row.name;
    return typeof label === "string" && /\S/u.test(label) && label.length <= 2_000 ? label : invalid();
}

function mappedAccounts(state: FinanceState, mapping: unknown): Map<string, FinanceAccount> {
    const accounts = new Map(state.data?.accounts.map(account => [account.id, account]));
    const source = new Map<string, FinanceAccount>(), used = new Set<string>();
    for (const entry of list(mapping, 100)) {
        const record = fields(entry, ["sourceAccountId", "accountId", "identityFingerprint"]);
        const sourceId = opaqueId(record.sourceAccountId);
        const account = accounts.get(opaqueId(record.accountId));
        if (!account || account.identity !== opaqueId(record.identityFingerprint) || used.has(account.id) || source.has(sourceId)) return invalid();
        used.add(account.id);
        source.set(sourceId, account);
    }
    return source.size ? source : invalid();
}

function sameSelection(values: unknown[], accounts: Map<string, FinanceAccount>): boolean {
    const ids = new Set(values.map(opaqueId));
    return ids.size === values.length && ids.size === accounts.size && [...ids].every(id => accounts.has(id));
}

type Capture = {
    from: string; through: string; retrievedAt: string; accounts: Map<string, FinanceAccount>; rows: Fields[];
};

function readCapture(state: FinanceState, input: unknown): Capture {
    const collection = fields(input, ["schema", "itemId", "from", "through", "retrievedAt", "accounts", "pages"]);
    if (collection.schema !== "familyhub.plaid-transaction-labels.v1") return invalid();
    const itemId = opaqueId(collection.itemId), from = day(collection.from), through = day(collection.through);
    const retrievedAt = financeTimestamp(collection.retrievedAt);
    if (from > through || through > retrievedAt.slice(0, 10)) return invalid();
    const accounts = mappedAccounts(state, collection.accounts);
    const rows: Fields[] = [], requests = new Set<string>();
    let total: number | undefined, pageSize: number | undefined;
    for (const entry of list(collection.pages, limit)) {
        const page = fields(entry, ["request", "response"]);
        const request = fields(page.request, ["start_date", "end_date", "options"]);
        const options = fields(request.options, ["account_ids", "offset", "count", "include_original_description"]);
        const count = size(options.count === undefined ? 100 : options.count, 500);
        const offset = options.offset === undefined ? 0 : size(options.offset, limit);
        if (!count || (pageSize !== undefined && count !== pageSize) ||
            options.include_original_description !== true ||
            request.start_date !== from || request.end_date !== through || offset !== rows.length ||
            !sameSelection(list(options.account_ids, 100), accounts)) return invalid();
        pageSize = count;
        const response = fields(page.response, ["accounts", "transactions", "total_transactions", "item", "request_id"]);
        const item = fields(response.item), requestId = opaqueId(response.request_id);
        if (item.item_id !== itemId || item.error != null || requests.has(requestId) ||
            !sameSelection(list(response.accounts, 100).map(a => fields(a).account_id), accounts)) return invalid();
        requests.add(requestId);
        const resultCount = size(response.total_transactions, limit);
        if (total !== undefined && (total !== resultCount || rows.length >= total)) return invalid();
        total = resultCount;
        const batch = list(response.transactions, count);
        if (batch.length !== Math.min(count, total - rows.length)) return invalid();
        for (const row of batch) rows.push(fields(row));
    }
    if (total === undefined || rows.length !== total) return invalid();
    return { from, through, retrievedAt, accounts, rows };
}

const credentialFields = new Set(["accesstoken", "clientid", "secret", "clientsecret", "linktoken", "publictoken",
    "authorization", "plaidclientid", "plaidsecret", "apikey", "password", "cookie", "setcookie"]);
function evidenceHash(collection: unknown): string {
    const json = JSON.stringify(collection, (key, value) => {
        if (credentialFields.has(key.replace(/[-_]/g, "").toLowerCase())) return invalid();
        return value;
    });
    if (!json || Buffer.byteLength(json, "utf8") > 20_000_000) return invalid();
    return digest(json);
}

/** The effective debit or credit date and signed currency minor units form a candidate group only. */
export const plaidLabelFacts = (accountId: string, date: string, currency: string, signedCents: number) =>
    JSON.stringify([accountId, date, currency, signedCents]);

function append<K,V>(groups: Map<K,V[]>, key: K, value: V) {
    const existing = groups.get(key);
    if (existing) existing.push(value);
    else groups.set(key, [value]);
}

function normalizedDescription(text: unknown): string {
    if (typeof text !== "string" || !text.length || text.length > 2_000) return "";
    // Punctuation inside a reference, date or other digit-bearing token is substantive.
    // Layout punctuation between words (for example, a separate em dash) can differ.
    const tokens = text.normalize("NFC").toUpperCase().split(/\s+/u);
    const refTag = /^(?:REF|REFERENCE|RÉFÉRENCE|TRACE|ID|NO|NUMBER)[:#.]?$/;
    return tokens.map((token,i) => /\d/u.test(token) || (i>0 && refTag.test(tokens[i-1])) ||
            /^(?:REF|REFERENCE|TRACE|ID)[:#]\S/.test(token) ? token : token.replace(/\p{P}+/gu," "))
        .join(" ").replace(/\s+/gu," ").trim();
}

// Commodity descriptions and presentation details cannot independently identify a bank movement.
const genericWords = new Set((
    "A ACH ACCOUNT ACCOUNTS ACCT ACHAT ACHATS ADMINISTRATIFS ADHESION AGREEMENT ANNUAL ANNUEL ANNUELLE ATM AUTH AUTHORIZATION AUTO AUTOMATED AUTOMATIC AUTOMATIQUE BANCAIRE BANK BANKING BILLING BORDER " +
    "BANQUE BILL BRANCH BY CA CAD CAN CANADA CARTE CARD CASH CC CENTRE CHECK CHEQUE CHQ CITY CODE COM COMPANY " +
    "COMPTE CONTACTLESS CORP CORPORATION CREDIT CR CROSS CUSTOMER DE DEBIT DEDUCTION DEP DEPOSIT DEPOT DES DIRECT DOCUMENT DR " +
    "DU E EFT ELECTRONIC ELECTRONIQUE EN ENTRY ET ETRANSFER EXTERNAL FEE FOR FRAIS FROM FUNDS HOLD INC INSTITUTION " +
    "INTERAC INTERNAL INTERNET INTL LA LE LES LTD LIMITED LOCATION LOC MAGASIN MASTERCARD MEMO MERCHANT MOBILE MONEY " +
    "MEMBERSHIP MENSUEL MENSUELLE MENSUELS MONTHLY NA NEW NO NON NUMBER OF ONLINE OPERATION ORDER OTHER PAIEMENT PAID PAY PAYMENT PAYMENTS PAYROLL PENDING " +
    "POINT POS POSTED PRE PREAUTHORIZED PREAUTH PREAUTORISE PRELEVEMENT PURCHASE PURCHASES RECORD RECURRENT RECURRING REFERENCE REF REFUND REGULAR RETAIL RETOUR " +
    "RETRAIT RETRAITS REVERSAL RECEIVED RECU SALE SALES SAVINGS SENT SERVICE SERVICES SHOP SIGNATURE SOURCE STORE SUCCURSALE TAP " +
    "TERMINAL THANK THE TFR TO TRANS TRANSACTION TRANSACTIONS TRANSFER TRANSFERS TRANSFERT TRANSFERTS TRF UNKNOWN " +
    "UNSPECIFIED VENTE VERSEMENT VIA VIREMENT VIREMENTS VISA WEB WIRE WITHDRAWAL WITHDRAWALS XFER"
).split(/\s+/));
function distinctWords(text: string): string[] {
    // Accent folding is restricted to excluding generic French banking terms. It never establishes equality.
    const words = text.split(" ").filter(w => /^\p{L}{3,}$/u.test(w) &&
        !genericWords.has(w.normalize("NFD").replace(/\p{M}/gu,"")));
    return [...new Set(words)];
}
function sufficientlySpecific(text: string, counterparties: string[]): boolean {
    const words = distinctWords(text);
    if (words.length < 2 || !words.some(w => w.length >= 4)) return false;
    // An exact narrative alone may be boilerplate. Look for a separately identified merchant
    // within the original, or an explicit legal business name in the bank's own wording.
    const surrounded = " " + text + " ";
    return counterparties.some(name => distinctWords(name).some(w => w.length >= 4) && surrounded.includes(" "+name+" ")) ||
        /\b(?:INC|INCORPORATED|LTD|LIMITED|LTÉE|LTEE|LLC|CORP|CORPORATION)\b/u.test(text);
}
function bankReference(value: unknown): string | null {
    // Only an explicit bank payment reference, never an embedded merchant, terminal or destination identifier.
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{5,63}$/.test(value)) return null;
    const compact = value.replace(/-/g, "");
    if (compact.length < 8 || new Set(compact).size < 4 || !/\d/.test(compact) || !/[A-Za-z]/.test(compact)) return null;
    if (/X{3,}/i.test(compact) ||
        /^(?:MASK|CARD|CARTE|STORE|MAGASIN|MERCH|TERMINAL|BRANCH|SUCCURSALE|REGISTER|CAISSE|ACCT|ACCOUNT|TFR|DATE|PENDING|UNKNOWN|POS|ATM|MCC|IBAN)/i.test(compact)) return null;
    return value;
}
function paymentReference(row: Fields): string | null {
    if (row.payment_meta == null) return null;
    return bankReference(fields(row.payment_meta).reference_number);
}

type DirectRow = {
    id: string; facts: string; original: string; reference: string | null; display: string; pending: boolean; counterparties:string[];
};
function directRows(capture: Capture): DirectRow[] {
    const seen = new Set<string>();
    return capture.rows.map(row => {
        const id = opaqueId(row.transaction_id);
        if (seen.has(id)) return invalid();
        seen.add(id);
        const account = capture.accounts.get(opaqueId(row.account_id)), date = day(row.date);
        const cents = amountCents(row.amount), currency = row.iso_currency_code;
        if (!account || date < capture.from || date > capture.through || typeof row.pending !== "boolean" ||
            typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return invalid();
        const names: unknown[] = [row.merchant_name];
        if (Array.isArray(row.counterparties)) for (const counterparty of row.counterparties) {
            if (counterparty?.type === "merchant") names.push(counterparty.name);
        }
        return { id, facts: plaidLabelFacts(account.id,date,currency,cents), original: normalizedDescription(row.original_description),
            reference: paymentReference(row), display: row.pending ? "" : description(row), pending: row.pending,
            counterparties:names.map(normalizedDescription).filter(Boolean) };
    });
}

type ProofOutcome = "verified" | "collisions" | "insufficient" | "conflicts";
function corroboration(direct: DirectRow, saved: FinanceTransaction, evidence: readonly PlaidBankEvidence[],
    statement: string | undefined, nonuniqueReferences: ReadonlySet<string>): ProofOutcome {
    const sources = new Set(evidence.map(row => row.sourceId));
    if (sources.size > 1 || saved.duplicateCandidate) return "collisions";
    if (evidence.some(row => row.ledgerId !== null && row.ledgerId !== saved.id)) return "conflicts";
    // An unresolved native row might be a second movement. Its words cannot stand in for evidence about this register row.
    if (evidence.some(row => row.ledgerId === null)) return "insufficient";
    const originals = new Set([statement,...evidence.map(e => e.originalDescription)].map(normalizedDescription).filter(Boolean));
    const references = new Set(evidence.map(e => bankReference(e.bankReference)).filter((r):r is string => r !== null));
    if (references.size > 1 || originals.size > 1) return "conflicts";
    if (direct.reference && references.size && !references.has(direct.reference)) return "conflicts";
    const original = originals.values().next().value;
    const compatibleOriginal = !!direct.original && !!original && direct.original === original;
    if (direct.reference && references.has(direct.reference)) {
        if (nonuniqueReferences.has(direct.reference)) return "collisions";
        // Independently supplied descriptions may be absent; contradictory bank details veto a reference.
        if (direct.original && original && !compatibleOriginal) return "conflicts";
        return "verified";
    }
    return compatibleOriginal && sufficientlySpecific(direct.original,direct.counterparties) ? "verified" : "insufficient";
}

/** Select only corroborated, existing posted entries. No workflow from this projection can append a transaction. */
export function planPlaidIntake(state: FinanceState, collection: unknown, index: PlaidLabelIndex): PlaidIntakePlan {
    if (!state.data) return invalid();
    const capture = readCapture(state,collection), hash = evidenceHash(collection);
    const incoming = directRows(capture);
    const transactions = [...state.data.transactions];
    const positions = new Map(transactions.map((row,i) => [row.id,i]));
    if (positions.size !== transactions.length) return inconsistent();
    const registerGroups = new Map<string,FinanceTransaction[]>(), directGroups = new Map<string,DirectRow[]>();
    for (const row of transactions) append(registerGroups,plaidLabelFacts(row.accountId,row.date,row.currency,row.outflowCents),row);
    for (const row of incoming) append(directGroups,row.facts,row);

    const referenceFacts = new Map<string,string>(), nonuniqueReferences = new Set<string>();
    const nativeFacts = new Map<string,string>(), conflictingNativeIds = new Set<string>();
    function observe(map: Map<string,string>, conflicts: Set<string>, id: string, facts: string) {
        const previous = map.get(id);
        if (previous !== undefined && previous !== facts) conflicts.add(id);
        else map.set(id,facts);
    }
    for (const [facts,records] of index.evidenceByFacts) {
        for (const e of records) {
            observe(nativeFacts,conflictingNativeIds,e.sourceId,facts);
            const ref = bankReference(e.bankReference);
            if (ref) observe(referenceFacts,nonuniqueReferences,ref,facts);
        }
    }
    for (const row of incoming) {
        if (row.reference) observe(referenceFacts,nonuniqueReferences,row.reference,row.facts);
    }

    // A committed alias is a veto in either direction, even if the caller has only one index.
    const auditByPlaid = new Map<string,string>();
    const auditByLedger = new Map<string,string>();
    function rememberAlias(plaidId: string, ledgerId: string) {
        if ((auditByPlaid.has(plaidId) && auditByPlaid.get(plaidId) !== ledgerId) ||
            (auditByLedger.has(ledgerId) && auditByLedger.get(ledgerId) !== plaidId)) return inconsistent();
        auditByPlaid.set(plaidId,ledgerId);
        auditByLedger.set(ledgerId,plaidId);
    }
    for (const [plaidId,ledgerId] of index.auditLedgerByPlaid ?? []) rememberAlias(plaidId,ledgerId);
    for (const [ledgerId,plaidId] of index.plaidByLedger ?? []) rememberAlias(plaidId,ledgerId);
    const counts: PlaidIntakeCounts = { received:incoming.length, pending:0, matched:0, relabelled:0, unchanged:0,
        added:0, missing:0, collisions:0, insufficient:0, conflicts:0, aliasesAdded:0, aliasesAlreadyPresent:0, aliasesSkipped:0 };
    const bindings: PlaidIntakeBinding[] = [];
    for (const row of incoming) {
        if (row.pending) { counts.pending++; continue; }
        const group = registerGroups.get(row.facts) ?? [];
        const evidence = index.evidenceByFacts.get(row.facts) ?? [];
        if (directGroups.get(row.facts)!.length > 1 || group.length > 1 ||
            evidence.some(e => conflictingNativeIds.has(e.sourceId))) { counts.collisions++; continue; }
        const bound = index.byOriginal.get(row.id);
        const alias = auditByPlaid.get(row.id);
        if ([bound,alias].some(id=>id!==undefined && (group.length!==1 || group[0].id!==id))) { counts.conflicts++; continue; }
        if (!group.length) { counts.missing++; continue; }
        const saved = group[0], previousPlaid = auditByLedger.get(saved.id);
        if (saved.status !== "posted" || previousPlaid !== undefined && previousPlaid !== row.id ||
            state.decisions[saved.id]?.nature === "duplicate") { counts.conflicts++; continue; }
        const outcome = corroboration(row,saved,evidence,index.statementOriginals.get(saved.id),nonuniqueReferences);
        if (outcome !== "verified") { counts[outcome]++; continue; }
        bindings.push({transactionId:row.id,ledgerId:saved.id});
        counts.matched++;
        if (alias===saved.id) counts.aliasesAlreadyPresent++;
        else counts.aliasesAdded++;
        if ((saved.displayDescription ?? saved.description) === row.display) counts.unchanged++;
        else {
            transactions[positions.get(saved.id)!] = { ...saved,displayDescription:row.display };
            counts.relabelled++;
        }
    }
    counts.aliasesSkipped=counts.received-counts.pending-counts.matched;
    return { transactions,bindings,counts,evidenceHash:hash,retrievedAt:capture.retrievedAt };
}
