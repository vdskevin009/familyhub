import test from "node:test";
import assert from "node:assert/strict";
import { createPluginBatchTransport, pluginMessageToRawMail } from "../apps/worker/dist/gmail-plugin-batch.js";
import { normalizeMail, withAttachmentText } from "../apps/worker/dist/gmail-client.js";
import { invoiceMailWithoutCalendar } from "../apps/worker/dist/invoice-calendar.js";
import { parsePcExpressMail } from "../apps/worker/dist/pc-express-mail.js";
const account = "synthetic@example.test";
const q = 'after:1793491200 before:1793577600 {invoice receipt} -in:trash';
const html = '<html><body>Original évidence, not a snippet.</body></html>';
const body = content => ({ size: Buffer.byteLength(content), base64_url_content: null, content, attachment_id: null });
const plugin = (id = "abcdef123456", content = html) => ({ id, thread_id: "fedcba654321", internal_date: "1793534400000", label_ids: ["INBOX"], snippet: "Truncated summary",
  payload: { mime_type: "text/html", filename: "", headers: [{ name: "From", value: "Billing <billing@example.test>" }, { name: "Subject", value: "Your receipt" }, { name: "Message-ID", value: "<original@example.test>" }], body: body(content), parts: null } });
const batch = () => ({ schema: 1, account, messages: [pluginMessageToRawMail(plugin())], attachments: [],
  queries: [{ q, maxResults: 50, complete: true, pages: [{ messageIds: ["abcdef123456"] }] }] });
const listPath = (query = q, pageToken) => `messages?${new URLSearchParams({ q: query, maxResults: "50", ...(pageToken ? { pageToken } : {}) })}`;
const rejectsBatch = mutate => { const value = batch(); mutate(value); assert.throws(() => createPluginBatchTransport(value, account), /Incomplete or invalid/); };

test("observed snake_case full-message conversion preserves exact MIME, IDs, labels and received time", () => {
  const raw = pluginMessageToRawMail(plugin());
  assert.equal(Buffer.from(raw.payload.body.data, "base64url").toString(), html);
  assert.equal(raw.payload.body.size, Buffer.byteLength(html));
  assert.equal(raw.id, plugin().id); assert.equal(raw.threadId, plugin().thread_id);
  assert.equal(raw.internalDate, plugin().internal_date); assert.deepEqual(raw.labelIds, ["INBOX"]);
  assert.equal(raw.snippet, undefined);
  assert.equal(normalizeMail(raw).internetMessageId, "<original@example.test>");
});

test("encoded content is authoritative only when size and any decoded content agree", () => {
  const input = plugin(); input.payload.body.base64_url_content = Buffer.from(html).toString("base64url");
  assert.deepEqual(pluginMessageToRawMail(input), pluginMessageToRawMail(plugin()));
  input.payload.body.content = null; assert.equal(pluginMessageToRawMail(input).payload.body.data, input.payload.body.base64_url_content);
  input.payload.body.content = "x".repeat(Buffer.byteLength(html));
  assert.throws(() => pluginMessageToRawMail(input));
});

