import { calendarDate, memberName, receiptProvider, type HealthcareEvidence } from "./healthcare-evidence.js";
import { recordId, toInvoice, type Invoice, type Mail } from "./invoice-model.js";

const normal = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();
const money = (s: string): number | null => {
  const match = /^\$([0-9]{1,7}(?:,[0-9]{3})*\.[0-9]{2})$/.exec(s.trim());
  if (!match) return null;
  const cents = Math.round(Number(match[1].replace(/,/g, "")) * 100);
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
};
const monthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const dateOf = (text: string): string | null => {
  const match = /^([A-Za-z]+) (\d{1,2}), (\d{4}) - \d{1,2}:\d{2}(?:am|pm), /i.exec(text);
  if (!match) return null;
  const month = monthNames.indexOf(match[1].toLowerCase()) + 1;
  return month ? calendarDate(match[3] + "-" + String(month).padStart(2, "0") + "-" + match[2].padStart(2, "0")) : null;
};

type ReceiptRow = { invoice: string; date: string; service: string; practitioner: string; cents: number };
type Inspection = { kind: "not-combined" | "unsupported" } | {
  kind: "split"; member: Exclude<Invoice["Member"], "unknown">; provider: string; rows: ReceiptRow[];
};

/**
 * One narrowly observed Jane patient-share receipt format. Each item has its own
 * invoice number, service date, named processed insurer and explicit amount not
 * covered. The payment is shared: prove its exact total once, never its gross.
 */
