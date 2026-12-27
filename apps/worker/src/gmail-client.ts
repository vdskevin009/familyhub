import { join } from "node:path";
import { createHash } from "node:crypto";
import { PDFParse } from "pdf-parse";
import { loadPrivate, dataDirectory } from "./private-store.js";
import type { Attachment, Mail } from "./invoice-model.js";
import { parseBlueCrossExport } from "./bluecross.js";

export type GmailAccount = { email: string; label: string; clientId: string; clientSecret: string; refreshToken: string };
export type GmailCredentials = { accounts: GmailAccount[] };
export const credentialPath = join(dataDirectory, "gmail-credentials.dpapi");
export async function credentials(): Promise<GmailCredentials> {
  try { return await loadPrivate<GmailCredentials>(credentialPath); }
  catch { throw new Error("Connect Gmail on this PC using scripts/Connect-Gmail.ps1 before enabling daily collection."); }
}
export async function accessToken(account: GmailAccount): Promise<string> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", signal: AbortSignal.timeout(30_000),
    body: new URLSearchParams({ client_id: account.clientId, client_secret: account.clientSecret, refresh_token: account.refreshToken, grant_type: "refresh_token" })
  });
  if (!response.ok) throw new Error("Gmail authorization expired or was rejected. Reconnect this account on the PC.");
  const data = await response.json() as { access_token?: string };
  if (!data.access_token) throw new Error("Google did not return an access token.");
  return data.access_token;
}
let nextGmailRequest = 0;
export function retryableGmailError(status: number, reason: string): boolean {
  return status === 429 || status >= 500 || status === 403 && ["rateLimitExceeded", "userRateLimitExceeded"].includes(reason);
}
export async function gmail<T>(token: string, path: string,
  options: { fetch?: typeof fetch; pause?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const pause = options.pause || (async (ms: number) => { await new Promise(resolve => setTimeout(resolve, ms)); });
  for (let attempt = 0; attempt < 4; attempt++) {
    const delay = Math.max(0, nextGmailRequest - Date.now());
    nextGmailRequest = Math.max(Date.now(), nextGmailRequest) + 1000;
    if (delay) await pause(delay);
    const response = await (options.fetch || fetch)("https://gmail.googleapis.com/gmail/v1/users/me/" + path, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000)
    });
    if (response.ok) return await response.json() as T;
    const error = await response.json().catch(() => ({})) as { error?: { errors?: Array<{ reason?: string }> } };
    const reason = error.error?.errors?.[0]?.reason || "";
    if (retryableGmailError(response.status, reason) && attempt < 3) {
      const retryAfter = Number(response.headers.get("retry-after")) * 1000;
      const backoff = response.status === 403 ? 60_000 : 2000 * 2 ** attempt;
      await pause(Math.min(60_000, Math.max(backoff, Number.isFinite(retryAfter) ? retryAfter : 0))); continue;
    }
    const safeReason = ["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "domainPolicy", "insufficientPermissions"].includes(reason) ? ` Reason: ${reason}.` : "";
    throw new Error(`Gmail request failed (${response.status}).${safeReason} No collection checkpoint was advanced for this page.`);
  }
  throw new Error("Gmail temporarily unavailable.");
}
type Part = { mimeType?: string; filename?: string; readAttachmentSupported?: boolean; headers?: { name: string; value: string }[];
  body?: { data?: string; attachmentId?: string; size?: number; textEncoding?: "latin1" }; parts?: Part[];
  omittedPlainAlternativeSize?: number };
