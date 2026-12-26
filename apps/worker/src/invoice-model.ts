import { createHash } from "node:crypto";
import { calendarDate, extractHealthcareEvidence, healthcareSchema, memberName, receiptProvider, validateHealthcare, type HealthcareEvidence } from "./healthcare-evidence.js";

export const kinds = ["receipt", "invoice", "claim", "bill", "administrative", "marketing", "ignore", "other"] as const;
export type Kind = typeof kinds[number];
export type Classification = {
  healthcare?: HealthcareEvidence;
  kind: Kind; confidence: number; transaction: boolean;
  reimbursement: "possible" | "unknown" | "no"; reason: string;
  amount: number | null; currency: string; category: "health" | "travel" | "other";
  member: "Kevin" | "Jasmine" | "Nathan" | "unknown";
  documentRole: "expense" | "insurer-statement" | "other";
  insurer: "desjardins" | "blue-cross" | null;
  serviceDate: string | null;
  billedAmount: number | null;
  reimbursedAmount: number | null;
  attention?: "critical" | "action" | "important" | "none";
  attentionReason?: string;
};
export type Attachment = {
  Id: string; FileName: string; MimeType: string; Size: number;
  LocalSha256?: string;
  AnalysisStatus?: "text-extracted" | "unsupported" | "too-large" | "failed";
  ExtractedCharacters?: number;
};
export type Mail = {
  id: string; threadId: string; internetMessageId: string; subject: string; sender: string;
  receivedAt: string; text: string; labels: string[]; unsubscribe: boolean; bulk: boolean;
  attachments: Attachment[]; attachmentText?: string;
  /** Transient original PDF line layout for strict multi-service receipt parsing. */
  attachmentLayoutText?: string;
  /** Digest of the verified original single PDF; never a local-cache reference. */
  attachmentLayoutSha256?: string;
  blueCrossExport?: import("./bluecross.js").BlueCrossExport;
};
export type Invoice = {
  ReceiptServiceLine?: { GroupId: string; InvoiceNumber: string; OriginalSha256?: string };
  EvidenceRepairs?: Array<{ rule: "patient-share-before-gross-v1"; at: string; field: "OriginalBilledAmount";
    previous: number; corrected: number; clearedConflict: string; sourceMessageId: string;
    attachmentIds: string[]; proof: { invoiceTotal: number; patientShare: number; insurerPaid: number } }>;
  ManualOverride?: import("./ingestion-policy.js").ManualOverride;
  SourceIdentity?: { Source: string; ExternalId: string; RecordId: string; Account: string; OriginalReference: string; Strength: "external-id" | "source-facts" | "message-id" };
  IngestedAt?: string;
  Healthcare?: HealthcareEvidence;
  AnalysisVersion: number;
  Id: string; AccountLabel: string; AccountEmail: string; SourceMessageId: string;
  ThreadId: string; InternetMessageId: string; Subject: string; Sender: string; Provider: string;
  ReceivedAt: string; Category: number; Status: number; DetectedAmount: number | null;
  Currency: string; Confidence: number; Notes: string; Attachments: Attachment[];
  DocumentType: Kind; Reasons: string[]; WorkerManaged: true; NeedsReview: boolean;
  ReimbursementEligibility: Classification["reimbursement"]; ClassificationSource: "rules" | "codex" | "manual" | "unavailable";
  Member: Classification["member"]; DocumentRole: Classification["documentRole"]; Insurer: Classification["insurer"];
  ServiceDate: string | null; BilledAmount: number | null; ReimbursedAmount: number | null;
  AmountSource: "ai" | "email-text" | "missing"; HasUnsubscribe: boolean;
  AttentionLevel: "critical" | "action" | "important" | "none"; AttentionReason: string;
  CorrectedAt?: string; UpdatedAt: string; Fingerprint: string; LastDecisionId?: string;
  IgnoredAt?: string;
  HistoricalCandidate?: boolean;
  ImportWarning?: string; ClaimedService?: string; StatementDate?: string; StructuredSource?: "blue-cross-portal" | "desjardins-portal"; PortalClaimId?: string;
  PortalClaimStatus?: "pended";
  PortalEvidenceId?: string;
};
export type Correction = { account: string; fingerprint: string; kind: Kind; at: string; confirmations?: number; sender?: string; subject?: string };

export function recordId(email: string, messageId: string): string {
  return createHash("sha256").update(`${email.toLowerCase()}:${messageId}`).digest("hex");
}
// Exact sender AND subject template: a promotional correction must never blacklist a merchant's receipts.
export function fingerprint(mail: Pick<Mail, "sender" | "subject">): string {
  const sender = (mail.sender.match(/<([^>]+)>/)?.[1] || mail.sender).trim().toLowerCase();
  const subject = mail.subject.toLowerCase().replace(/\b\d{4,}\b/g, "#").replace(/\s+/g, " ").trim();
  return createHash("sha256").update(sender + "\n" + subject).digest("hex");
}

