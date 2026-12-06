import { categoryDetailLabel, expenseGroup, type FinanceRow, type savingsComposition } from "../finance-review";
import type { ExpenseCategory } from "../../../worker/src/finance-model";
import type { reconcileFinanceRegister } from "../finance-register";
import { money } from "../ui/format-money";

type Register = ReturnType<typeof reconcileFinanceRegister>;
export function ExpenseGroups({rows,register,currency,onCategory}: {rows: FinanceRow[]; register: Register; currency:string; onCategory?:(category:ExpenseCategory,group:string)=>void}) {
  const groups = new Map<string,{cents:number;categories:Map<ExpenseCategory,number>}>();
  for (const row of rows) {
    const source = register.provenance.get(row.id)?.filter(entry=>!entry.row.pending).at(-1)?.row.category;
    const label = expenseGroup(row,source);
    const group = groups.get(label) ?? {cents:0,categories:new Map<ExpenseCategory,number>()};
    group.cents += row.outflowCents;
    group.categories.set(row.category,(group.categories.get(row.category) ?? 0)+row.outflowCents);
    groups.set(label,group);
  }
  const ordered = [...groups].sort((a,b)=>b[1].cents-a[1].cents);
  const max = Math.max(1,...ordered.map(([,g])=>Math.abs(g.cents)));
  return <div className="expense-group-list">{ordered.map(([label,g])=><details key={label} className="finance-more-categories" data-expense-group={label}>
    <summary><span>{label}</span><strong>{money(g.cents,currency)}</strong><i aria-hidden="true" style={{width:Math.abs(g.cents)/max*100+"%"}}/></summary>
    <ul>{[...g.categories].sort((a,b)=>b[1]-a[1]).map(([key,cents])=><li key={key}>{onCategory ? <button type="button" data-finance-bar={key} onClick={()=>onCategory(key,label)}>{categoryDetailLabel(key)} <strong>{new Intl.NumberFormat("en-CA",{style:"currency",currency}).format(cents/100)}</strong></button> : <span>{categoryDetailLabel(key)} <strong>{money(cents,currency)}</strong></span>}</li>)}</ul>
  </details>)}</div>;
}

export function SavingsCard({composition,currency,label,period}: {composition:ReturnType<typeof savingsComposition>;currency:string;label:string;period:string}) {
  const {total,parts}=composition;
  const kinds = (["tfsa","rrsp","resp","other"] as const).filter(k=>k!=="other"||parts.other>0);
  return <section className="surface view-stack savings-composition" aria-label={label}><h3>Savings</h3>
    <strong>{total===null ? "Not established" : money(total,currency)}</strong><small>Identified outgoing transfers · {period}</small>
    {total!==null && <><div className="savings-strip" aria-hidden="true">{kinds.map(k=><i key={k} data-kind={k} style={{width:(total > 0 ? parts[k]/total*100 : 0)+"%"}}/>)}</div>
    <dl>{kinds.map(k=><div key={k}><dt><i data-kind={k} aria-hidden="true"/>{k==="other"?"Other savings":k.toUpperCase()}</dt><dd>{money(parts[k],currency)}</dd></div>)}</dl></>}
  </section>;
}
