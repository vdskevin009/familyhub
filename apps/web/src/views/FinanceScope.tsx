import { useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react";
import { CompactDialog } from "../ui/InfoPopover";
import { periodMode, rangeLabel, shiftPeriod, type DateRange } from "../finance-periods";
import PeriodNavigator from "./PeriodNavigator";
import FinanceMonthRail from "./FinanceMonthRail";
import type { FinanceState } from "../../../worker/src/finance-model";

export default function FinanceScope({ data, range, onPeriod, account, currency, onAccount, onCurrency, currencies = [], additionalAccounts = [], monthFilter, onImport, onOperations }: {
    data: NonNullable<FinanceState["data"]>; range?: DateRange; onPeriod: (range: DateRange) => void;
    account: string; currency: string; onAccount: (id: string) => void; onCurrency: (currency: string) => void; currencies?: string[]; additionalAccounts?: {id:string;name:string}[];
    monthFilter?: { value: string; onChange: (month: string) => void; min?: string; max?: string }; onImport?: () => void; onOperations?: () => void;
}) {
    const [open, setOpen] = useState(false), trigger = useRef<HTMLButtonElement>(null), id = useId();
    const mode = range ? periodMode(range) : null;
    const previous = range && shiftPeriod(range, -1), next = range && shiftPeriod(range, 1);
    return <div className="finance-scope finance-period-filter-row">
        <div className="finance-scope-copy">
            {monthFilter && <FinanceMonthRail {...monthFilter}/>}
            {range && !monthFilter && <div className="compact-period">
                {mode !== "custom" && <button type="button" className="icon-button" aria-label={mode === "year" ? "Previous year" : "Previous month"} disabled={previous!.to < data.scope.from} onClick={() => onPeriod(previous!)}><ChevronLeft size={18} aria-hidden="true" /></button>}
                <strong aria-live="polite">{rangeLabel(range)}</strong>
                {mode !== "custom" && <button type="button" className="icon-button" aria-label={mode === "year" ? "Next year" : "Next month"} disabled={next!.from > data.scope.to} onClick={() => onPeriod(next!)}><ChevronRight size={18} aria-hidden="true" /></button>}
            </div>}
        </div>
        <button id={onOperations ? "finance-scope-toggle" : undefined} type="button" className="button secondary compact-filter-button" ref={trigger} aria-haspopup="dialog" aria-controls={id} aria-expanded={open} onClick={() => setOpen(true)}><SlidersHorizontal size={17} aria-hidden="true" />Filters{account && <span className="count-badge">1</span>}</button>
        <CompactDialog id={id} title="Finance filters" open={open} onClose={() => setOpen(false)} anchor={trigger}>
            {range && <PeriodNavigator range={range} scope={data.scope} onChange={onPeriod} />}
            {monthFilter && !range && <label>Month<input type="month" aria-label="Month analysed" value={monthFilter.value} onChange={e => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)) monthFilter.onChange(e.target.value); }} /></label>}
            <label>Account<select aria-label="Account" value={account} onChange={e => onAccount(e.target.value)}><option value="">All accounts</option>{[...data.accounts,...additionalAccounts].map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
            <label>Currency<select aria-label="Currency" value={currency} onChange={e => onCurrency(e.target.value)}>{[...new Set(["CAD", ...data.accounts.map(a => a.currency), ...currencies])].map(c => <option key={c}>{c}</option>)}</select></label>
            {onImport && <button className="button secondary" type="button" onClick={() => { setOpen(false); requestAnimationFrame(onImport); }}>Import file</button>}
            {onOperations && <button className="button secondary" type="button" onClick={() => { setOpen(false); requestAnimationFrame(onOperations); }}>Transaction register</button>}
            <button className="button" type="button" onClick={() => setOpen(false)}>View results</button>
        </CompactDialog>
    </div>;
}
