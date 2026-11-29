import { createHash } from "node:crypto";
import type { FinanceTransaction } from "./finance-model.js";

/** Ordered independently of ledger storage order; contains no exported transaction identifiers. */
export function transactionFactsDigest(transactions: FinanceTransaction[]): string {
    const facts = transactions.map(t => JSON.stringify([t.id,t.accountId,t.date,t.currency,t.outflowCents,
        t.description,t.status,t.occurrence,t.fingerprint,t.hints,t.sources,t.duplicateCandidate ?? false]));
    return createHash("sha256").update(JSON.stringify(facts.sort())).digest("hex");
}
