import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { atomicJson } from "./private-store.js";

type Project = "property" | "vehicle";
type Outcome = "success" | "partial" | "failed" | "skipped";
type Reason = "source-unavailable" | "incomplete-coverage" | "ingest-failed" | "not-run";
type Attempt = {
  attemptedAt: string; finishedAt: string | null; status: Outcome | "unknown";
  newListings: number | null; reason: Reason | null;
};
type SourceResult = {
  source: string; outcome: "complete" | "partial" | "failed"; checkedAt: string;
  eligibleListingIds?: string[];
};
type Terminal = {
  schema: 1; project: Project; runId: string; attemptedAt: string; finishedAt: string;
  status: Outcome; reason: Reason | null; expectedSources: string[]; sourceResults: SourceResult[]; observations: unknown[];
};
type RecordReceipt = { schema: 1; runId: string; digest: string; attempt: Attempt };
type Identity = { id: string; listingId: string; observedAt: string };
type Store<T extends Identity> = { read(): Promise<{ observations: T[] }>; ingest(input: unknown): Promise<{ duplicate: boolean }> };

function requireValue(value: unknown): asserts value {
  if (!value) throw new Error("Invalid listing sync receipt");
}
function object(v: unknown): v is Record<string, unknown> { return !!v && typeof v === "object" && !Array.isArray(v); }
const key = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(v);
function instant(v: unknown): string {
  requireValue(typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) && Number.isFinite(Date.parse(v)));
  const iso = new Date(v).toISOString();
  requireValue(v.slice(0,19) === iso.slice(0,19));
  return iso;
}
function reasonValid(status: Outcome, value: unknown): value is Reason | null {
  if (status === "success") return value === null;
  if (status === "skipped") return value === "not-run" || value === "source-unavailable";
  return value === "source-unavailable" || value === "incomplete-coverage" || value === "ingest-failed";
}