export function inspectCombinedPatientReceipt(mail: Mail): Inspection {
  const provider = receiptProvider(mail.subject);
  if (!provider || !/@janeapp\.com(?:>|$)/i.test(mail.sender)) return { kind: "not-combined" };
  const text = mail.attachmentLayoutText || mail.attachmentText || "";
  const distinctInvoices = new Set([...text.matchAll(/\bInvoice\s*#\s*([A-Z0-9][A-Z0-9-]{2,79})\b/gi)]
    .map(match => match[1].toLowerCase()));
  const candidate = distinctInvoices.size > 1
    || /\bItems and Payments\b/i.test(text) && (text.match(/\bInvoice\s*#/gi) || []).length > 1;
  if (!candidate) return { kind: "not-combined" };
  const unsupported = { kind: "unsupported" } as const;
  const pdfs = mail.attachments.filter(a => a.MimeType === "application/pdf");
  if (pdfs.length !== 1 || mail.attachments.length !== 1 || pdfs[0].AnalysisStatus !== "text-extracted" || text.length > 48_000) return unsupported;
  const lines = text.split(/\r?\n/).map(normal).filter(Boolean);
  const heading = lines.indexOf("Items and Payments");
  const payments = lines.indexOf("Payments");
  if (heading < 2 || payments <= heading || lines[heading + 1] !== "Items Details Amount"
    || lines.filter(l => l === "Items and Payments").length !== 1
    || lines.filter(l => l === "Payments").length !== 1
    || /\b(?:refunded|refund|reversed|voided|unpaid|declined|balance due)\b/i.test(text)) return unsupported;
  const header = lines.slice(0, heading);
  const first = header[0].startsWith(pdfs[0].FileName + ":") ? normal(header[0].slice(pdfs[0].FileName.length + 1)) : header[0];
  if (first !== provider) return unsupported;
  const people = header.map(memberName).filter((m): m is Exclude<Invoice["Member"], "unknown"> => m !== "unknown");
  if (people.length !== 1) return unsupported;
  const body = lines.slice(heading + 2, payments);
  const subtotal = body.filter(l => /^Subtotal /.test(l));
  const payer = body.filter(l => /^Payer Total /.test(l));
  if (subtotal.length !== 1 || payer.length !== 1 || body.at(-2) !== subtotal[0] || body.at(-1) !== payer[0]) return unsupported;
  const sub = money(subtotal[0].slice(9)), total = money(payer[0].slice(12));
  if (sub == null || total !== sub) return unsupported;
  const itemLines = body.slice(0, -2);
  const rowStarts = itemLines.flatMap((l, i) => dateOf(l) ? [i] : []);
  if (rowStarts.length < 2 || rowStarts.length > 25 || rowStarts[0] !== 0) return unsupported;

  const rows: ReceiptRow[] = [];
  for (let n = 0; n < rowStarts.length; n++) {
    const row = itemLines.slice(rowStarts[n], rowStarts[n + 1] ?? itemLines.length);
    const date = dateOf(row[0])!;
    const invoices = row.filter(l => /^Invoice #/.test(l));
    const invoice = invoices.length === 1 ? /^Invoice #\s*([A-Z0-9][A-Z0-9-]{2,79})$/i.exec(invoices[0])?.[1] : undefined;
    const shares = row.filter(l => /^Amount not covered:\s*/i.test(l));
    const share = shares.length === 1 ? money(shares[0].replace(/^Amount not covered:\s*/i, "")) : null;
    const rowTotal = money(row.at(-1) || "");
    const issuer = row.some(l => /\bPacific Blue Cross PROVIDERnet\b/i.test(l));
    const licenses = row.flatMap(l => { const m = /^(.+),\s*License #[A-Z0-9-]+(?:,|$)/i.exec(l); return m ? [m[1]] : []; });
    const services = row.flatMap((l, i) => /^1x \d+ - /i.test(l) ? [i] : []);
    const serviceStart = services[0];
    const shareAt = row.findIndex(l => /^Amount not covered:/i.test(l));
    if (!invoice || rows.some(v => v.invoice.toLowerCase() === invoice.toLowerCase()) || share == null || rowTotal !== share
      || !issuer || licenses.length !== 1 || services.length !== 1 || shareAt <= serviceStart
      || row.some(l => /^(?:-\$|(?:Tax|GST|Adjustment|Discount) )/.test(l))
      || row.filter(l => money(l) != null).length !== 1) return unsupported;
    // One explicit physiotherapy treatment, potentially wrapped across lines.
    // A trailing billing code is not part of the actual service label.
    const service = normal(row.slice(serviceStart, shareAt).filter(l => !/^\d+$/.test(l)).join(" ").replace(/^1x \d+ - /i, ""));
    if (!/^Physiotherapy Treatment(?: - \d+ Minutes)?$/i.test(service)) return unsupported;
    rows.push({ date, invoice, service, practitioner: licenses[0], cents: share });
  }
  if (itemLines.filter(l => /^Invoice #/.test(l)).length !== rows.length
    || rows.reduce((acc,row) => acc + row.cents, 0) !== total) return unsupported;

  // The original contains one successful card payment, not two transactions.
  const paymentLines = lines.slice(payments + 1);
  const success = paymentLines.filter(l => /^Status:\s*authorized succeeded$/i.test(l));
  const card = paymentLines.filter(l => /\bCredit Card\b/i.test(l));
  const amountLines = paymentLines.filter(l => /^Amount:\s*\$/.test(l));
  const paymentAmount = amountLines.length === 1 ? money(amountLines[0].replace(/^Amount:\s*/, "")) : null;
  const standaloneAmounts = paymentLines.map(money).filter(v => v != null);
  if (success.length !== 1 || card.length !== 1 || paymentAmount !== total
    || standaloneAmounts.length !== 1 || standaloneAmounts[0] !== total) return unsupported;
  return { kind: "split", member: people[0], provider, rows };
}

export function combinedReceiptExpenses(mail: Mail, account: string, label: string, inspection: Extract<Inspection, {kind:"split"}>): Invoice[] {
  const group = recordId(account, mail.id);
  const originalSha256 = mail.attachments[0]?.LocalSha256 || mail.attachmentLayoutSha256;
  return inspection.rows.map(row => {
    // Deliberately don't feed the aggregate receipt totals into toInvoice's financial extraction.
    const item = toInvoice({ ...mail, text: "", attachmentText: "", attachmentLayoutText: undefined }, account, label, {
      kind: "receipt", confidence: .99, transaction: true, reimbursement: "possible",
      reason: "Exact service line and patient share on a reconciled multi-invoice receipt.",
      amount: null, currency: "", category: "health", member: inspection.member, documentRole: "expense",
      insurer: null, serviceDate: row.date, billedAmount: null, reimbursedAmount: null,
      attention: "none", attentionReason: ""
    }, "rules");
    const confirmed = ["PatientPaid", "AmountNotCovered", "PatientBalance", "ServiceDate", "InvoiceNumber", "ServiceType", "Provider", "Practitioner"];
    const healthcare: HealthcareEvidence = {
      OriginalBilledAmount: null, PatientPaid: row.cents / 100, PatientBalance: row.cents / 100, AmountNotCovered: row.cents / 100,
      ServiceDate: row.date, InvoiceNumber: row.invoice, ServiceType: row.service, Provider: inspection.provider, Practitioner: row.practitioner,
      ProcessedInsurers: ["blue-cross"], InsurerPayments: {},
      FieldSources: Object.fromEntries(confirmed.map(k => [k,"attachment"])),
      FieldStates: Object.fromEntries([...confirmed.map(k => [k,"confirmed"]), ["OriginalBilledAmount","unknown"]])
    } as HealthcareEvidence;
    return { ...item, Id: recordId(account, mail.id + ":service:" + row.invoice.toLowerCase()),
      ReceiptServiceLine: { GroupId: group, InvoiceNumber: row.invoice,
        ...(originalSha256 ? { OriginalSha256: originalSha256 } : {}) },
      Provider: inspection.provider, ClaimedService: row.service, Healthcare: healthcare,
      ServiceDate: row.date, BilledAmount: null, DetectedAmount: null, ReimbursedAmount: null,
      AmountSource: "email-text", NeedsReview: false, Confidence: 99 };
  });
}
