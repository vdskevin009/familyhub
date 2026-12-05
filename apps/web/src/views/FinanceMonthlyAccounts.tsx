import { SkeletonList, Sheet } from "../ui/primitives";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Info, ArrowDownRight, ArrowRight, ArrowUpRight, Building2, ChartNoAxesCombined, ChevronDown, CreditCard, SlidersHorizontal, Wallet } from "lucide-react";
import { shiftMonth } from "../finance-trends";
import { money as compactMoney } from "../ui/format-money";
import { comparableMonthlyBalance, displayMonthlyCapture, historicalAccountVersions, sourceAccountVersions, selectAccountVersion, summarizeMonthlyAccounts, type MonthlyAccountSelection, type MonthlyAccountRow } from "../finance-monthly-accounts";
import type { AccountHistoryRead } from "../use-finance-account-history";
import type { AccountCaptureRead } from "../use-finance-account-captures";
import { CompactDialog } from "../ui/InfoPopover";
import { useAnimatedGoalCents } from "../ui/useAnimatedGoalCents";
import FinanceMonthRail, { financeMonthLabel as monthLabel } from "./FinanceMonthRail";
import "../finance-monthly-accounts.css";
const money = (value: number | null, currency: string) => value === null ? "Not established" : new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(value / 100);
const dateLabel = (date: string) => new Date(date.length === 10 ? date + "T12:00:00Z" : date).toLocaleDateString("en-CA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortReceipt = new Intl.DateTimeFormat("en-CA", {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"});
const accountGroups = [
  { type: "bank", title: "Bank accounts", Icon: Building2, kinds: ["bank", "depository", "checking", "chequing", "savings"] },
  { type: "investment", title: "Investments", Icon: ChartNoAxesCombined, kinds: ["investment", "brokerage", "gic"] },
  { type: "credit", title: "Credit cards", Icon: CreditCard, kinds: ["credit", "credit-card"] },
  { type: "other", title: "Other accounts", Icon: Wallet, kinds: [] },
] as const;
function accountGroup(kind: string) {
  return accountGroups.find(({ kinds }) => (kinds as readonly string[]).includes(kind.toLowerCase()))?.type ?? "other";
}
const kindLabels: Record<string, string> = { depository: "Bank account", bank: "Bank account", credit: "Credit card", "credit-card": "Credit card", investment: "Investment", brokerage: "Investment", loan: "Loan", gic: "GIC", other: "Other account", unknown: "Type not provided" };
const wholeBalance = (cents: number, currency: string) => Math.abs(cents) < 100000 ? new Intl.NumberFormat("en-CA", {style:"currency",currency,maximumFractionDigits:0}).format(Math.abs(cents)<50 ? 0 : cents/100) : compactMoney(cents,currency,true,true);