/** Paired normal collector hand-off. An observation array or scheduler tick alone cannot establish search coverage. */
export function parseProjectRun(raw: unknown, project: Project, now = new Date()): Terminal {
  requireValue(object(raw) && raw.schema === 1 && raw.project === project && key(raw.runId));
  const attemptedAt = instant(raw.attemptedAt), finishedAt = instant(raw.finishedAt);
  requireValue(finishedAt >= attemptedAt && finishedAt <= now.toISOString());
  const status = raw.status;
  requireValue(status === "success" || status === "partial" || status === "failed" || status === "skipped");
  requireValue(reasonValid(status, raw.reason) && Array.isArray(raw.observations) && raw.observations.length <= 100);
  requireValue(Array.isArray(raw.expectedSources) && raw.expectedSources.length >= 1 && raw.expectedSources.length <= 64 && raw.expectedSources.every(key));
  const expectedSources = [...new Set(raw.expectedSources)].sort();
  requireValue(expectedSources.length === raw.expectedSources.length && Array.isArray(raw.sourceResults) && raw.sourceResults.length <= expectedSources.length);
  const sourceResults = raw.sourceResults.map((row): SourceResult => {
    requireValue(object(row) && key(row.source) && expectedSources.includes(row.source)
      && (row.outcome === "complete" || row.outcome === "partial" || row.outcome === "failed"));
    const checkedAt = instant(row.checkedAt);
    requireValue(checkedAt >= attemptedAt && checkedAt <= finishedAt);
    let eligibleListingIds: string[] | undefined;
    if (row.outcome === "complete" || row.eligibleListingIds !== undefined) {
      requireValue(Array.isArray(row.eligibleListingIds) && row.eligibleListingIds.length <= 100);
      requireValue(row.eligibleListingIds.every(id => typeof id === "string" && id.trim().length > 0 && id.length <= 160));
      eligibleListingIds = [...new Set<string>(row.eligibleListingIds)].sort();
      requireValue(eligibleListingIds.length === row.eligibleListingIds.length);
    }
    return { source: row.source, outcome: row.outcome, checkedAt, ...(eligibleListingIds && {eligibleListingIds}) };
  }).sort((a,b)=>a.source.localeCompare(b.source));
  requireValue(new Set(sourceResults.map(s=>s.source)).size === sourceResults.length);
  if (status === "success") requireValue(sourceResults.length === expectedSources.length && sourceResults.every(s=>s.outcome === "complete"));
  if (status === "failed" || status === "skipped") requireValue(raw.observations.length === 0);
  if (status === "skipped") requireValue(sourceResults.length === 0);
  return { schema:1, project, runId:raw.runId, attemptedAt, finishedAt, status, reason:raw.reason, expectedSources, sourceResults, observations:raw.observations };
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (object(value)) return "{" + Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+stable(value[k])).join(",") + "}";
  return JSON.stringify(value);
}
function parseSaved(raw: unknown): RecordReceipt {
  requireValue(object(raw) && raw.schema === 1 && key(raw.runId) && typeof raw.digest === "string" && /^[a-f0-9]{64}$/.test(raw.digest) && object(raw.attempt));
  const r = raw.attempt, attemptedAt = instant(r.attemptedAt);
  requireValue(attemptedAt <= new Date().toISOString());
  requireValue(r.status === "unknown" || r.status === "success" || r.status === "partial" || r.status === "failed" || r.status === "skipped");
  if (r.status === "unknown") requireValue(r.finishedAt === null && r.reason === null && r.newListings === null);
  else {
    requireValue(instant(r.finishedAt) >= attemptedAt && instant(r.finishedAt) <= new Date().toISOString() && reasonValid(r.status,r.reason));
    if (r.status === "success") requireValue(typeof r.newListings === "number" && Number.isSafeInteger(r.newListings) && r.newListings >= 0 && r.newListings <= 100);
    else requireValue(r.newListings === null);
  }
  return { schema:1,runId:raw.runId,digest:raw.digest,attempt:{attemptedAt, finishedAt:r.finishedAt === null ? null : instant(r.finishedAt), status:r.status,
    reason:r.reason as Reason|null, newListings:r.newListings as number|null} };
}
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
export const projectRunFingerprint = (run: Terminal) => hash(stable(run));
export class ProjectRunConflict extends Error {}

/** Source eligibility is supplied by the actual checks, independently of the staged observations. */
export function checkProjectRunRows(run: Terminal, rows: Identity[]) {
  requireValue(new Set(rows.map(row => row.id)).size === rows.length);
  requireValue(rows.every(row => Date.parse(row.observedAt) <= Date.parse(run.finishedAt)
    && Buffer.byteLength(JSON.stringify(row)) <= 32_000));
  if (run.status === "success") {
    const expected = new Set(run.sourceResults.flatMap(source => source.eligibleListingIds ?? []));
    const staged = new Set(rows.map(row => row.listingId));
    requireValue(staged.size === expected.size && [...expected].every(id => staged.has(id)));
  }
}