export type RawMail = { id: string; threadId: string; internalDate?: string; labelIds?: string[]; snippet?: string; payload?: Part };
export function normalizeMail(raw: RawMail): Mail {
  const header = (name: string) => raw.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || "";
  const attachments: Attachment[] = [];
  const plain: string[] = []; const html: string[] = []; const rawHtml: string[] = [];
  const walk = (part: Part) => {
    if (part.filename && part.body?.attachmentId) attachments.push({ Id: part.body.attachmentId, FileName: part.filename.slice(0, 255), MimeType: part.mimeType || "application/octet-stream", Size: part.body.size || 0 });
    if (!part.filename && part.body?.data) {
      const decoded = Buffer.from(part.body.data, "base64url").toString(part.body.textEncoding === "latin1" ? "latin1" : "utf8");
      if (part.mimeType === "text/plain") plain.push(decoded);
      else if (part.mimeType === "text/html") {
        rawHtml.push(decoded);
        html.push(decoded.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&amp;|&#\d+;/g, " "));
      }
    }
    for (const child of part.parts || []) walk(child);
  };
  if (raw.payload) walk(raw.payload);
  const stamp = Number(raw.internalDate);
  return { id: raw.id, threadId: raw.threadId, internetMessageId: header("message-id"), subject: header("subject").slice(0, 500), sender: header("from").slice(0, 500),
    receivedAt: Number.isFinite(stamp) ? new Date(stamp).toISOString() : new Date().toISOString(),
    text: (plain.join("\n") || html.join("\n") || raw.snippet || "").slice(0, 12_000),
    labels: raw.labelIds || [], unsubscribe: !!header("list-unsubscribe"), bulk: /bulk|list/i.test(header("precedence")), attachments: attachments.slice(0, 30), attachmentText: "",
    blueCrossExport: /blue\s*cross|croix\s*bleue/i.test(header("subject"))
      ? parseBlueCrossExport(plain.join("\n")) || parseBlueCrossExport(rawHtml.join("\n")) : undefined };
}

type GmailCall = <T>(token: string, path: string) => Promise<T>;
const maxAttachmentBytes = 10_000_000;
const maxAttachmentText = 12_000;

function readableAttachment(attachment: Attachment): "pdf" | "text" | null {
  const mime = attachment.MimeType.toLowerCase();
  if (mime === "application/pdf" || /\.pdf$/i.test(attachment.FileName)) return "pdf";
  if (mime.startsWith("text/") || /\.(?:txt|csv|json|xml|html?)$/i.test(attachment.FileName)) return "text";
  return null;
}

/**
 * Reads supported attachment contents transiently for classification. Only extraction metadata is persisted;
 * the returned text is bounded and is never written to invoices.json.
 */
export async function withAttachmentText(mail: Mail, token: string, call: GmailCall = gmail): Promise<Mail> {
  const chunks: string[] = [];
  let attachmentLayoutText: string | undefined;
  let attachmentLayoutSha256: string | undefined;
  const attachments = await Promise.all(mail.attachments.map(async attachment => {
    const format = readableAttachment(attachment);
    if (!format) return { ...attachment, AnalysisStatus: "unsupported" as const };
    if (attachment.Size > maxAttachmentBytes) return { ...attachment, AnalysisStatus: "too-large" as const };
    try {
      const data = await call<{ data?: string }>(token, `messages/${encodeURIComponent(mail.id)}/attachments/${encodeURIComponent(attachment.Id)}`);
      if (!data.data) throw new Error("Attachment had no bytes.");
      const bytes = Buffer.from(data.data, "base64url");
      if (bytes.length > maxAttachmentBytes) return { ...attachment, AnalysisStatus: "too-large" as const };
      let raw: string;
      if (format === "pdf") {
        const parser = new PDFParse({ data: new Uint8Array(bytes) });
        try { raw = (await parser.getText()).text || ""; }
        finally { await parser.destroy(); }
      } else raw = bytes.toString("utf8");
      // Keep a bounded transient line layout for a single original PDF; normal
      // classifier text and other attachment behavior remain unchanged.
      if (format === "pdf" && mail.attachments.length === 1 && raw.length <= maxAttachmentText) {
        attachmentLayoutText = `${attachment.FileName}: ${raw.replace(/\0/g, " ").trim()}`;
        if (bytes.length === attachment.Size && bytes.subarray(0, 5).equals(Buffer.from("%PDF-")))
          attachmentLayoutSha256 = createHash("sha256").update(bytes).digest("hex");
      }
      const text = raw.replace(/\0/g, " ").replace(/\s+/g, " ").trim();
      if (text) chunks.push(`${attachment.FileName}: ${text}`);
      return { ...attachment, AnalysisStatus: "text-extracted" as const, ExtractedCharacters: text.length };
    } catch {
      return { ...attachment, AnalysisStatus: "failed" as const };
    }
  }));
  return { ...mail, attachments, attachmentText: chunks.join("\n").slice(0, maxAttachmentText), attachmentLayoutText, attachmentLayoutSha256 };
}
