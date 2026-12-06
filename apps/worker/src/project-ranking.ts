import { randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

export type PersonalRanking = {revision: number; ids: string[]};
export class RankingConflict extends Error {}

function validIds(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length <= 2000 && ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 160) && new Set(ids).size === ids.length;
}
export class ProjectRanking {
  constructor(private directory: string) {}
  async read(): Promise<PersonalRanking> {
    let files: string[];
    try { files = await readdir(this.directory); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return {revision:0,ids:[]}; throw e; }
    let revision = 0;
    for (const file of files) {
      const match = /^personal-ranking-v([1-9]\d*)\.json$/.exec(file);
      if (!match) continue;
      const candidate = Number(match[1]);
      if (!Number.isSafeInteger(candidate)) throw Error("Saved ranking revision could not be read.");
      revision = Math.max(revision,candidate);
    }
    // Until the first versioned save, the original snapshot remains authoritative.
    if (!revision && !files.includes("personal-ranking.json")) return {revision:0,ids:[]};
    const file = revision ? "personal-ranking-v"+revision+".json" : "personal-ranking.json";
    const value = JSON.parse(await readFile(join(this.directory,file),"utf8"));
    if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
        (revision && value.revision !== revision) || !validIds(value.ids)) throw Error("Saved ranking could not be read.");
    return {revision:value.revision,ids:value.ids};
  }
  async save(input: unknown, known: Set<string>): Promise<PersonalRanking> {
    const value = input as {expectedRevision?: number; ids?: unknown} | null;
    if (!value || !Number.isSafeInteger(value.expectedRevision) || !validIds(value.ids) || value.ids.some(id => !known.has(id))) throw Error("Invalid personal ranking.");
    await mkdir(this.directory, {recursive: true});
    const temporary = join(this.directory, randomUUID() + ".tmp");
    try {
      const previous = await this.read();
      if (value.expectedRevision !== previous.revision) throw new RankingConflict("Ranking changed. Refresh before retrying.");
      if (JSON.stringify(previous.ids) === JSON.stringify(value.ids)) return previous;
      if (!Number.isSafeInteger(previous.revision + 1)) throw Error("Ranking revision limit reached.");
      const next = {revision: previous.revision + 1, ids: value.ids};
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); } finally { await handle.close(); }
      // Publish the complete, fsynced snapshot only if this revision is still free.
      // Competing processes cannot replace it; a killed writer leaves at most an ignored temp file.
      try { await link(temporary, join(this.directory,"personal-ranking-v"+next.revision+".json")); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new RankingConflict("Ranking changed. Refresh before retrying.");
        throw Error("The private ranking could not be saved on this filesystem.");
      }
      return next;
    } finally { await rm(temporary, {force:true}); }
  }
}
