import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const invalid = () => new Error("Isolated metadata unavailable.");
function check(v: unknown): asserts v { if (!v) throw invalid(); }

type InstalledPlugin = { pluginId: string; installed: true; enabled: boolean; version: string };

/** Codex 0.159.2 plugin/installed reports local and remote versions separately.
 * Bind both to the isolation revision. Never treat an incomplete inventory as a smaller one. */
export function normalizeInstalledPluginInventory(value: unknown): { installed: InstalledPlugin[] } {
  check(object(value) && Array.isArray(value.marketplaces) && value.marketplaces.length > 0
    && Array.isArray(value.marketplaceLoadErrors) && value.marketplaceLoadErrors.length === 0
    && Object.keys(value).every(key => key === "marketplaces" || key === "marketplaceLoadErrors"));
  const installed: InstalledPlugin[] = [];
  const markets = new Set<string>(), ids = new Set<string>();
  const segment = (name: unknown): name is string => typeof name === "string" && /^[a-zA-Z0-9_.-]{1,150}$/.test(name);
  const version = (v: unknown) => v == null || (typeof v === "string" && v.trim().length > 0 && v.length <= 300 && !/[\r\n\0]/.test(v));
  for (const market of value.marketplaces) {
    check(object(market) && segment(market.name) && !markets.has(market.name) && Array.isArray(market.plugins));
    markets.add(market.name);
    for (const p of market.plugins) {
      check(object(p) && segment(p.name) && p.id === p.name + "@" + market.name && p.id.length <= 300 && !ids.has(p.id)
        && p.installed === true && typeof p.enabled === "boolean"
        && version(p.version) && version(p.localVersion) && (p.version != null || p.localVersion != null));
      ids.add(p.id);
      installed.push({ pluginId: p.id, installed: true, enabled: p.enabled, version: JSON.stringify([p.version, p.localVersion]) });
    }
  }
  check(installed.length > 0);
  return { installed };
}

export type ProbeProgress = { initialized: boolean; configReadReturned: boolean; localTimeout: boolean };
type MetadataRequest = { method: "plugin/installed"; params: { cwds: string[] } }
  | { method: "config/read"; params: { includeLayers: true } }
  | { method: "model/list"; params: { includeHidden: true; cursor: string | null; limit: 100 } };

/** One fresh metadata-only app server per probe. The caller owns the deadline.
 * Never log protocol messages, stderr, or config values. Wait for child close even after cancellation. */
export async function readCodexMetadata(binary: string, signal: AbortSignal, request: MetadataRequest,
  progress?: ProbeProgress, cwd = tmpdir(), overrides: readonly string[] = ["features.hooks=false"]): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const inventory = request.method === "plugin/installed";
    const child = spawn(binary, ["app-server", "--stdio", ...overrides.flatMap(value => ["-c", value])],
      { cwd, windowsHide: true, stdio: ["pipe", "pipe", inventory ? "pipe" : "ignore"] });
    let text = "", total = 0, result: unknown, failed = false, initialized = false;
    const stop = () => { failed = true; child.kill(); };
    if (child.stderr) {
      const partial = "warning: failed to list remote marketplace plugins:";
      let tail = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        const sample = tail + chunk.toLowerCase();
        if (sample.includes(partial)) stop();
        tail = sample.slice(1 - partial.length);
      });
      child.stderr.on("error", stop);
    }
    const send = (message: unknown) => child.stdin!.write(JSON.stringify(message) + "\n");
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      try {
        total += Buffer.byteLength(chunk); check(total <= 8_000_000); text += chunk;
        let end: number;
        while ((end = text.indexOf("\n")) >= 0) {
          const line = text.slice(0, end); text = text.slice(end + 1); if (!line.trim()) continue;
          const event: unknown = JSON.parse(line); check(object(event) && !event.error);
          if (event.id === 1) {
            check(!initialized && object(event.result)); initialized = true;
            if (progress) progress.initialized = true;
            send({ method: "initialized" }); send({ ...request, id: 2 });
          } else if (event.id === 2) {
            check(initialized && object(event.result) && result === undefined);
            result = event.result; if (progress) progress.configReadReturned = true;
            child.stdin!.end();
          } else check(event.id === undefined && typeof event.method === "string");
        }
      } catch { stop(); }
    });
    child.stdout!.on("error", stop);
    child.stdin!.on("error", stop);
    child.on("error", stop);
    child.on("close", code => {
      signal.removeEventListener("abort", stop);
      if (failed || signal.aborted || code !== 0 || text.trim() || !result) reject(invalid());
      else resolve(result);
    });
    if (!failed) send({ method: "initialize", id: 1, params: { clientInfo: { name: "familyhub_readonly_metadata", version: "1.0.0" } } });
  });
}

/** Ask for all installed plugins in this process context. Do not enumerate the remote store. */
export async function readInstalledPluginInventory(binary: string, signal: AbortSignal, cwd = tmpdir(),
  overrides?: readonly string[]) {
  const result = await readCodexMetadata(binary, signal,
    { method: "plugin/installed", params: { cwds: [cwd] } }, undefined, cwd, overrides);
  return normalizeInstalledPluginInventory(result);
}
