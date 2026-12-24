// Extract originals only when a fresh full message and its raw form agree.
// This parser deliberately accepts a narrow MIME subset. A miss leaves the
// normal attachment reader responsible for the original.
type Headers = Map<string, string>;
const relevant = new Set(["content-type", "content-disposition", "content-transfer-encoding", "content-id", "message-id"]);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function check(value: unknown): asserts value {
  if (!value) throw new Error("Unsupported Gmail MIME evidence.");
}

function addHeader(headers: Headers, name: string, value: string) {
  check(/^[!-9;-~]{1,200}$/.test(name) && value.length <= 64_000 && !value.includes("\0"));
  const key = name.toLowerCase();
  if (!relevant.has(key)) return;
  check(!headers.has(key));
  const unfolded = value.replace(/\r?\n[ \t]+/g, " ").trim();
  check(unfolded && !/[\r\n]/.test(unfolded));
  headers.set(key, unfolded);
}

// Parse bounded header lines without applying a regular expression to the body.
function entity(source: string, expected: unknown) {
  check(Array.isArray(expected) && expected.length <= 200);
  const full = new Map<string, string>(), wire = new Map<string, string>();
  for (const header of expected) {
    check(object(header) && typeof header.name === "string" && typeof header.value === "string");
    addHeader(full, header.name, header.value);
  }
  const separator = /\r?\n\r?\n/.exec(source.slice(0, 65_536));
  check(separator);
  const lines = source.slice(0, separator.index).replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
  check(lines.length <= 200);
  for (const line of lines) {
    const colon = line.indexOf(":");
    check(colon > 0 && !line.includes("\r"));
    addHeader(wire, line.slice(0, colon), line.slice(colon + 1));
  }
  for (const key of relevant) check(full.get(key) === wire.get(key));
  return { headers: wire, body: source.slice(separator.index + separator[0].length) };
}

// Restrict parameters to unambiguous ASCII names and simple values. In
// particular do not choose between duplicate, extended or continued names.
function parameters(value: string) {
  const [type, ...fields] = value.split(";");
  const params = new Map<string, string>();
  check(fields.length <= 32);
  for (const field of fields) {
    const equal = field.indexOf("=");
    const key = field.slice(0, equal).trim().toLowerCase();
    const token = field.slice(equal + 1).trim();
    check(equal > 0 && /^[a-z0-9_-]+$/.test(key) && !params.has(key));
    if (/^"[\x20-\x21\x23-\x5b\x5d-\x7e]*"$/.test(token)) params.set(key, token.slice(1, -1));
    else {
      check(/^[a-zA-Z0-9!#$%&'+.^_~-]+$/.test(token));
      params.set(key, token);
    }
  }
  return { type: type.trim().toLowerCase(), params };
}

// Boundaries are opaque strings, never regular expressions. Match entire
// delimiter lines, require a closing delimiter and preserve wire order.
function splitParts(body: string, boundary: unknown, count: number) {
  check(typeof boundary === "string" && /^[a-zA-Z0-9'()+_,.\/:=?-]{1,70}$/.test(boundary));
  const marker = "--" + boundary, parts: string[] = [];
  let start = -1, closed = false;
  for (let pos = 0; pos < body.length;) {
    const nl = body.indexOf("\n", pos), end = nl < 0 ? body.length : nl;
    if (body.startsWith(marker, pos)) {
      check(!closed && end - pos < 1000);
      const tail = body.slice(pos + marker.length, end);
      check(/^(?:--)?[ \t]*\r?$/.test(tail));
      closed = tail.startsWith("--");
      if (start >= 0) {
        check(parts.length < count);
        parts.push(body.slice(start, pos));
      } else check(!closed);
      start = end + 1;
    }
    pos = end + 1;
  }
  check(closed && parts.length === count);
  return parts;
}

function original(body: string, size: number) {
  // Buffer's decoder tolerates junk. Compare every non-linebreak character
  // against the canonical encoding, including padding, before accepting bytes.
  const bytes = Buffer.from(body, "base64");
  check(bytes.length === size);
  const canonical = bytes.toString("base64");
  let offset = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\r") check(body[++i] === "\n");
    if (body[i] !== "\n") check(body[i] === canonical[offset++]);
  }
  check(offset === canonical.length);
  return bytes;
}

/** No network, file writes or fallback. Require the caller's already verified
 * account binding and full source. Any ambiguity invalidates the entire map. */
export function extractGmailRawOriginals(full: unknown, raw: unknown): Map<string, Buffer> {
  try {
    check(object(full) && object(raw) && typeof full.id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(full.id)
      && typeof full.thread_id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(full.thread_id)
      && typeof full.internal_date === "string" && /^\d{1,16}$/.test(full.internal_date)
      && full.id === raw.id && full.thread_id === raw.thread_id && (raw.internal_date == null || full.internal_date === raw.internal_date)
      && typeof raw.raw === "string" && raw.raw.length > 0 && raw.raw.length <= 64_000_000);
    const bytes = Buffer.from(raw.raw, "base64url");
    const encoded = bytes.toString("base64url");
    check(raw.raw === encoded || raw.raw === encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "="));
    const originals = new Map<string, Buffer>(), seen = new Set<string>();
    let count = 0, total = 0;
    function walk(part: unknown, source: string, path: string, depth: number) {
      check(object(part) && ++count <= 200 && depth <= 12 && part.part_id === path
        && typeof part.mime_type === "string" && typeof part.filename === "string" && part.filename.length <= 255
        && object(part.body) && Number.isSafeInteger(part.body.size) && Number(part.body.size) >= 0 && Number(part.body.size) <= 20_000_000);
      const { headers, body } = entity(source, part.headers);
      const { type, params } = parameters(headers.get("content-type") ?? "text/plain");
      const encoding = headers.get("content-transfer-encoding")?.toLowerCase();
      const children = part.parts ?? [];
      check(type === part.mime_type.toLowerCase() && Array.isArray(children) && children.length <= 200);
      const id = part.body.attachment_id;
      if (type.startsWith("multipart/")) {
        check(id == null && children.length && !part.filename && (!encoding || ["7bit", "8bit", "binary"].includes(encoding)));
        const segments = splitParts(body, params.get("boundary"), children.length);
        children.forEach((child, i) => walk(child, segments[i], path ? path + "." + i : String(i), depth + 1));
        return;
      }
      check(!children.length);
      if (id == null) return;
      check(typeof id === "string" && /^[A-Za-z0-9_-]{1,1500}$/.test(id) && !seen.has(id) && seen.size < 30);
      seen.add(id);
      if (part.read_attachment_supported !== true || !["image/png", "application/pdf"].includes(type)) return;
      const disposition = parameters(headers.get("content-disposition") ?? "inline");
      const filename = disposition.params.get("filename"), name = params.get("name");
      check(["inline", "attachment"].includes(disposition.type) && (filename ?? name ?? "") === part.filename
        && (name === undefined || name === part.filename) && encoding === "base64"
        && part.body.content == null && part.body.base64_url_content == null);
      const size = Number(part.body.size);
      total += size;
      check(size > 0 && total <= 40_000_000);
      originals.set(id, original(body, size));
    }
    walk(full.payload, bytes.toString("latin1"), "", 0);
    return originals;
  } catch {
    return new Map();
  }
}