const invoiceText = {allowInvoiceTextAlternatives: true};
const typeHeader = value => ({name:"Content-Type", value});
const textLeaf = (type, content) => ({
  mime_type:type.split(";")[0], filename:"", headers:[typeHeader(type)], parts:null, body:body(content)
});
function receiptFixture() {
  const input = plugin();
  const text = textLeaf("text/html; charset=iso-8859-1", "<p>Reçu payé</p>");
  text.body.size = Buffer.byteLength(text.body.content, "latin1");
  const pdf = {mime_type:"application/pdf", filename:"receipt.pdf", headers:[], read_attachment_supported:true,
    parts:null, body:{attachment_id:"original", size:4}};
  input.payload = {mime_type:"multipart/mixed", filename:"", headers:input.payload.headers, body:body(""), parts:[text,pdf]};
  return input;
}
test("invoice Latin-1 preserves exact bytes, accents and independent original PDF metadata", async () => {
  const input = receiptFixture(), text = input.payload.parts[0].body;
  const original = Buffer.from(text.content,"latin1");
  assert.throws(() => pluginMessageToRawMail(input));
  const raw = pluginMessageToRawMail(input,invoiceText);
  assert.equal(raw.payload.parts[0].body.size,original.length);
  assert.deepEqual(Buffer.from(raw.payload.parts[0].body.data,"base64url"),original);
  text.base64_url_content = original.toString("base64url");
  assert.deepEqual(pluginMessageToRawMail(input,invoiceText),raw);
  const evidence = {...batch(),messages:[raw],attachments:[{messageId:raw.id,attachmentId:"original",size:4,data:Buffer.from("%PDF").toString("base64url")}]};
  assert.throws(() => createPluginBatchTransport(evidence,account));
  const {gmail,token} = createPluginBatchTransport(evidence,account,{allowHeldMessages:true});
  const mail = normalizeMail(await gmail(token,"messages/"+raw.id+"?format=full"));
  assert.match(mail.text,/Reçu payé/);
  assert.equal(mail.attachments[0].Id,"original");
});
test("a French receipt in an invitation survives the invoice calendar filter", () => {
  const input = receiptFixture();
  input.payload.headers.find(h => h.name === "Subject").value = "Rendez-vous";
  input.payload.parts[1] = {mime_type:"text/calendar", filename:"event.ics", headers:[], read_attachment_supported:true,
    parts:null, body:{attachment_id:"event", size:4}};
  const raw = pluginMessageToRawMail(input, invoiceText);
  const mail = invoiceMailWithoutCalendar(raw, normalizeMail(raw));
  assert.match(mail.text, /Reçu payé/);
  assert.deepEqual(mail.attachments, []);
  const text = input.payload.parts[0].body;
  text.content = "<p>À bientôt</p>";
  text.size = Buffer.byteLength(text.content, "latin1");
  const reminder = pluginMessageToRawMail(input, invoiceText);
  assert.equal(invoiceMailWithoutCalendar(reminder, normalizeMail(reminder)), null);
});
test("invoice Latin-1 rejects loss, ambiguous declarations and conflicting originals", () => {
  for (const mutate of [
    p => p.body.content = p.body.content.replace("é","€"),
    p => p.body.size++,
    p => p.body.base64_url_content = Buffer.alloc(p.body.size).toString("base64url"),
    p => p.headers.push(typeHeader("text/html; charset=utf-8")),
    p => p.headers[0].value += "; charset=UTF-8",
    p => p.headers[0].value = "text/plain; charset=iso-8859-1",
    p => p.headers.length = 0,
    p => p.headers.push({name:"Content-Disposition",value:"attachment"})
  ]) {
    const input = receiptFixture();
    mutate(input.payload.parts[0]);
    assert.throws(() => pluginMessageToRawMail(input,invoiceText));
  }
});
function alternativeFixture() {
  const input = plugin();
  const plain = textLeaf('text/plain; charset="UTF-8"; format=flowed; delsp=yes',"Expanded \r\nplain text");
  plain.body.size--;
  const alternate = textLeaf('text/html; charset="UTF-8"',"<p>Exact reçu</p>");
  input.payload = {mime_type:"multipart/alternative",filename:"",body:body(""),parts:[plain,alternate],
    headers:[...input.payload.headers,typeHeader('multipart/alternative; boundary="test"')]};
  return input;
}
test("only invoices can select exact HTML when expanded flowed text cannot establish original bytes", () => {
  const input = alternativeFixture();
  assert.throws(() => pluginMessageToRawMail(input));
  const raw = pluginMessageToRawMail(input,invoiceText);
  assert.equal(raw.payload.omittedPlainAlternativeSize,input.payload.parts[0].body.size);
  assert.equal(raw.payload.parts.length,1);
  assert.doesNotMatch(JSON.stringify(raw),/Expanded/);
  assert.match(normalizeMail(raw).text,/Exact reçu/);
  assert.throws(() => createPluginBatchTransport({...batch(),messages:[raw]},account));
  createPluginBatchTransport({...batch(),messages:[raw]},account,{allowHeldMessages:true});
  input.payload.parts[0].body.size++;
  const exact = pluginMessageToRawMail(input,invoiceText);
  assert.equal(exact.payload.parts.length,2);
  assert.match(normalizeMail(exact).text,/Expanded/);
});
test("truncated, conflicting or ambiguous alternatives never qualify", () => {
  for (const mutate of [
    p => p.mime_type = "multipart/mixed",
    p => p.headers.pop(),
    p => p.parts.push(structuredClone(p.parts[1])),
    p => p.parts[0].headers[0].value = 'text/plain; charset="UTF-8"',
    p => p.parts[0].headers[0].value = 'text/plain; charset=UTF-8; format=flowed; delsp=no',
    p => p.parts[0].body.size += 2,
    p => p.parts[0].body.content += "\ufffd",
    p => p.parts[0].body.base64_url_content = Buffer.alloc(p.parts[0].body.size).toString("base64url"),
    p => p.parts[0].body.attachment_id = "attachment",
    p => p.parts[0].filename = "source.txt",
    p => p.parts[1].headers.push(typeHeader("text/html")),
    p => p.parts[1].headers.push({name:"Content-Disposition",value:"attachment"}),
    p => p.parts[1].body.size++,
    p => p.parts[1].body = body(" "),
    p => p.parts[1].body = body("bad \ufffd"),
    p => p.parts[1].parts = [structuredClone(p.parts[1])]
  ]) {
    const input = alternativeFixture();
    mutate(input.payload);
    assert.throws(() => pluginMessageToRawMail(input,invoiceText));
  }
});

