import type { RawMail } from "./gmail-client.js";

type Part = NonNullable<RawMail["payload"]>;

/** Called after batch validation. Only inline plain text from a single, unambiguous body is eligible. */
export function heldMailExcerpt(parent: RawMail): string[] | undefined {
  const bodies: Part[] = [];
  function visit(part: Part) {
    if (part.filename || part.body?.attachmentId) return;
    const headers = part.headers || [];
    const dispositions = headers.filter(h => h.name.toLowerCase() === "content-disposition");
    if (dispositions.length && (dispositions.length !== 1 || !/^inline\s*$/i.test(dispositions[0].value))) return;
    if (part.mimeType === "multipart/mixed" || part.mimeType === "multipart/alternative" || part.mimeType === "multipart/related") {
      for (const child of part.parts || []) visit(child);
    } else if (part.mimeType === "text/plain" && !part.parts?.length && part.body?.data) bodies.push(part);
  }
  if (parent.payload) visit(parent.payload);
  if (bodies.length !== 1) return;
  const part = bodies[0];
  const types = (part.headers || []).filter(h => h.name.toLowerCase() === "content-type");
  if (types.length && (types.length !== 1 || !/^text\/plain(?:\s*;\s*charset\s*=\s*(?:"(?:utf-8|us-ascii)"|(?:utf-8|us-ascii)))?\s*$/i.test(types[0].value))) return;
  if (!part.body?.data || (part.body.size ?? 0) > 64_000) return;
  let body: string;
  try { body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(part.body.data, "base64url")); }
  catch { return; }
  const lines: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:>|--$|-----|On .+ wrote:|From:|Forwarded message)/i.test(line) ||
        /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]|<\/?[a-z][^>]*>|(?:https?:\/\/|www\.)/i.test(line)) break;
    const chars = Array.from(line);
    lines.push(chars.length > 78 ? chars.slice(0, 77).join("") + "…" : line);
    if (lines.length === 2) break;
  }
  return lines.length ? lines : undefined;
}