/** One queue for both legacy observation writes and receipt-aware runs on this project's worker. */
export class ProjectSyncRuns<T extends Identity> {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private project: Project, private directory: string, private store: Store<T>, private validate: (o: unknown)=>T) {}
  private exclusive<R>(work:()=>Promise<R>): Promise<R> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(()=>{});
    return next;
  }
  ingest(input: unknown) { return this.exclusive(()=>this.store.ingest(input)); }

  snapshot() {
    return this.exclusive(async()=>({ ...await this.store.read(), sync:await this.status() }));
  }

  async receipt(id: string): Promise<RecordReceipt | null> {
    requireValue(key(id));
    try {
      const value = parseSaved(JSON.parse(await readFile(join(this.directory,"run-"+hash(id)+".json"),"utf8")));
      requireValue(value.runId === id);
      return value;
    } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw new Error("Listing sync receipt unavailable"); }
  }

  async status() {
    const unknown = { latestAttempt:null, lastSuccess:null };
    try {
      const names = (await readdir(this.directory)).filter(n=>/^run-[a-f0-9]{64}\.json$/.test(n));
      const receipts: RecordReceipt[] = [];
      for (const name of names) {
        const r = parseSaved(JSON.parse(await readFile(join(this.directory,name),"utf8")));
        requireValue(name === "run-"+hash(r.runId)+".json");
        receipts.push(r);
      }
      receipts.sort((a,b)=>b.attempt.attemptedAt.localeCompare(a.attempt.attemptedAt)
        || (b.attempt.finishedAt ?? "").localeCompare(a.attempt.finishedAt ?? "") || a.runId.localeCompare(b.runId));
      const latestAttempt = receipts[0]?.attempt ?? null;
      const success = receipts.filter(r=>r.attempt.status === "success").sort((a,b)=>b.attempt.finishedAt!.localeCompare(a.attempt.finishedAt!))[0]?.attempt;
      return { latestAttempt, lastSuccess:success ? {attemptedAt:success.attemptedAt,finishedAt:success.finishedAt!,newListings:success.newListings!} : null };
    } catch { return unknown; } // Unavailable or corrupt receipts cannot erase the independently stored listing cards.
  }

  apply(raw: unknown) {
    const run = parseProjectRun(raw,this.project);
    return this.exclusive(async()=>{
      const path = join(this.directory,"run-"+hash(run.runId)+".json");
      const digest = projectRunFingerprint(run);
      try {
        const old = parseSaved(JSON.parse(await readFile(path,"utf8")));
        if (old.digest !== digest || old.runId !== run.runId) throw new ProjectRunConflict("Listing sync run ID conflict");
        return { duplicate:true, attempt:old.attempt };
      } catch(e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      const attempt: Attempt = {attemptedAt:run.attemptedAt,finishedAt:null,status:"unknown",newListings:null,reason:null};
      const receipt: RecordReceipt = {schema:1,runId:run.runId,digest,attempt};
      if (run.observations.length === 0 && run.status !== "success") {
        attempt.status = run.status;
        attempt.reason = run.reason;
        attempt.finishedAt = run.finishedAt;
        await atomicJson(path,receipt);
        return {duplicate:false,attempt};
      }
      // A crash at any subsequent point leaves an explicit unconfirmed attempt, never an inferred success.
      await atomicJson(path,receipt);
      let writeAttempted = false;
      try {
        const rows = run.observations.map(this.validate);
        checkProjectRunRows(run, rows);
        const before = (await this.store.read()).observations;
        const oldIds = new Set(before.map(r=>r.listingId));
        const oldRows = new Map(before.map(r=>[r.id,r]));
        for (const row of rows) {
          if (oldRows.has(row.id) && !isDeepStrictEqual(oldRows.get(row.id),row)) throw new ProjectRunConflict("Listing observation ID conflict");
        }
        for (const row of rows) {
          if (!oldRows.has(row.id)) {
            writeAttempted = true;
            await this.store.ingest(row);
          }
        }
        const after = new Map((await this.store.read()).observations.map(r=>[r.id,r]));
        requireValue(rows.every(r=>isDeepStrictEqual(after.get(r.id),r)));
        attempt.status = run.status;
        attempt.reason = run.reason;
        if (run.status === "success") attempt.newListings = new Set(rows.filter(r=>!oldIds.has(r.listingId)).map(r=>r.listingId)).size;
      } catch {
        attempt.status = writeAttempted ? "partial" : "failed";
        attempt.reason = "ingest-failed";
      }
      attempt.finishedAt = run.finishedAt;
      await atomicJson(path,receipt);
      return {duplicate:false,attempt};
    }).catch(error => {
      if (error instanceof ProjectRunConflict) throw error;
      throw new Error("Listing sync storage unavailable; existing evidence preserved");
    });
  }
}