for (const [name, mutate] of [
  ["truncated decoded body", value => value.payload.body.size++],
  ["missing body with snippet", value => value.payload.body.content = null],
  ["invalid base64", value => value.payload.body.base64_url_content = "!!!!"],
  ["missing date", value => delete value.internal_date],
  ["invalid date", value => value.internal_date = "not-a-date"],
  ["missing labels", value => delete value.label_ids],
  ["duplicate subject", value => value.payload.headers.push({ name: "subject", value: "conflict" })],
]) test(`plugin conversion rejects ${name}`, () => { const value = plugin(); mutate(value); assert.throws(() => pluginMessageToRawMail(value)); });

test("missing internet Message-ID is allowed but never invented", () => {
  const value = plugin(); value.payload.headers.pop();
  assert.equal(normalizeMail(pluginMessageToRawMail(value)).internetMessageId, "");
});

test("exact complete query page chains replay without changing identity or order", async () => {
  const value = batch(); value.messages.push(pluginMessageToRawMail(plugin("abcdef123457")));
  value.queries[0].pages = [{ messageIds: ["abcdef123456"], nextPageToken: "opaque+/page=2" }, { pageToken: "opaque+/page=2", messageIds: ["abcdef123457"] }];
  const transport = createPluginBatchTransport(value, account);
  assert.deepEqual(await transport.gmail(transport.token, listPath()), { messages: [{ id: "abcdef123456" }], nextPageToken: "opaque+/page=2" });
  assert.deepEqual(await transport.gmail(transport.token, listPath(q, "opaque+/page=2")), { messages: [{ id: "abcdef123457" }] });
  const mail = await transport.gmail(transport.token, "messages/abcdef123456?format=full");
  assert.deepEqual(mail, value.messages[0]);
  mail.payload.body.data = "changed"; value.messages[0].payload.body.data = "changed";
  assert.equal((await transport.gmail(transport.token, "messages/abcdef123456?format=full")).payload.body.data, Buffer.from(html).toString("base64url"));
});

test("explicitly enumerated empty query is distinct from missing query", async () => {
  const value = batch(); value.queries[0].pages[0].messageIds = [];
  const { token, gmail } = createPluginBatchTransport(value, account);
  assert.deepEqual(await gmail(token, listPath()), { messages: [] });
  await assert.rejects(gmail(token, listPath(q + " changed")));
});

for (const [name, mutate] of [
  ["wrong account", value => value.account = "other@example.test"],
  ["missing schema", value => delete value.schema],
  ["incomplete search", value => value.queries[0].complete = false],
  ["missing tail page", value => value.queries[0].pages[0].nextPageToken = "missing"],
  ["page not starting at first result", value => value.queries[0].pages[0].pageToken = "page2"],
  ["unlinked page", value => value.queries[0].pages.push({ pageToken: "page2", messageIds: [] })],
  ["duplicate query", value => value.queries.push(structuredClone(value.queries[0]))],
  ["missing queried message", value => value.messages = []],
  ["duplicate message identity", value => value.messages.push(value.messages[0])],
  ["duplicate query result", value => value.queries[0].pages[0].messageIds.push("abcdef123456")],
  ["empty page evidence", value => value.queries[0].pages = []],
  ["oversized page", value => value.queries[0].maxResults = 0],
  ["missing MIME", value => delete value.messages[0].payload],
  ["inexact body size", value => value.messages[0].payload.body.size++],
  ["too many messages", value => value.messages = Array(501).fill(value.messages[0])],
]) test(`whole-batch preflight rejects ${name}`, () => rejectsBatch(mutate));

