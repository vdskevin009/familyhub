import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { categoryDisplayGroup } from "../finance-review";
import { sortedExpenseCategories } from "../finance-order";
import { transactionLabel } from "../finance-register";
import { SearchField } from "../ui/primitives";
import type { categoryScope } from "../../../worker/src/finance-category-match";
import { expenseCategories, type ExpenseCategory } from "../../../worker/src/finance-model";

type Scope = ReturnType<typeof categoryScope>;
type Row = Scope["affected"][number];
export const pickerLabel = (category: ExpenseCategory) => category === "restaurants" ? "Dining Out" : expenseCategories[category];
const groupFor = (category: ExpenseCategory) => category === "other" ? "Needs review" : categoryDisplayGroup(category);
const groups = [...new Set(["Food", ...sortedExpenseCategories.map(([key]) => groupFor(key))])];
const amount = (row: Row) => new Intl.NumberFormat("en-CA", {style:"currency",currency:row.currency}).format(row.outflowCents/100);

type Props = {
  row: Row; category: ExpenseCategory; scope: Scope | null; review: boolean; disabled: boolean;
  excluded: string[]; onToggle: (id: string, checked: boolean) => void;
  onChoose: (category: ExpenseCategory) => void; onReview: (review: boolean) => void;
};
export default function PaymentCategorySteps({row,category,scope,review,disabled,excluded,onToggle,onChoose,onReview}: Props) {
  const [query,setQuery] = useState("");
  const [expanded,setExpanded] = useState(() => new Set(["Food",groupFor(row.category)]));
  const back = useRef<HTMLButtonElement>(null), reviewButton = useRef<HTMLButtonElement>(null);
  const priorStep = useRef(review);
  useEffect(() => {
    if (priorStep.current === review) return;
    priorStep.current = review;
    (review ? back.current : reviewButton.current)?.focus();
  }, [review]);
  const others = scope?.affected.filter(candidate => candidate.id !== row.id) ?? [];
  const search = query.trim().toLocaleLowerCase("en-CA");
  const choices = sortedExpenseCategories.filter(([key,source]) => [pickerLabel(key), source, groupFor(key)]
    .some(label => label.toLocaleLowerCase("en-CA").includes(search)));
  const original = <div className="payment-original">
    <div><strong>{transactionLabel(row)}</strong><strong>{amount(row)}</strong></div>
    <small>{row.date} · {row.currency} · Current: {pickerLabel(row.category)}</small>
  </div>;
  if (review) return <section key="similar" className="payment-step">
    <button type="button" ref={back} disabled={disabled} className="payment-text-action" onClick={()=>onReview(false)}><ChevronLeft size={16}/>Change selection</button>
    <p className="payment-target">New category <strong>{pickerLabel(category)}</strong></p>
    <h3>Original transaction</h3>{original}
    <fieldset className="payment-candidates" disabled={disabled}>
      <legend>Similar transactions</legend>
      {others.map(candidate=><label key={candidate.id}>
        <input type="checkbox" checked={!excluded.includes(candidate.id)} onChange={event=>onToggle(candidate.id,event.target.checked)}/>
        <span><strong>{transactionLabel(candidate)}</strong><small>{candidate.date} · {candidate.currency}</small></span>
        <b>{amount(candidate)}</b>
      </label>)}
    </fieldset>
    <details><summary>Scope and safeguards</summary><p>Matches use the original name across all available history, accounts and currencies. Other transactions keep their types and notes. Incompatible transactions and decisions already confirmed in this category are skipped. Future payments are unaffected.</p>
      {!!scope?.incompatible && <p>Incompatible transactions excluded: {scope.incompatible}.</p>}
    </details>
  </section>;
  return <section key="choose" className="payment-step">
    {original}
    <SearchField label="Search categories" placeholder="Search categories" value={query} onChange={setQuery}/>
    <div className="payment-groups">{groups.map(group=>{
      const options = choices.filter(([key])=>groupFor(key)===group);
      if (!options.length) return null;
      const open = Boolean(search) || expanded.has(group);
      return <div key={group} className="payment-group">
        <button type="button" aria-label={`${group} categories`} aria-expanded={open} disabled={!!search} onClick={()=>setExpanded(previous=>{
          const next=new Set(previous); if (next.has(group)) next.delete(group); else next.add(group); return next;
        })}>{group}<ChevronDown size={16} aria-hidden="true"/></button>
        {open && options.map(([key])=><button key={key} type="button" className="payment-choice" aria-pressed={category===key} disabled={disabled}
          onClick={()=>onChoose(key)}><span>{pickerLabel(key)}</span>{key===row.category && <small>Current</small>}{category===key && <Check size={18} aria-hidden="true"/>}</button>)}
      </div>;
    })}</div>
    {choices.length === 0 && <p role="status">No categories found.</p>}
    {others.length>0 && <button type="button" ref={reviewButton} disabled={disabled} className="payment-review-link" onClick={()=>onReview(true)}>Review similar transactions<ChevronRight size={17} aria-hidden="true"/></button>}
  </section>;
}