export function evidence(mail: Mail): { marketing: boolean; transaction: boolean } {
  const text = `${mail.subject}\n${mail.text}`;
  const transaction = /(?:invoice|receipt|facture|reçu|recu|order|booking|reservation)\s*(?:number|no\.?|#|n[°º])\s*[:#-]?\s*[a-z0-9-]{3,}/i.test(text)
    || /payment (?:received|successful|confirmation)|thank you for your (?:payment|purchase)|paiement (?:reçu|effectué)|total paid|amount paid|montant payé|balance due|amount due/i.test(text)
    || mail.attachments.some(a => /(?:invoice|receipt|facture|reçu|recu|eob)[-_ .0-9]/i.test(a.FileName));
  const hits = (text.match(/shop now|book now|save up to|limited time|promo code|special offer|newsletter|% off|réservez|offre spéciale|promotion|soldes|se désabonner/gi) || []).length;
  return { transaction, marketing: !transaction && (mail.labels.includes("CATEGORY_PROMOTIONS") || hits >= 2 || (hits >= 1 && (mail.unsubscribe || mail.bulk))) };
}

export const classificationSchema = {
  type: "object", additionalProperties: false,
  required: ["kind", "confidence", "transaction", "reimbursement", "reason", "amount", "currency", "category", "member", "documentRole", "insurer", "serviceDate", "billedAmount", "reimbursedAmount", "attention", "attentionReason", "healthcare"],
  properties: {
    healthcare: healthcareSchema,
    kind: { type: "string", enum: kinds }, confidence: { type: "number", minimum: 0, maximum: 1 },
    transaction: { type: "boolean" }, reimbursement: { type: "string", enum: ["possible", "unknown", "no"] },
    reason: { type: "string" }, amount: { type: ["number", "null"], exclusiveMinimum: 0, exclusiveMaximum: 1e9 }, currency: { type: "string", pattern: "^(?:[A-Z]{3})?$" },
    category: { type: "string", enum: ["health", "travel", "other"] },
    member: { type: "string", enum: ["Kevin", "Jasmine", "Nathan", "unknown"] },
    documentRole: { type: "string", enum: ["expense", "insurer-statement", "other"] },
    insurer: { type: ["string", "null"], enum: ["desjardins", "blue-cross", null] },
    serviceDate: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
    billedAmount: { type: ["number", "null"], exclusiveMinimum: 0, exclusiveMaximum: 1e9 },
    reimbursedAmount: { type: ["number", "null"], minimum: 0, exclusiveMaximum: 1e9 },
    attention: { type: "string", enum: ["critical", "action", "important", "none"] },
    attentionReason: { type: "string" }
  }
};

export function validateClassification(input: unknown): Classification {
  const x = input as Classification;
  if (x?.healthcare) validateHealthcare(x.healthcare);
  if (!x || !kinds.includes(x.kind) || !Number.isFinite(x.confidence) || x.confidence < 0 || x.confidence > 1
    || typeof x.transaction !== "boolean" || !["possible", "unknown", "no"].includes(x.reimbursement)
    || typeof x.reason !== "string" || !["health", "travel", "other"].includes(x.category)
    || !["Kevin", "Jasmine", "Nathan", "unknown"].includes(x.member)
    || !["expense", "insurer-statement", "other"].includes(x.documentRole)
    || !(x.insurer === null || x.insurer === "desjardins" || x.insurer === "blue-cross")
    || !(x.serviceDate === null || calendarDate(x.serviceDate))
    || !(x.amount === null || (Number.isFinite(x.amount) && x.amount > 0 && x.amount < 1e9))
    || !(x.billedAmount === null || (Number.isFinite(x.billedAmount) && x.billedAmount > 0 && x.billedAmount < 1e9))
    || !(x.reimbursedAmount === null || (Number.isFinite(x.reimbursedAmount) && x.reimbursedAmount >= 0 && x.reimbursedAmount < 1e9))
    || !["critical", "action", "important", "none"].includes(x.attention || "none")
    || typeof (x.attentionReason ?? "") !== "string"
    || typeof x.currency !== "string" || !/^(?:[A-Z]{3})?$/.test(x.currency)) throw new Error("Invalid classification output.");
  return { ...x, attention: x.attention || "none", attentionReason: (x.attentionReason || "").slice(0, 600), reason: x.reason.slice(0, 600) };
}

function textAmount(mail: Mail): { amount: number; currency: string } | null {
  const value = `${mail.subject}\n${mail.text}\n${mail.attachmentText || ""}`;
  const match = value.match(/(?:total(?: paid)?|amount paid|montant(?: pay[eé])?|balance due|amount due)\s*[:\-]?\s*(?:(CAD|USD)\s*)?\$?\s*([0-9]{1,7}(?:[ ,.][0-9]{3})*(?:[.,][0-9]{2}))/i);
  if (!match) return null;
  const amount = Number(match[2].replace(/\s/g, "").replace(/,(?=\d{2}$)/, ".").replace(/,/g, ""));
  return Number.isFinite(amount) && amount > 0 ? { amount, currency: (match[1] || "CAD").toUpperCase() } : null;
}

export function toInvoice(mail: Mail, email: string, label: string, result: Classification, source: Invoice["ClassificationSource"]): Invoice {
  const healthcare = extractHealthcareEvidence(mail, result);
  const excluded = (result.kind === "marketing" || result.kind === "ignore") && result.confidence >= .9;
  const acceptedAdministrative = result.kind === "administrative" && result.confidence >= .9 && source !== "unavailable";
  // A score is not coverage verification. Nothing is marked ready to claim by the classifier.
  // High-confidence administrative notices are useful documents even when they are not transactions.
  const needsReview = !excluded && !acceptedAdministrative && (result.confidence < .9 || source === "unavailable" || !result.transaction || !evidence(mail).transaction);
  const fallback = result.amount == null ? textAmount(mail) : null;
  const amount = result.amount ?? fallback?.amount ?? null;
  const residualOnlyHealthcareExpense = result.category === "health" && result.documentRole === "expense"
    && healthcare.OriginalBilledAmount == null && (healthcare.PatientBalance != null || healthcare.AmountNotCovered != null);
  const detectedAmount = result.category === "health" && result.documentRole === "expense"
    ? healthcare.OriginalBilledAmount ?? (residualOnlyHealthcareExpense ? null : amount)
    : amount;
  const member = result.member === "unknown" && /jasmine/i.test(label) ? "Jasmine" : result.member === "unknown" && /kevin/i.test(label) ? "Kevin" : result.member;
  const senderName = mail.sender.split("<")[0].replace(/"/g, "").trim();
  const provider = healthcare.Provider || (result.category !== "health" || memberName(senderName) === "unknown" && !/^(?:fw|fwd):/i.test(mail.subject) ? senderName : "");
  return {
    AnalysisVersion: 4,
    Healthcare: healthcare,
    Id: recordId(email, mail.id), AccountLabel: label, AccountEmail: email,
    SourceMessageId: mail.id, ThreadId: mail.threadId, InternetMessageId: mail.internetMessageId,
    Subject: mail.subject, Sender: mail.sender, Provider: provider,
    ReceivedAt: mail.receivedAt, Category: result.category === "health" ? 0 : result.category === "travel" ? 1 : 2,
    Status: excluded ? 4 : 0, DetectedAmount: detectedAmount, Currency: result.currency || fallback?.currency || "",
    Confidence: Math.round(result.confidence * 100), Notes: "", Attachments: mail.attachments,
    DocumentType: result.kind, Reasons: [result.reason], WorkerManaged: true, NeedsReview: needsReview,
    ReimbursementEligibility: result.transaction ? result.reimbursement : "unknown", ClassificationSource: source,
    Member: member, DocumentRole: result.documentRole, Insurer: result.insurer, ServiceDate: healthcare.ServiceDate || result.serviceDate,
    ClaimedService: healthcare.ServiceType || undefined,
    BilledAmount: healthcare.OriginalBilledAmount ?? (healthcare.AmountNotCovered != null ? null : result.billedAmount ?? (result.documentRole === "expense" ? amount : null)),
    ReimbursedAmount: result.reimbursedAmount ?? (result.documentRole === "insurer-statement" ? amount : null),
    AmountSource: result.amount != null || result.billedAmount != null || result.reimbursedAmount != null ? "ai" : fallback ? "email-text" : "missing",
    HasUnsubscribe: mail.unsubscribe,
    AttentionLevel: result.attention || "none", AttentionReason: result.attentionReason || "",
    UpdatedAt: new Date().toISOString(), Fingerprint: fingerprint(mail)
  };
}

/** Re-read only healthcare amount evidence from the source document; classification and eligibility stay unchanged. */
export function repairHealthcareAmounts(item: Invoice, mail: Mail): Invoice {
  if (item.Category !== 0 || item.DocumentRole !== "expense") return item;
  const result: Classification = {
    healthcare: receiptProvider(mail.subject) ? { ...item.Healthcare, InsurerPayments: {}, OriginalBilledAmount: null } : item.Healthcare,
    kind: item.DocumentType,
    confidence: Math.max(0, Math.min(1, item.Confidence / 100)),
    transaction: true,
    reimbursement: item.ReimbursementEligibility,
    reason: item.Reasons[0] || "Existing healthcare expense.",
    amount: item.DetectedAmount,
    currency: item.Currency,
    category: "health",
    member: item.Member,
    documentRole: item.DocumentRole,
    insurer: item.Insurer,
    serviceDate: item.ServiceDate,
    billedAmount: item.BilledAmount,
    reimbursedAmount: item.ReimbursedAmount,
    attention: item.AttentionLevel,
    attentionReason: item.AttentionReason
  };
  const healthcare = extractHealthcareEvidence(mail, result);
  // Retire only the exact old zero-balance reconstruction defect, after a fresh
  // original invoice row independently corroborates the complete arithmetic.
  // Other disagreements and all original/source/decision records remain intact.
  const money = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);
  const invoiceRows = [...(mail.attachmentText || "").matchAll(/\bInvoice\s*#([A-Z0-9-]+)\s+\$([\d,]+\.\d{2})\s+\$([\d,]+\.\d{2})\s+\$([\d,]+\.\d{2})\b/gi)];
  const row = invoiceRows.length === 1 && invoiceRows[0][1] === healthcare.InvoiceNumber
    && invoiceRows[0][1] === item.Healthcare?.InvoiceNumber && mail.id === item.SourceMessageId ? invoiceRows[0] : null;
  const payments = Object.entries(healthcare.InsurerPayments || {}).filter(([, value]) => value != null);
  const paid = payments.reduce((sum, [, value]) => sum + Math.round(value! * 100), 0);
  const patient = healthcare.AmountNotCovered;
  const proven = receiptProvider(mail.subject) && row && money(row[2]) + money(row[3]) === money(row[4])
    && healthcare.OriginalBilledAmount != null && Math.round(healthcare.OriginalBilledAmount * 100) === money(row[4])
    && healthcare.FieldSources?.AmountNotCovered === "attachment" && patient != null && patient > 0
    && Math.round(patient * 100) + paid === money(row[4]) && payments.length > 0
    && payments.every(([insurer]) => healthcare.FieldSources?.[`InsurerPayments.${insurer}`] === "attachment");
  const cleared = proven ? (healthcare.Conflicts || []).filter(conflict => {
    const match = /^OriginalBilledAmount differs from direct-insurance arithmetic \((\d+(?:\.\d+)?) vs (\d+(?:\.\d+)?)\)\.$/.exec(conflict);
    return !!match && Math.round(Number(match[1]) * 100) === money(row![4])
      && Math.round(Number(match[2]) * 100) === paid
      && item.Healthcare?.OriginalBilledAmount != null && Math.round(item.Healthcare.OriginalBilledAmount * 100) === paid;
  }) : [];
  if (cleared.length) healthcare.Conflicts = healthcare.Conflicts!.filter(c => !cleared.includes(c));
  const residualOnly = healthcare.OriginalBilledAmount == null && (healthcare.PatientBalance != null || healthcare.AmountNotCovered != null);
  const original = healthcare.OriginalBilledAmount ?? (residualOnly ? null : item.BilledAmount);
  return {
    ...item,
    Healthcare: healthcare,
    ...(cleared.length ? { EvidenceRepairs: [...(item.EvidenceRepairs || []), ...cleared.map(clearedConflict => ({
      rule: "patient-share-before-gross-v1" as const, at: new Date().toISOString(), field: "OriginalBilledAmount" as const,
      previous: item.Healthcare!.OriginalBilledAmount!, corrected: healthcare.OriginalBilledAmount!, clearedConflict,
      sourceMessageId: mail.id, attachmentIds: mail.attachments.map(a => a.Id),
      proof: { invoiceTotal: healthcare.OriginalBilledAmount!, patientShare: patient!, insurerPaid: paid / 100 }
    }))] } : {}),
    Provider: healthcare.Provider || (memberName(item.Provider) !== "unknown" ? "" : item.Provider),
    ServiceDate: healthcare.ServiceDate || item.ServiceDate,
    ClaimedService: healthcare.ServiceType || item.ClaimedService,
    BilledAmount: original,
    DetectedAmount: original ?? (residualOnly ? null : item.DetectedAmount),
    AmountSource: original != null ? "email-text" : residualOnly ? "missing" : item.AmountSource,
    UpdatedAt: new Date().toISOString()
  };
}

export function applyCorrection(item: Invoice, kind: unknown): Invoice {
  if (!kinds.includes(kind as Kind)) throw new Error("Unknown document category.");
  const next = kind as Kind;
  return { ...item, DocumentType: next, Status: next === "marketing" || next === "ignore" ? 4 : item.Status === 4 ? 0 : item.Status,
    ReimbursementEligibility: next === "marketing" || next === "ignore" ? "no" : "unknown",
    NeedsReview: false, ClassificationSource: "manual", CorrectedAt: new Date().toISOString(), UpdatedAt: new Date().toISOString() };
}
