import type { FinanceImportGap, FinanceState } from "../../worker/src/finance-model";
import { isFinanceImportGap } from "../../worker/src/finance-transaction-gaps";

export function validTransactionGaps(value: unknown): value is FinanceImportGap[] | undefined {
    return value === undefined || (Array.isArray(value) && value.every(gap => isFinanceImportGap(gap) && gap.reasons.length > 0));
}

export function gapsInPeriod(gaps: FinanceImportGap[] | undefined, from: string, through: string) {
    return (gaps ?? []).filter(gap => from <= through && gap.from <= through && gap.through >= from);
}

/** A navigable interval includes dated evidence. Its bounds never certify full coverage. */
export function transactionPeriod(state: FinanceState, today: string) {
    const data = state.data;
    if (!data) return undefined;
    let from = data.scope.from;
    let to = data.scope.to < data.collectedOn ? data.scope.to : data.collectedOn;
    for (const row of data.transactions) {
        const fromVerifiedSync = Boolean(state.plaidSyncHead) && /^plaid:[a-f0-9]{64}$/.test(row.id)
            && row.sources.some(source => source.name === "Plaid Transactions");
        if (row.status !== "posted" || row.date > today || (!fromVerifiedSync && row.date > data.collectedOn)) continue;
        if (row.date < from) from = row.date;
        if (row.date > to) to = row.date;
    }
    for (const receipt of state.transactionRefreshes ?? []) {
        if (receipt.run.from < from) from = receipt.run.from;
        if (receipt.run.through > to) to = receipt.run.through;
    }
    return { from, to: to < today ? to : today };
}
