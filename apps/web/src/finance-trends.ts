import { reviewRows, savingsForPeriod, type ReviewRow } from "./finance-review";
import { classifiedRows, expenseCategories, summarizeSpending, type FinanceState } from "../../worker/src/finance-model";
import { gapsInPeriod, transactionPeriod } from "./finance-import-coverage";

export const baselineWindowMonths = 3;
export const minimumBaselineMonths = 1;
const pad = (n: number) => String(n).padStart(2, "0");
export function localToday() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function shiftMonth(month: string, offset: number) {
    const [year, index] = month.split("-").map(Number), d = new Date(Date.UTC(year, index - 1 + offset, 1));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}
export function monthEnd(month: string) {
    const [year, index] = month.split("-").map(Number);
    return `${month}-${pad(new Date(Date.UTC(year, index, 0)).getUTCDate())}`;
}
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** Observed personal history only. Coverage bounds are a gate, never a completeness certificate. */
export function spendingTrend(state: FinanceState, month: string, accountId = "", currency = "CAD", today = localToday(), prepared?: ReviewRow[]) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Mois invalide");
    const data = state.data, from = month + "-01", end = monthEnd(month);
    const observedPeriod = transactionPeriod(state, today);
    const asOf = observedPeriod?.to ?? "";
    const to = end < asOf ? end : asOf;
    const future = from > today, available = Boolean(observedPeriod && to >= from && observedPeriod.from <= end);
    const partial = available && to < end;
    const elapsedDays = available ? Number(to.slice(8, 10)) : 0;
    const allRows = prepared ?? reviewRows(state, null);
    const accounts = (data?.accounts ?? []).filter(a => a.currency === currency && (accountId ? a.id === accountId :
        ["bank", "credit-card"].includes(a.type) || allRows.some(r => r.accountId === a.id && r.status === "posted" && r.currency === currency && r.category !== "savings-investments" && ["expense", "refund"].includes(r.nature))));
    function coverage(start: string, finish: string): string[] {
        const reasons: string[] = [];
        if (gapsInPeriod(state.transactionGaps, start, finish).length) reasons.push("Transaction import is partial for this period.");
        if (!data || data.scope.from > start || data.scope.to < finish || data.collectedOn < finish) reasons.push("Period outside the import range");
        if (!accounts.length) reasons.push("No documented spending account matches this filter");
        for (const account of accounts) {
            const bounds = data?.coverage.filter(c => c.accountId === account.id) ?? [];
            // Do not join disconnected source intervals and accidentally fill a gap.
            if (!bounds.some(c => c.earliest && c.latest && c.earliest <= start && c.latest >= finish)) {
                const first = bounds.map(c => c.earliest).filter((d): d is string => Boolean(d)).sort()[0];
                const last = bounds.map(c => c.latest).filter((d): d is string => Boolean(d)).sort().at(-1);
                if (last && last < finish) {
                    const next = new Date(last + "T12:00:00Z"); next.setUTCDate(next.getUTCDate() + 1);
                    const uncertainFrom = next.toISOString().slice(0, 10) > start ? next.toISOString().slice(0, 10) : start;
                    reasons.push(`${account.name}: last imported transaction ${last}; coverage from ${uncertainFrom} to ${finish} is not established`);
                } else if (first && first > start) reasons.push(`${account.name}: first imported transaction ${first}; coverage from the start of the period (${start}) is not established`);
                else reasons.push(`${account.name}: no range of imported transactions covers ${start} to ${finish}`);
            }
        }
        return reasons;
    }
    const reasons = available ? coverage(from, to) : [future ? "Future month" : "No imported period is available"];
    const summary = summarizeSpending(state, from, available ? to : from, accountId, currency, allRows);
    const comparable = available && reasons.length === 0;
    // Missing coverage with no actual expense rows is unknown, not an invented zero.
    const targetPosted = allRows.filter(r => r.status === "posted" && r.currency === currency && (!accountId || r.accountId === accountId) && r.date >= from && r.date <= to);
    const actualCents = available && (summary.included.length > 0 || (comparable && targetPosted.length > 0 && summary.reviewCount === 0)) ? summary.totalCents : null;
    const candidates = Array.from({ length: baselineWindowMonths }, (_, index) => {
        const previous = shiftMonth(month, -baselineWindowMonths + index), last = monthEnd(previous);
        const problems = coverage(previous + "-01", last);
        if (last >= from || last > today) problems.push("Le mois cible et les mois futurs sont exclus");
        if (partial && Number(last.slice(8)) < elapsedDays) problems.push("Month too short to compare the same number of days");
        const comparisonTo = partial ? `${previous}-${pad(Math.min(elapsedDays, Number(last.slice(8))))}` : last;
        const observation = summarizeSpending(state, previous + "-01", comparisonTo, accountId, currency, allRows);
        const posted = allRows.filter(r => r.status === "posted" && r.currency === currency && (!accountId || r.accountId === accountId) && r.date >= previous + "-01" && r.date <= comparisonTo);
        // Absence of source rows is unknown, not a zero month. Bounds are not a completeness certificate.
        const observed = !gapsInPeriod(state.transactionGaps, previous + "-01", comparisonTo).length &&
            last <= asOf && (!partial || Number(last.slice(8)) >= elapsedDays) &&
            (observation.included.length > 0 || (problems.length === 0 && posted.length > 0 && observation.reviewCount === 0));
        return { month: previous, from: previous + "-01", to: last, comparisonTo, reasons: problems, observed, summary: observation };
    });
    const qualified = candidates.filter(c => !c.reasons.length);
    const reference = candidates.filter(c => c.observed);
    // A historical reference exists independently of whether the target is comparable.
    const baselineReady = available && reference.length >= minimumBaselineMonths;
    const comparisonReady = comparable && baselineReady && summary.reviewCount === 0 && summary.unreviewedCount === 0 && reference.length === baselineWindowMonths && reference.every(c => !c.reasons.length && c.summary.reviewCount === 0 && c.summary.unreviewedCount === 0);
    const referenceIndicative = baselineReady && !comparisonReady;
    const baselineCents = baselineReady ? mean(reference.map(c => c.summary.totalCents)) : null;
    const categories = Object.keys(expenseCategories).filter(key => key !== "savings-investments").map(key => {
        const current = summary.categories.find(c => c.key === key)!;
        const typical = baselineReady ? mean(reference.map(c => c.summary.categories.find(row => row.key === key)!.cents)) : null;
        return { key: current.key, label: expenseCategories[current.key], actualCents: actualCents === null ? null : current.cents,
            count: available ? current.count : 0, baselineCents: typical,
            baselineCount: reference.reduce((sum, c) => sum + c.summary.categories.find(row => row.key === key)!.count, 0) };
    }).filter(c => c.count || (baselineReady && c.baselineCount));
    const chartDays = partial || !baselineReady ? elapsedDays : Math.max(elapsedDays, ...reference.map(c => Number(c.to.slice(8))));
    const targetGaps = gapsInPeriod(state.transactionGaps, from, to);
    const daily = Array.from({ length: chartDays }, (_, index) => {
        const day = index + 1;
        const sumTo = (rows: typeof summary.included) => rows.filter(r => Number(r.date.slice(8)) <= day).reduce((sum, r) => sum + r.outflowCents, 0);
        const unobserved = targetGaps.length > 0 && !summary.included.some(row => Number(row.date.slice(8)) <= day);
        const savingsCents = available && day <= elapsedDays ? savingsForPeriod(allRows, from, month + "-" + pad(day), accountId, currency) : null;
        return { day, savingsCents, actualCents: actualCents === null || day > elapsedDays || unobserved ? null : sumTo(summary.included), baselineCents: baselineReady ? mean(reference.map(c => sumTo(c.summary.included))) : null };
    });
    return { today, month, from, to: available ? to : end, end, elapsedDays, partial, future, available, comparable, reasons, actualCents,
        baselineCents, baselineReady, comparisonReady, referenceIndicative, referenceMonths: reference.map(c => c.month), candidates, qualifiedMonths: qualified.map(c => c.month), categories, daily, summary, accounts,
        coverage: accounts.map(a => ({ account: a.name, rows: data?.coverage.filter(c => c.accountId === a.id) ?? [] })),
        warnings: [...new Set(accounts.flatMap(a => (data?.coverage.filter(c => c.accountId === a.id) ?? []).map(c => c.warning).filter((s): s is string => Boolean(s))))],
        pendingCount: data?.pendingCount ?? 0,
        pendingRows: (data?.transactions ?? []).filter(r => r.status === "pending" && (!accountId || r.accountId === accountId) && r.currency === currency && r.date >= from && r.date <= end),
    };
}
export type SpendingTrend = ReturnType<typeof spendingTrend>;
