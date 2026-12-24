import { heldMailExcerpt } from "./held-mail-excerpt.js";
import { invoiceCalendarLeaf } from "./invoice-calendar.js";
import { randomUUID } from "node:crypto";
import type { RawMail } from "./gmail-client.js";
import { HeldMailSourceError, validHeldOriginal, type HeldMailMessage, type HeldMailOriginal } from "./mail-source.js";

/** In-memory evidence only. No network, credentials, storage, or production wiring. */
export type GmailCall = <T>(token: string, path: string) => Promise<T>;
export type PluginBatch = {
  schema: 1;
  account: string;
  messages: RawMail[];
  heldMessages?: Array<{ messageId: string; attachments: HeldMailOriginal[] }>;
  attachments: Array<{ messageId: string; attachmentId: string; size: number; data: string }>;
  queries: Array<{ q: string; maxResults: number; complete: true;
    pages: Array<{ pageToken?: string; messageIds: string[]; nextPageToken?: string }> }>;
};
const fail = (): never => { throw new Error("Incomplete or invalid Gmail plugin evidence; collection coverage is not established."); };
function check(value: unknown): asserts value { if (!value) fail(); }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v);
const attachmentId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,1500}$/.test(v);
const size = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= 20_000_000;
const pageToken = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096;
const account = (v: unknown): v is string => typeof v === "string" && v.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(v) && v === v.toLowerCase();
function bytes(data: unknown, length: unknown): string {
  check(typeof data === "string" && size(length) && data.length <= 26_666_670 && /^[A-Za-z0-9_-]*={0,2}$/.test(data));
  const decoded = Buffer.from(data, "base64url");
  check(decoded.length === length && decoded.toString("base64url") === data.replace(/=+$/, ""));
  return data;
}
function boundedClone(value: unknown): unknown {
  let serialized: string;
  try { serialized = JSON.stringify(value); } catch { return fail(); }
  check(typeof serialized === "string" && Buffer.byteLength(serialized) <= 64_000_000);
  return JSON.parse(serialized);
}
function validateHeaders(value: unknown): asserts value is Array<{ name: string; value: string }> {
  check(Array.isArray(value) && value.length <= 200);
  for (const header of value) check(object(header) && typeof header.name === "string" && header.name.length > 0 && header.name.length <= 200
    && typeof header.value === "string" && header.value.length <= 64_000);
}

type Headers = Array<{ name: string; value: string }>;
function inlineType(headers: Headers): string | undefined {
  const types = headers.filter(h => h.name.toLowerCase() === "content-type");
  const dispositions = headers.filter(h => h.name.toLowerCase() === "content-disposition");
  if (types.length !== 1 || dispositions.length > 1 || dispositions.some(h => !/^inline$/i.test(h.value.trim()))) return;
  return types[0].value.trim();
}
function latin1Text(mime: string, headers: Headers): boolean {
  const match = /^(text\/(?:plain|html))\s*;\s*charset\s*=\s*(?:"iso-8859-1"|iso-8859-1)$/i.exec(inlineType(headers) ?? "");
  return match?.[1].toLowerCase() === mime;
}

function inlineTextLeaf(part: unknown, mime: string, type: RegExp) {
  if (!object(part) || part.mime_type !== mime || part.filename !== ""
      || (part.parts != null && (!Array.isArray(part.parts) || part.parts.length))) return;
  validateHeaders(part.headers);
  const body = part.body;
  if (!type.test(inlineType(part.headers) ?? "") || !object(body) || body.attachment_id != null || body.base64_url_content != null
      || !size(body.size) || !body.size || typeof body.content !== "string" || !body.content.trim()
      || /[\u0000\ufffd]/.test(body.content) || Buffer.from(body.content, "utf8").toString("utf8") !== body.content) return;
  return { size: body.size, length: Buffer.byteLength(body.content) };
}

/** A connector can expand flowed plain text. It cannot attest to its original bytes in that case.
 * Only select the other representation of this exact inline pair, never a sibling attachment. */
