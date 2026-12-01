import { ChevronLeft, ChevronRight } from "lucide-react";
import { shiftMonth } from "../finance-trends";
import "../finance-month-rail.css";

export function financeMonthLabel(month: string, short = false) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: short ? "short" : "long", ...(short ? {} : { year: "numeric" }) })
        .format(new Date(month + "-15T12:00:00Z"));
}
export default function FinanceMonthRail({value, onChange, min, max, pending = false}: {
    value: string; onChange: (month: string) => void; min?: string; max?: string; pending?: boolean;
}) {
    const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
    const allowed = (month: string) => !pending && (!min || month >= min) && (!max || month <= max);
    return <nav className="finance-month-rail" aria-label="Choose finance month">
      {valid ? <>
        <button type="button" className="icon-button" aria-label="Previous month" disabled={!allowed(shiftMonth(value,-1))} onClick={()=>onChange(shiftMonth(value,-1))}><ChevronLeft size={16} aria-hidden="true"/></button>
        {[-2,-1,0,1].map(offset => {const month = shiftMonth(value, offset); return <button key={month} type="button" data-trend-month={month} aria-current={month === value ? "date" : undefined} aria-label={financeMonthLabel(month)} disabled={!allowed(month)} onClick={()=>onChange(month)}>{financeMonthLabel(month,true)}</button>;})}
        <button type="button" className="icon-button" aria-label="Next month" disabled={!allowed(shiftMonth(value,1))} onClick={()=>onChange(shiftMonth(value,1))}><ChevronRight size={16} aria-hidden="true"/></button>
      </> : <span className="finance-month-rail-empty">Month unavailable</span>}
    </nav>;
}
