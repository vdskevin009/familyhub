import type { RawMail } from "./gmail-client.js";
import type { Mail } from "./invoice-model.js";

type Part = NonNullable<RawMail["payload"]>;
const calendarType = (value: string) => /^(?:application\/ics|text\/calendar)$/i.test(value);

// Only the provider's full MIME leaf can identify a calendar original. A file
// extension, search result, message subject or previous hold cannot identify it.
export function invoiceCalendarLeaf(part: Part): boolean {
  if (!calendarType(part.mimeType ?? "") || !part.body?.attachmentId || !part.body.size ||
      part.parts?.length || (part.filename && !/\.ics$/i.test(part.filename))) return false;
  const types = (part.headers ?? []).filter(h => h.name.toLowerCase() === "content-type");
  return types.length <= 1 && types.every(h => calendarType(h.value.split(";")[0].trim()));
}

export function invoiceCalendarParts(raw: RawMail): Set<string> {
  const ids = new Set<string>();
  function visit(part: Part) {
    if (invoiceCalendarLeaf(part)) ids.add(part.body!.attachmentId!);
    for (const child of part.parts ?? []) visit(child);
  }
  if (raw.payload) visit(raw.payload);
  return ids;
}

/** Calendar leaves never become invoice documents. Preserve body-only financial
 * evidence and other originals for the existing classification pipeline. */
export function invoiceMailWithoutCalendar(raw: RawMail, mail: Mail): Mail | null {
  const calendar = invoiceCalendarParts(raw);
  if (!calendar.size) return mail;
  const attachments = mail.attachments.filter(a => !calendar.has(a.Id));
  const subject = mail.subject.normalize("NFKC");
  const appointment = /\b(?:appointment|booking|rendez[- ]vous|invitation|calendar event|réservation)\b/i.test(subject + "\n" + mail.text);
  const billing = /(?:\b(?:invoice|receipt|paid|payment|charged|balance due|amount due|reimbursement|claim|facture|paiement|remboursement)\b|reçu|payé|[$€£]|\d[.,]\d{2}|\b(?:CAD|USD)\s*\d)/iu;
  function schedulingContentOnly(part: Part): boolean {
    if (part.body?.attachmentId) return calendar.has(part.body.attachmentId);
    if (part.parts?.length) return part.parts.every(schedulingContentOnly);
    if (!part.body?.size) return true;
    if (!part.body.data || !/^text\/(plain|html)$/i.test(part.mimeType ?? "") || part.body.size > 64_000) return false;
    const body = Buffer.from(part.body.data, "base64url").toString(part.body.textEncoding === "latin1" ? "latin1" : "utf8");
    const content = part.mimeType?.toLowerCase() === "text/html" ? body.replace(/<[^>]+>/g," ") : body;
    return !billing.test(content);
  }
  if (!attachments.length && !mail.blueCrossExport && appointment && !billing.test(subject) &&
      raw.payload && schedulingContentOnly(raw.payload)) return null;
  return {...mail, attachments};
}