function flowedAlternativeSize(parts: unknown[]): number | undefined {
  if (parts.length !== 2) return;
  const plain = inlineTextLeaf(parts[0], "text/plain",
    /^text\/plain\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*;\s*format\s*=\s*flowed\s*;\s*delsp\s*=\s*yes$/i);
  const html = inlineTextLeaf(parts[1], "text/html", /^text\/html\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8)$/i);
  if (plain && html && plain.length > plain.size && html.length === html.size) return plain.size;
}

/** Convert the observed Gmail plugin full-message shape; never substitute snippet/summary text. */
export function pluginMessageToRawMail(input: unknown, options: { allowInvoiceTextAlternatives?: boolean } = {}): RawMail {
  const message = boundedClone(input);
  check(object(message) && id(message.id) && id(message.thread_id) && typeof message.internal_date === "string"
    && Array.isArray(message.label_ids) && object(message.payload));
  let count = 0;
  const convert = (part: unknown, depth: number): NonNullable<RawMail["payload"]> => {
    check(object(part) && ++count <= 200 && depth <= 12 && typeof part.mime_type === "string"
      && typeof part.filename === "string" && object(part.body));
    validateHeaders(part.headers);
    const body = part.body;
    check(size(body.size));
    const hasEncoded = body.base64_url_content !== null && body.base64_url_content !== undefined;
    const hasContent = body.content !== null && body.content !== undefined;
    const hasAttachment = body.attachment_id !== null && body.attachment_id !== undefined;
    let data: string | undefined;
    const children = part.parts == null ? [] : part.parts;
    check(Array.isArray(children));
    const latin1 = options.allowInvoiceTextAlternatives === true && !part.filename && !children.length && !hasAttachment
      && latin1Text(part.mime_type, part.headers);
    if (hasEncoded) data = bytes(body.base64_url_content, body.size);
    if (hasContent) {
      check(typeof body.content === "string");
      const encoding = latin1 ? "latin1" : "utf8";
      const original = Buffer.from(body.content, encoding);
      check(original.length === body.size && original.toString(encoding) === body.content);
      const encoded = original.toString("base64url");
      // Reject conflicting decoded and original bytes rather than choosing a convenient body.
      check(data === undefined || data.replace(/=+$/, "") === encoded);
      data ??= encoded;
    }
    if (hasAttachment) check(attachmentId(body.attachment_id) && data === undefined);
    check(data !== undefined || hasAttachment || body.size === 0);
    const omittedPlainAlternativeSize = options.allowInvoiceTextAlternatives === true && part.mime_type === "multipart/alternative"
      && !part.filename && !hasAttachment && !body.size && /^multipart\/alternative(?:\s*;|$)/i.test(inlineType(part.headers) ?? "")
      ? flowedAlternativeSize(children) : undefined;
    // Count the unavailable part against the original input limit. Never expose its mismatched text as evidence.
    if (omittedPlainAlternativeSize !== undefined) count++;
    return { mimeType: part.mime_type, filename: part.filename, headers: part.headers,
      ...(typeof part.read_attachment_supported === "boolean" ? { readAttachmentSupported: part.read_attachment_supported } : {}),
      body: { size: body.size, ...(data !== undefined ? { data } : {}), ...(latin1 ? { textEncoding: "latin1" as const } : {}),
        ...(hasAttachment ? { attachmentId: body.attachment_id as string } : {}) },
      ...(omittedPlainAlternativeSize !== undefined ? { omittedPlainAlternativeSize } : {}),
      parts: (omittedPlainAlternativeSize !== undefined ? children.slice(1) : children).map(child => convert(child, depth + 1)) };
  };
  const raw = { id: message.id, threadId: message.thread_id, internalDate: message.internal_date,
    labelIds: message.label_ids as string[], payload: convert(message.payload, 0) };
  validateMail(raw, new Map(), false, options.allowInvoiceTextAlternatives === true);
  return raw;
}