test("token/account isolation and unsupported paths have no network fallback", async () => {
  const originalFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("must never fetch"); };
  try {
    const first = createPluginBatchTransport(batch(), account), second = createPluginBatchTransport(batch(), account);
    for (const [token, path] of [[second.token, listPath()], [first.token, "messages/absent?format=full"], [first.token, "messages/abcdef123456?format=raw"],
      [first.token, listPath() + "&q=conflict"], [first.token, listPath() + "&includeSpamTrash=true"], [first.token, "https://gmail.googleapis.com/messages"],
      [first.token, listPath(q, "unknown-page")], [first.token, "messages/abcdef123456/attachments/missing"]]) await assert.rejects(first.gmail(token, path));
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

function attachedBatch() {
  const value = batch(), original = value.messages[0].payload;
  const attachmentId = "ANGjdJ" + "a_-01234".repeat(60);
  const content = Buffer.from("Original synthetic attachment text é.");
  value.messages[0].payload = { mimeType: "multipart/mixed", headers: original.headers, body: { size: 0 }, parts: [original,
    { mimeType: "text/plain", filename: "source.txt", body: { size: content.length, attachmentId } }] };
  value.attachments.push({ messageId: value.messages[0].id, attachmentId, size: content.length, data: content.toString("base64url") });
  return value;
}

test("long original attachment IDs and bytes survive existing attachment extraction", async () => {
  const value = attachedBatch(), { gmail, token } = createPluginBatchTransport(value, account);
  const mail = normalizeMail(await gmail(token, "messages/abcdef123456?format=full"));
  const result = await withAttachmentText(mail, token, gmail);
  assert.equal(result.attachments[0].Id, value.attachments[0].attachmentId);
  assert.equal(result.attachments[0].AnalysisStatus, "text-extracted");
  assert.match(result.attachmentText, /Original synthetic attachment text é/);
  assert.deepEqual(await gmail(token, `messages/abcdef123456/attachments/${encodeURIComponent(value.attachments[0].attachmentId)}`),
    { data: value.attachments[0].data, size: value.attachments[0].size });
});

test("observed multipart plugin PDF shape keeps original attachment reference without preview substitution", () => {
  const input = plugin(), text = input.payload;
  const attachmentId = "ANGjdJ" + "a".repeat(400);
  input.payload = { mime_type: "multipart/mixed", filename: "", headers: text.headers, body: body(""), parts: [text,
    { mime_type: "application/pdf", filename: "original.pdf", headers: [], body: { size: 56073, base64_url_content: null, content: null, attachment_id: attachmentId }, parts: null, read_attachment_supported: true }] };
  const result = pluginMessageToRawMail(input);
  assert.deepEqual(result.payload.parts[1].body, { size: 56073, attachmentId });
  assert.throws(() => createPluginBatchTransport({ ...batch(), messages: [result] }, account));
});

test("missing, shortened, cross-message or duplicate attachment bytes fail before serving any list", () => {
  for (const mutate of [value => value.attachments = [], value => value.attachments[0].size++, value => value.attachments[0].messageId = "other",
    value => value.attachments.push(value.attachments[0]), value => value.attachments[0].data = "", value => value.attachments[0].data = "not valid base64!"]) {
    const value = attachedBatch(); mutate(value); assert.throws(() => createPluginBatchTransport(value, account));
  }
});

test("unsupported external text body and inline named attachment stop rather than disappear", () => {
  rejectsBatch(value => value.messages[0].payload.body = { size: 8, attachmentId: "external" });
  rejectsBatch(value => value.messages[0].payload.filename = "inline.html");
});

test("PC Express complete MIME beyond generic 12k normalization still reaches its original parser", async () => {
  const content = `<html><body>${" ".repeat(20_000)}<p>N° de commande 531900000000001</p><p>Bonjour Sample, votre commande a été livrée!</p><p>Vous pouvez consulter les détails de votre commande en ligne en tout temps.</p></body></html>`;
  const input = plugin("abcdef123456", content);
  input.payload.headers[0].value = "PC Express <noreply@t.pcexpress.ca>";
  input.payload.headers[1].value = "Votre commande a été livrée! \u{1f389}";
  const value = batch(); value.messages = [pluginMessageToRawMail(input)];
  const { token, gmail } = createPluginBatchTransport(value, account);
  const raw = await gmail(token, "messages/abcdef123456?format=full");
  assert.equal(Buffer.from(raw.payload.body.data, "base64url").toString(), content);
  const result = parsePcExpressMail(raw, account);
  assert.equal(result.kind, "delivered"); assert.equal(result.orderId, "531900000000001"); assert.equal(result.messageId, input.id);
});

test("Blue Cross tables retain full HTML before the existing classifier text cap", async () => {
  const table = '<table id="grdClaimsGrid"><thead><tr><th>Amount Claimed</th><th>Amount Paid</th></tr></thead><tbody><tr rowId="0"><td>Sep 03, 2026</td><td>Synthetic Person</td><td>Physiotherapy Treatment</td><td>$100.00</td><td>$80.00</td><td>Sep 03, 2026</td><td>Details</td></tr></tbody><tfoot><tr><td></td><td></td><td><div>Page 1 Total</div><div>Grand Total</div></td><td><div>$100.00</div><div>$100.00</div></td><td><div>$80.00</div><div>$80.00</div></td></tr></tfoot></table>';
  const input = plugin("abcdef123456", "x".repeat(16_000) + table); input.payload.headers[1].value = "Blue Cross refund";
  const value = batch(); value.messages = [pluginMessageToRawMail(input)];
  const { token, gmail } = createPluginBatchTransport(value, account);
  const normalized = normalizeMail(await gmail(token, "messages/abcdef123456?format=full"));
  assert.equal(normalized.text.length, 12000);
  assert.equal(normalized.blueCrossExport.rows.length, 1);
  assert.equal(normalized.blueCrossExport.rows[0].paid, 80);
});

test("oversized attachment metadata count cannot silently hit normalizeMail's 30-file cap", () => {
  const value = attachedBatch(), leaf = value.messages[0].payload.parts[1];
  value.messages[0].payload.parts = Array(31).fill(leaf);
  assert.throws(() => createPluginBatchTransport(value, account));
});

test("cyclic page chains and result duplication across pages cannot certify completion", () => {
  rejectsBatch(value => value.queries[0].pages = [
    { messageIds: ["abcdef123456"], nextPageToken: "cycle" },
    { pageToken: "cycle", messageIds: [], nextPageToken: "cycle" },
    { pageToken: "cycle", messageIds: [] }]);
  rejectsBatch(value => value.queries[0].pages = [
    { messageIds: ["abcdef123456"], nextPageToken: "next" },
    { pageToken: "next", messageIds: ["abcdef123456"] }]);
});


test('unnamed non-text external originals preserve exact identity without inventing invoice attachments',async()=>{
 const input=plugin(),original=Buffer.from([137,80,78,71,13,10,26,10]),attachmentId='A'.repeat(404),text=input.payload;
 input.payload={mime_type:'multipart/related',filename:'',headers:text.headers,body:{size:0,content:null,base64_url_content:null,attachment_id:null},parts:[{...text,headers:[]},{mime_type:'image/png',filename:'',headers:[],body:{size:original.length,content:null,base64_url_content:null,attachment_id:attachmentId},read_attachment_supported:true,parts:null}]};
 const raw=pluginMessageToRawMail(input);assert.equal(raw.payload.parts[1].filename,'');assert.deepEqual(normalizeMail(raw).attachments,[]);assert.equal(normalizeMail(raw).text,normalizeMail(pluginMessageToRawMail(plugin())).text);
 const b={...batch(),messages:[raw],attachments:[{messageId:raw.id,attachmentId,size:original.length,data:original.toString('base64url')}]};const transport=createPluginBatchTransport(b,account);
 const result=await transport.gmail(transport.token,'messages/'+raw.id+'/attachments/'+attachmentId);assert.deepEqual(Buffer.from(result.data,'base64url'),original);
 for(const mime of ['text/html','TEXT/PLAIN','multipart/mixed','invalid']){const bad=structuredClone(input);bad.payload.parts[1].mime_type=mime;assert.throws(()=>pluginMessageToRawMail(bad));}
 const missing=structuredClone(b);missing.attachments=[];assert.throws(()=>createPluginBatchTransport(missing,account));
});

import { extractGmailRawOriginals } from "../apps/worker/dist/gmail-raw-originals.js";

function rawOriginalFixture() {
  const full = plugin(), expected = new Map();
  const header = (name, value) => ({ name, value });
  const leaf = (id, mime, filename, data, supported = true) => {
    const headers = [header("Content-Type", mime + '; name="' + filename + '"'),
      header("Content-Disposition", 'attachment; filename="' + filename + '"'),
      header("Content-ID", "<" + id + "@example.test>"), header("Content-Transfer-Encoding", "base64")];
    const attachment_id = "asset-" + id;
    if (supported && (mime === "image/png" || mime === "application/pdf")) expected.set(attachment_id, data);
    return { mime_type: mime, filename, headers, read_attachment_supported: supported, parts: null,
      body: { attachment_id, size: data.length }, wire: data.toString("base64").replace(/(.{8})/g, "$1\r\n") };
  };
  const multi = (mime, boundary, parts) => ({ mime_type: mime, filename: "", body: { size: 0 }, parts,
    headers: [header("Content-Type", mime + '; boundary="' + boundary + '"')], boundary });
  const inline = { mime_type: "text/html", filename: "", headers: [header("Content-Type", "text/html")],
    body: body("Summary"), wire: "Summary" };
  const pngs = Array.from({ length: 22 }, (_, i) => leaf(i, "image/png", "same.png", Buffer.from([137,80,78,71,13,10,26,10,i])));
  const root = multi("multipart/mixed", "outer+_.=42", [
    multi("multipart/related", "related", [inline, ...pngs]),
    leaf("file", "application/pdf", "receipt.pdf", Buffer.from("%PDF-1.7\r\n%%EOF")),
    leaf("invite", "text/calendar", "event.ics", Buffer.from("BEGIN:VCALENDAR")),
    leaf("other", "application/ics", "event.ics", Buffer.from("unsupported"), false),
    leaf("unknown", "image/jpeg", "image.jpg", Buffer.from("other image"))]);
  root.headers.push(...full.payload.headers);
  function wire(part, path) {
    part.part_id = path;
    const { wire: data, boundary } = part;
    delete part.wire; delete part.boundary;
    const fields = part.headers.map(h => h.name + ": " + h.value.replace("; ", ";\r\n\t")).join("\r\n");
    const content = boundary ? "preamble\r\n" + part.parts.map((p, i) => "--" + boundary + "\r\n" +
      wire(p, path ? path + "." + i : String(i)) + "\r\n").join("") + "--" + boundary + "--\r\nepilogue" : data;
    return fields + "\r\n\r\n" + content;
  }
  full.payload = root;
  const source = wire(root, "");
  const raw = { id: full.id, thread_id: full.thread_id, internal_date: null, payload: null, raw: Buffer.from(source).toString("base64url") };
  return { full, raw, source, expected };
}

test("raw MIME preserves 22 same-name PNGs by exact part path and one PDF, ignoring calendars and other formats", () => {
  const { full, raw, expected } = rawOriginalFixture();
  assert.equal(expected.size, 23);
  for (const date of [null, undefined, full.internal_date]) {
    assert.deepEqual(extractGmailRawOriginals(full, { ...raw, internal_date: date }), expected);
  }
  full.payload.parts[1].read_attachment_supported = false;
  expected.delete("asset-file");
  assert.deepEqual(extractGmailRawOriginals(full, raw), expected);
});

test("raw MIME rejects conflicting identities, part order, metadata, sizes and duplicate attachment IDs atomically", () => {
  for (const mutate of [
    (_, raw) => raw.id = "different", (_, raw) => raw.thread_id = "other",
    (_, raw) => raw.internal_date = "0", (_, raw) => raw.raw += "!", (_, raw) => raw.raw += "===",
    part => part.part_id = "0.1", part => part.filename = "wrong.png", part => part.mime_type = "text/html",
    part => part.body.size++, part => part.body.attachment_id = "asset-0",
    part => part.headers.push(part.headers[1]), part => part.headers[2].value = "<wrong@example.test>",
    (_, __, root) => root.parts.reverse(), (_, __, root) => root.parts.pop()
  ]) {
    const { full, raw } = rawOriginalFixture();
    mutate(full.payload.parts[0].parts[2], raw, full.payload);
    assert.equal(extractGmailRawOriginals(full, raw).size, 0);
  }
});

test("raw MIME rejects malformed or ambiguous wire evidence, including a hidden suffix after valid parts", () => {
  const { full, raw, source } = rawOriginalFixture();
  for (const changed of [
    source.replace("<original@example.test>", "<unrelated@example.test>"),
    source.replace("Message-ID:", "Message-ID: <duplicate@example.test>\r\nMessage-ID:"),
    source.replace("filename=\"same.png\"", "filename=\"wrong.png\""),
    source.replace("base64", "quoted-printable"), source.replace("iVBOR", "iV!BOR"),
    source.replace("--related--", "--related"), source.replace("--outer+_.=42--", ""),
    source.replace("--related\r\n", ""), source + "\r\n--outer+_.=42\r\n"
  ]) {
    assert.notEqual(changed, source);
    assert.equal(extractGmailRawOriginals(full, { ...raw, raw: Buffer.from(changed).toString("base64url") }).size, 0);
  }
});