function AccountAmount({ cents, currency, revision, whole = false }: { cents: number | null; currency: string; revision: string; whole?: boolean }) {
  const scope = useMemo(() => ({}), [currency]);
  const animated = useAnimatedGoalCents(cents ?? 0, scope, revision, cents !== null);
  const format = whole ? wholeBalance : money;
  return cents === null ? money(null, currency) : <>
    <span aria-hidden="true">{format(animated, currency)}</span><span className="sr-only">{format(cents, currency)}</span>
  </>;
}
export default function FinanceMonthlyAccounts({ read, history, selection, onSelection, onOpenHistorical, historicalAccountIds, legacy }: {
  read: AccountCaptureRead; history: AccountHistoryRead; selection: MonthlyAccountSelection;
  onSelection: (value: MonthlyAccountSelection) => void; onOpenHistorical: (id: string) => void; historicalAccountIds: string[]; legacy: ReactNode;
}) {
  const versions = useMemo(() => [...historicalAccountVersions(history.versions), ...sourceAccountVersions(read.captures)], [history.versions, read.captures]);
  const resolved = selectAccountVersion(versions, selection);
  const version = selection.month === null && read.status === "loading" || selection.month === null && read.status === "error" ? undefined : resolved.version;
  const month = selection.month ?? (read.status === "loading" || read.status === "error" ? "" : resolved.month);
  const [balanceInfo,setBalanceInfo] = useState(false);
  const [filters, setFilters] = useState(false), filterAnchor = useRef<HTMLButtonElement>(null), filterId = useId();
  const [detail, setDetail] = useState<MonthlyAccountRow | null>(null), detailAnchor = useRef<HTMLButtonElement>(null), detailId = useId();
  const currencies = [...new Set(version?.rows.map(r => r.currency).filter((c): c is string => c !== null) ?? [])].sort();
  const summary = version ? summarizeMonthlyAccounts(version, selection.accountId, selection.currency) : null;
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const groupId = useId();
  const previousMonth = month ? shiftMonth(month, -1) : "";
  const previous = previousMonth ? selectAccountVersion(versions, { ...selection, month: previousMonth, versionId: null }) : null;
  const difference = version && read.status === "ready" && previous
    ? [...previous.inMonth].reverse().map(item => comparableMonthlyBalance(version, item, selection)).find(value => value !== null) ?? null
    : null;
  const direction = difference === null || Math.abs(difference) < 50 ? 0 : Math.sign(difference);
  const ChangeIcon = direction === 0 ? ArrowRight : direction > 0 ? ArrowUpRight : ArrowDownRight;
  useEffect(() => {
    if (selection.month !== null || !resolved.version || !["ready", "unsupported"].includes(read.status)) return;
    const available = [...new Set(resolved.version.rows.map(r => r.currency).filter((c): c is string => c !== null))].sort();
    onSelection({ ...selection, month: resolved.month, currency: available.includes(selection.currency) ? selection.currency : available[0] ?? "CAD" });
  }, [selection, resolved.month, resolved.version, read.status, onSelection]);
  // A re-read or changed selected version invalidates the currently open account detail.
  useEffect(() => { setDetail(null); }, [read.status, version?.id, selection.currency, selection.accountId]);
  const chooseMonth = (value: string) => onSelection({ ...selection, month: value, versionId: null, accountId: "" });
  const stamp = version ? version.dateKind === "received" ? `${version.snapshot?.source === "plaid" ? "Plaid · Retrieved" : "Received on"} ${displayMonthlyCapture(version.date)}` : `Values from ${dateLabel(version.date)}` : "";
  const openRow = (row: MonthlyAccountRow, button: HTMLButtonElement) => {
    if (row.canonicalAccountId && historicalAccountIds.includes(row.canonicalAccountId)) { onOpenHistorical(row.canonicalAccountId); return; }
    detailAnchor.current = button; setDetail(row);
  };
  return <div className="finance-monthly-accounts view-stack">
    <div className="accounts-period-row finance-period-filter-row">
      <FinanceMonthRail value={month} onChange={chooseMonth} min={resolved.firstMonth} max={resolved.lastMonth} pending={read.status === "loading"} />
      <button type="button" className="button secondary compact-filter-button" ref={filterAnchor} aria-haspopup="dialog" aria-controls={filterId} aria-expanded={filters} onClick={() => setFilters(true)}><SlidersHorizontal size={17} aria-hidden="true" />Filters</button>
    </div>
    {read.status === "loading" && <SkeletonList label="Loading account versions" count={1} />}
    {read.status === "error" && <p className="accounts-status" role="status">Recent versions are unavailable. Refresh to reload from your PC.</p>}
    {read.status === "unsupported" && <p className="accounts-status" role="status">Update the PC to see newer versions. The history is still available.</p>}
    {history.status === "error" && <p className="accounts-status" role="status">Archived history unavailable. Older values are not reconstructed.</p>}
    {version && summary ? <>
      <section className="surface accounts-summary" aria-label={version.dateKind === "source" ? "Total recorded account balance" : "Net account balance"}>
        <div className="accounts-total-heading"><button type="button" className="icon-button" aria-label="Balance details" aria-haspopup="dialog" onClick={()=>setBalanceInfo(true)}><Info size={17} aria-hidden="true"/></button><Sheet open={balanceInfo} onClose={()=>setBalanceInfo(false)} title="Balance details" className="balance-sheet">
          <p>{version.snapshot?.source === "plaid" ? "Received via Plaid · "+shortReceipt.format(new Date(version.date))+" (local time). Each bank has its own update date." : stamp}</p><p>{selection.currency} · {summary.includedCount} included · {version.coverage === "complete" ? "Complete for this collection" : version.coverage === "partial" ? "Partial coverage" : "Coverage unknown"}</p><details><summary>How it’s calculated</summary><p>{version.dateKind === "source" ? "Sum of the recorded signed values, without reversing credits again. The historical sign convention is not verified." : "Assets minus debts, based on verified net balances for this version and currency only."} This total is neither your complete net worth nor your available cash.</p>
          <p>{summary.includedCount} account(s) included, {summary.unknownCount} value(s) or currency amounts not established for this filter. Coverage: {version.coverage === "complete" ? "complete for this collection" : version.coverage === "partial" ? "partial" : "unknown"}.</p>
          <p>Each account retains its own bank date. Receiving data does not prove the bank has updated it. Balances without a verified net amount are not included. Details about debts or investments may be missing even when their balance is known.</p>
          <p>Earlier versions are not added to this one. A change from the previous month compares two complete Plaid captures with the same verified source accounts and currency. The dates are receipt dates, not bank month-end valuations.</p>
          {version.notes.map(note => <p key={note}>{note}</p>)}{history.unavailableArchiveCount > 0 && <p>{history.unavailableArchiveCount} unavailable archive(s) excluded from these versions.</p>}{summary.arithmeticUnavailable && <p>The total cannot be displayed safely.</p>}
          </details>{resolved.inMonth.length > 1 && <label>Version for this month<select aria-label="Version for this month" value={version.id} onChange={e => onSelection({ ...selection, month, versionId: e.target.value, accountId: "" })}>{[...resolved.inMonth].reverse().map(v => <option key={v.id} value={v.id}>{v.dateKind === "received" ? "Received " + displayMonthlyCapture(v.date) : "Values from " + dateLabel(v.date)}{v.snapshot?.source === "plaid" ? " · Plaid / " + (v.snapshot.accounts[0]?.institution ?? "institution") : ""}{v.superseded ? " · superseded" : v.origin === "legacy-inventory" ? " · partial inventory" : ""}</option>)}</select></label>}
        </Sheet></div>
        <p className="accounts-net" data-accounts-net><AccountAmount whole key={month + ":" + selection.accountId + ":" + (version.snapshot?.source ?? version.origin)} cents={summary.netCents} currency={selection.currency} revision={version.date} /></p>
        {difference !== null && <div role="group" className="accounts-month-change" data-change={direction} aria-label={`${wholeBalance(Math.abs(difference), selection.currency)} ${direction > 0 ? "higher" : direction < 0 ? "lower" : "unchanged"} compared with ${monthLabel(previousMonth)}`}>
          <ChangeIcon size={15} aria-hidden="true"/><span aria-hidden="true">{direction > 0 ? "+" : direction < 0 ? "−" : ""}<AccountAmount whole key={month + ":" + selection.accountId} cents={Math.abs(difference)} currency={selection.currency} revision={version.date}/></span>
        </div>}
        {summary.netCents !== null && !summary.complete && !selection.accountId && <p className="accounts-equation">Confirmed subtotal</p>}
        <p className="accounts-received"><time dateTime={version.date}>{version.snapshot?.source === "plaid" ? `Plaid · ${shortReceipt.format(new Date(version.date))}` : stamp}</time></p>
      </section>
      <div className="accounts-type-grid">{accountGroups.map(({type, title, Icon}) => {
        const rows = summary.rows.filter(row => accountGroup(row.kind) === type);
        const group = summarizeMonthlyAccounts({ ...version, snapshot: undefined, rows }, "", selection.currency);
        const subtotal = group.arithmeticUnavailable ? null : group.netCents;
        const exactTotal = subtotal === null ? "Balance not established" : `${group.unknownCount ? "Known account subtotal" : "Group balance"}: ${money(subtotal, selection.currency)} ${selection.currency}`;
        const expanded = openGroups.includes(type);
        const groupPanel = groupId + "-" + type;
        return rows.length > 0 && <section key={type} className="surface accounts-type-card" data-account-group={type} aria-label={title}>
          <h3><button className="accounts-group-toggle" type="button" aria-controls={groupPanel} aria-expanded={expanded}
            onClick={() => setOpenGroups(groups => expanded ? groups.filter(group => group !== type) : [...groups, type])}>
            <Icon size={19} aria-hidden="true" /><span>{title}</span><small className="accounts-group-total"><span aria-hidden="true">{subtotal === null ? "–" : compactMoney(subtotal, selection.currency, true, true)}{subtotal !== null && group.unknownCount > 0 ? " + ?" : ""}</span><span className="sr-only">{exactTotal}</span></small><ChevronDown size={16} aria-hidden="true" className="accounts-group-caret"/>
          </button></h3>
          <div id={groupPanel} className="accounts-group-motion" data-expanded={expanded} inert={!expanded}>
          <div className="accounts-type-rows">{rows.map(row => <button type="button" key={row.id} className="accounts-month-row" data-account-row={row.id} data-investment-account={row.canonicalAccountId} data-liability={version.dateKind !== "source" && row.netCents !== null && row.netCents < 0} onClick={event => openRow(row, event.currentTarget)}>
        <span className="accounts-row-title"><span className="accounts-row-icon">{["credit", "credit-card", "loan"].includes(row.kind) ? <CreditCard size={19} aria-hidden="true" /> : <Building2 size={19} aria-hidden="true" />}</span><span><strong>{row.name}</strong><small>{kindLabels[row.kind] ?? "Type not provided"}{version.dateKind !== "source" && row.netCents !== null && row.netCents < 0 ? " · debt" : ""}</small></span></span>
        <span className="accounts-row-money">{row.currency ? <AccountAmount key={month} cents={row.netCents ?? row.rawCents} currency={row.currency} revision={version.date}/> : "Missing value"}<small>{row.currency ?? "Unknown currency"}{row.netCents === null && row.rawCents !== null ? " · raw, excluded from total" : ""}</small></span>
      </button>)}</div></div>
        </section>;
      })}</div>
      {summary.rows.length === 0 && <p className="accounts-status">There are no accounts in this version that match this filter. No amounts are assumed to be zero.</p>}
    </> : read.status !== "loading" && <p className="accounts-status">{month ? "No version available for this month or selection." : "No recorded account versions."}</p>}
    <CompactDialog id={filterId} title="Account filters" open={filters} onClose={() => setFilters(false)} anchor={filterAnchor}><div className="accounts-filter-content">
      <label>Month<input type="month" aria-label="Account month" value={month} onChange={e => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)) chooseMonth(e.target.value); }} /></label>
      <label>Account<select aria-label="Account for balances" value={selection.accountId} onChange={e => onSelection({ ...selection, accountId: e.target.value })}><option value="">All accounts</option>{version?.rows.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}{selection.accountId && !version?.rows.some(r => r.id === selection.accountId) && <option value={selection.accountId}>Account unavailable</option>}</select></label>
      <label>Currency<select aria-label="Balance currency" value={selection.currency} onChange={e => onSelection({ ...selection, currency: e.target.value })}>{[...new Set([selection.currency, ...currencies])].sort().map(c => <option key={c}>{c}</option>)}</select></label>
      <button type="button" className="button" onClick={() => setFilters(false)}>View results</button>
    </div></CompactDialog>
    <CompactDialog id={detailId} title={detail?.name ?? "Account"} open={detail !== null} onClose={() => setDetail(null)} anchor={detailAnchor}>{detail && <>
      <p>{kindLabels[detail.kind] ?? "Type not provided"} · {detail.currency ?? "Unknown currency"}</p>
      <p>{version?.dateKind === "source" ? "Recorded value" : "Net balance"} : {detail.currency ? money(detail.netCents, detail.currency) : "Not established"}.</p>
      <p>Raw balance received: {detail.currency ? money(detail.rawCents, detail.currency) : "Not established"}.</p>
      <p>{stamp}.</p><p>{detail.sourceAsOf ? "Bank date: " + dateLabel(detail.sourceAsOf) : "Bank date unknown"}.</p>
      {detail.source?.institution && <p>{detail.source.institution}</p>}
      {detail.source?.credit && <><p>Statement balance: {detail.source.credit.statementBalance ? money(detail.source.credit.statementBalance.amountCents, detail.source.credit.statementBalance.currency) : "Not provided"}. {detail.source.credit.statementBalance?.sourceAsOf ? "Bank date: " + dateLabel(detail.source.credit.statementBalance.sourceAsOf) : "Bank date not provided"}.</p><p>Minimum payment: {detail.source.credit.minimumPayment ? money(detail.source.credit.minimumPayment.amountCents, detail.source.credit.minimumPayment.currency) : "Not provided"}. {detail.source.credit.minimumPayment?.sourceAsOf ? "Bank date: " + dateLabel(detail.source.credit.minimumPayment.sourceAsOf) : "Bank date not provided"}. Payment due: {detail.source.credit.paymentDueOn ?? "Not provided"}.</p></>}
      <p>This balance alone does not establish holdings or individual transactions. No match with the historical register is assumed.</p>
    </>}</CompactDialog>
    {read.status === "unsupported" && history.status === "unsupported" && legacy}
  </div>;
}