type AttachmentData = { size: number; data: string };
const attachmentKey = (messageId: string, attachmentId: string) => JSON.stringify([messageId, attachmentId]);
function validateMail(value: unknown, attachments: Map<string, AttachmentData>, requireAttachments = true, invoiceMode = false): asserts value is RawMail {
  check(object(value) && id(value.id) && id(value.threadId) && typeof value.internalDate === "string"
    && /^\d{1,16}$/.test(value.internalDate) && Number.isSafeInteger(Number(value.internalDate))
    && Number.isFinite(new Date(Number(value.internalDate)).getTime())
    && Array.isArray(value.labelIds) && value.labelIds.length <= 100 && value.labelIds.every(id) && object(value.payload));
  validateHeaders(value.payload.headers);
  check(value.payload.headers.filter(header => header.name.toLowerCase() === "message-id").length <= 1);
  for (const name of ["from", "subject"]) {
    check(value.payload.headers.filter(header => header.name.toLowerCase() === name).length === 1);
  }
  let count = 0;
  const originalIds = new Set<string>();
  const walk = (part: unknown, depth: number) => {
    check(object(part) && ++count <= 200 && depth <= 12 && typeof part.mimeType === "string" && part.mimeType.length <= 200);
    if (part.headers !== undefined) validateHeaders(part.headers);
    if (part.filename !== undefined) check(typeof part.filename === "string" && part.filename.length <= 255);
    check(object(part.body) && size(part.body.size));
    const body = part.body;
    if (body.data !== undefined) bytes(body.data, body.size);
    if (body.attachmentId !== undefined) {
      check(attachmentId(body.attachmentId) && body.data === undefined);
      // Unnamed binary originals remain source assets, never invented invoice attachments.
      // Unresolved external text/multipart bodies are still unsafe for current parsers.
      check(typeof part.filename === "string" && (part.filename.length > 0 || (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(part.mimeType)
        && !/^(?:text|multipart)\//i.test(part.mimeType) && (part.parts === undefined || Array.isArray(part.parts) && part.parts.length === 0))));
      if (invoiceMode) {
        check(!originalIds.has(body.attachmentId));
        originalIds.add(body.attachmentId);
      }
      if (requireAttachments) {
        const attachment = attachments.get(attachmentKey(value.id as string, body.attachmentId));
        if (invoiceMode && (part.readAttachmentSupported === false || part.readAttachmentSupported === true && !attachment && invoiceCalendarLeaf(part))) {
          check(!attachment && invoiceCalendarLeaf(part as NonNullable<RawMail["payload"]>) &&
            validHeldOriginal({ attachmentId: body.attachmentId, filename: part.filename, mimeType: part.mimeType, size: body.size, reason: "unsupported_attachment" }));
        } else check(attachment && attachment.size === body.size);
      }
    }
    // Inline named files are currently ignored by normalizeMail; refuse rather than lose a file.
    if (part.filename) check(body.attachmentId !== undefined);
    const children = part.parts === undefined ? [] : part.parts;
    check(Array.isArray(children));
    if (body.textEncoding !== undefined) {
      check(invoiceMode && body.textEncoding === "latin1" && !part.filename && !children.length && body.data !== undefined
        && !!part.headers && latin1Text(part.mimeType, part.headers));
    }
    if (part.omittedPlainAlternativeSize !== undefined) {
      check(invoiceMode && size(part.omittedPlainAlternativeSize) && part.omittedPlainAlternativeSize > 0
        && part.mimeType === "multipart/alternative" && !part.filename && !body.size && children.length === 1
        && object(children[0]) && children[0].mimeType === "text/html" && !children[0].filename
        && object(children[0].body) && !!children[0].body.data && !children[0].body.textEncoding);
    }
    check(body.data !== undefined || body.attachmentId !== undefined || body.size === 0);
    if (part.mimeType.startsWith("multipart/")) check(children.length > 0);
    if (!children.length && !part.filename && part.mimeType.startsWith("text/")) check(body.data !== undefined);
    for (const child of children) walk(child, depth + 1);
  };
  walk(value.payload, 0);
  // normalizeMail caps attachment metadata at 30; never validate a batch it would truncate.
  check(countAttachments(value.payload) <= 30);
}
function countAttachments(part: NonNullable<RawMail["payload"]>): number {
  return (part.filename && part.body?.attachmentId ? 1 : 0) + (part.parts || []).reduce((n, child) => n + countAttachments(child), 0);
}

/**
 * Validates the WHOLE batch before exposing any page. `complete` is an upstream
 * assertion, not independent proof of source completeness. No Gmail query evaluation.
 */
export function createPluginBatchTransport(input: unknown, expectedAccount: string, options: { allowHeldMessages?: boolean } = {}): { account: string; token: string; gmail: GmailCall; held: HeldMailMessage[] } {
  const batch = boundedClone(input);
  check(account(expectedAccount) && object(batch) && batch.schema === 1 && batch.account === expectedAccount
    && Array.isArray(batch.messages) && batch.messages.length <= 500
    && Array.isArray(batch.attachments) && batch.attachments.length <= 1000
    && Array.isArray(batch.queries) && batch.queries.length <= 20);
  const held = new Map<string, { messageId: string; attachments: HeldMailOriginal[] }>();
  if (batch.heldMessages !== undefined) {
    check(options.allowHeldMessages === true && Array.isArray(batch.heldMessages) && batch.heldMessages.length <= 200);
    for (const entry of batch.heldMessages) {
      check(object(entry) && id(entry.messageId) && !held.has(entry.messageId) && Array.isArray(entry.attachments)
        && entry.attachments.length > 0 && entry.attachments.length <= 30 && entry.attachments.every(validHeldOriginal)
        && new Set(entry.attachments.map(a => a.attachmentId)).size === entry.attachments.length);
      held.set(entry.messageId, entry as { messageId: string; attachments: HeldMailOriginal[] });
    }
  }
  const attachments = new Map<string, AttachmentData>();
  for (const attachment of batch.attachments) {
    check(object(attachment) && id(attachment.messageId) && attachmentId(attachment.attachmentId));
    const key = attachmentKey(attachment.messageId, attachment.attachmentId);
    check(!attachments.has(key));
    attachments.set(key, { size: attachment.size as number, data: bytes(attachment.data, attachment.size) });
  }
  const messages = new Map<string, RawMail>();
  for (const message of batch.messages) {
    const hold = object(message) && typeof message.id === "string" ? held.get(message.id) : undefined;
    validateMail(message, attachments, !hold, options.allowHeldMessages === true);
    if (hold) {
      const originals: NonNullable<RawMail["payload"]>[] = [];
      const walk = (part: NonNullable<RawMail["payload"]>) => { if (part.body?.attachmentId) originals.push(part); for (const child of part.parts || []) walk(child); };
      walk(message.payload!);
      check(originals.length <= 30 && new Set(originals.map(p => p.body!.attachmentId)).size === originals.length);
      for (const part of originals) check(typeof part.readAttachmentSupported === "boolean" && !part.parts?.length
        && validHeldOriginal({ attachmentId: part.body!.attachmentId, filename: part.filename, mimeType: part.mimeType, size: part.body!.size, reason: "unsupported_attachment" }));
      check(originals.filter(part => part.readAttachmentSupported === false).length === hold.attachments.length);
      for (const original of hold.attachments) {
        const matches = originals.filter(p => p.body!.attachmentId === original.attachmentId);
        check(matches.length === 1 && matches[0].readAttachmentSupported === false && !(matches[0].parts?.length)
          && matches[0].filename === original.filename && matches[0].mimeType === original.mimeType && matches[0].body!.size === original.size);
      }
      // A held message is unavailable as a whole: no half-prepared attachment manifest.
      check(![...attachments.keys()].some(key => JSON.parse(key)[0] === message.id));
    }
    check(!messages.has(message.id));
    messages.set(message.id, message);
  }
  for (const messageId of held.keys()) check(messages.has(messageId));
  for (const key of attachments.keys()) {
    const [messageId, attachmentId] = JSON.parse(key) as [string, string];
    const message = messages.get(messageId);
    const contains = (part: NonNullable<RawMail["payload"]>): boolean => part.body?.attachmentId === attachmentId || !!part.parts?.some(contains);
    check(message?.payload && contains(message.payload));
  }
  const queries = new Map<string, PluginBatch["queries"][number]>();
  for (const query of batch.queries) {
    check(object(query) && typeof query.q === "string" && query.q.length > 0 && query.q.length <= 8000
      && Number.isInteger(query.maxResults) && Number(query.maxResults) >= 1 && Number(query.maxResults) <= 50
      && query.complete === true && Array.isArray(query.pages) && query.pages.length > 0 && query.pages.length <= 100);
    const key = JSON.stringify([query.q, query.maxResults]);
    check(!queries.has(key));
    const seenTokens = new Set<string>(), seenIds = new Set<string>();
    let expectedToken: string | undefined;
    for (let i = 0; i < query.pages.length; i++) {
      const page = query.pages[i];
      check(object(page) && page.pageToken === expectedToken && Array.isArray(page.messageIds) && page.messageIds.length <= Number(query.maxResults));
      if (page.pageToken !== undefined) { check(pageToken(page.pageToken) && !seenTokens.has(page.pageToken)); seenTokens.add(page.pageToken); }
      for (const messageId of page.messageIds) { check(id(messageId) && messages.has(messageId) && !seenIds.has(messageId)); seenIds.add(messageId); }
      if (i < query.pages.length - 1) check(pageToken(page.nextPageToken));
      else check(page.nextPageToken === undefined);
      expectedToken = page.nextPageToken as string | undefined;
    }
    queries.set(key, query as unknown as PluginBatch["queries"][number]);
  }
  const token = randomUUID(); // opaque batch handle, NOT an OAuth token
  const gmail: GmailCall = async <T>(providedToken: string, path: string): Promise<T> => {
    check(providedToken === token && typeof path === "string" && path.length <= 16_000);
    const list = /^messages\?([^#]+)$/.exec(path);
    if (list) {
      const params = new URLSearchParams(list[1]);
      check([...params.keys()].every(key => ["q", "maxResults", "pageToken"].includes(key))
        && [...new Set(params.keys())].every(key => params.getAll(key).length === 1));
      check(/^(?:[1-9]|[1-4]\d|50)$/.test(params.get("maxResults") || ""));
      const query = queries.get(JSON.stringify([params.get("q"), Number(params.get("maxResults"))]));
      const page = query?.pages.find(page => page.pageToken === (params.has("pageToken") ? params.get("pageToken") : undefined));
      check(page);
      return structuredClone({ messages: page.messageIds.map(id => ({ id })), ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}) }) as T;
    }
    const message = /^messages\/([A-Za-z0-9_-]{1,200})\?format=full$/.exec(path);
    if (message) { const raw = messages.get(message[1]); check(raw); if (held.has(message[1])) throw new HeldMailSourceError(message[1]); return structuredClone(raw) as T; }
    const attachment = /^messages\/([A-Za-z0-9_-]{1,200})\/attachments\/([A-Za-z0-9_-]{1,1500})$/.exec(path);
    if (attachment) { const data = attachments.get(attachmentKey(attachment[1], attachment[2])); check(data); return structuredClone(data) as T; }
    return fail();
  };
  return { account: expectedAccount, token, gmail, held: [...held.values()].map(entry => {
    const parent = messages.get(entry.messageId)!;
    const excerpt = heldMailExcerpt(parent);
    const header = (name: string) => parent.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value.trim();
    const subject = header("subject"), sender = header("from");
    const clean = (value: string | undefined) => value && value.length <= 320 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
    return { messageId: entry.messageId, attachments: structuredClone(entry.attachments),
      ...(subject && sender && clean(subject) && clean(sender) ? { preview: { subject, sender, receivedAt: new Date(Number(parent.internalDate)).toISOString(), ...(excerpt ? { excerpt } : {}) } } : {}),
      queries: [...queries.values()].filter(query => query.pages.some(page => page.messageIds.includes(entry.messageId))).map(query => query.q) };
  }) };
}
