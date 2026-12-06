import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export type PersonalRanking = {revision: number; ids: string[]};
export class RankingConflict extends Error {}

function validIds(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length <= 2000 && ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 160) && new Set(ids).size === ids.length;
}
export class ProjectRanking {
  constructor(private directory: string) {}
  async read(): Promise<PersonalRanking> {
    let raw: string;
    try { raw = await readFile(join(this.directory, "personal-ranking.json"), "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return {revision: 0, ids: []}; throw e; }
    const value = JSON.parse(raw);
    if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !validIds(value.ids)) throw Error("Saved ranking could not be read.");
    return {revision: value.revision, ids: value.ids};
  }
  async save(input: unknown, known: Set<string>): Promise<PersonalRanking> {
    const value = input as {expectedRevision?: number; ids?: unknown} | null;
    if (!value || !Number.isSafeInteger(value.expectedRevision) || !validIds(value.ids) || value.ids.some(id => !known.has(id))) throw Error("Invalid personal ranking.");
    await mkdir(this.directory, {recursive: true});
    const lock = join(this.directory, "personal-ranking.lock");
    try { await mkdir(lock); } catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new RankingConflict("Ranking busy. Refresh before retrying."); throw e; }
    const temporary = join(this.directory, randomUUID() + ".tmp");
    try {
      const previous = await this.read();
      if (value.expectedRevision !== previous.revision) throw new RankingConflict("Ranking changed. Refresh before retrying.");
      if (JSON.stringify(previous.ids) === JSON.stringify(value.ids)) return previous;
      const next = {revision: previous.revision + 1, ids: value.ids};
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, join(this.directory, "personal-ranking.json"));
      return next;
    } finally { try { await rm(temporary, {force:true}); } finally { await rm(lock, {recursive:true}); } }
  }
}
