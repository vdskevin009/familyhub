import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

export const rankingSections = ["following", "not-following", "none"] as const;
export type RankSection = typeof rankingSections[number];
type Entry = {id:string; since:number};
type Sections = Record<RankSection,Entry[]>;
export type PersonalRanking = {revision:number; ids:string[]; sections?:Sections; sectionRevisions?:Record<RankSection,number>};
type Catalogue = {cards:{listingId:string; followStatus:RankSection}[]; followingHistory:{listingId:string; revision:number; followed:boolean; followStatus?:RankSection}[]};
export type SectionOrder = {ids:string[]; members:string[]; token:string};
export type RankingView = {revision:number; ids:string[]; sections:Record<RankSection,SectionOrder>};

function validSections(value:Sections, ids:string[]) {
  const seen=new Set<string>(), known=new Set(ids);
  return value && Object.keys(value).length===3 && rankingSections.every(section=>
    Array.isArray(value[section]) && value[section].every(entry=>{
      if (!entry || !known.has(entry.id) || seen.has(entry.id) || !Number.isSafeInteger(entry.since) || entry.since<0) return false;
      seen.add(entry.id);
      return true;
    }));
}

// Bind a rank to the decision which put the listing in this section. Repeating the
// same decision leaves the rank intact. Leaving and returning starts a new stay.
function rankingModel(saved:PersonalRanking, catalogue:Catalogue, namespace:string) {
  const stays=new Map<string,{section:RankSection; since:number}>();
  for (const decision of catalogue.followingHistory) {
    const section=decision.followStatus ?? (decision.followed?"following":"not-following");
    if ((stays.get(decision.listingId)?.section ?? "none")!==section)
      stays.set(decision.listingId,{section,since:decision.revision});
  }
  const membership=new Map(catalogue.cards.map(card=>[card.listingId,{section:card.followStatus,since:stays.get(card.listingId)?.since??0}]));
  const sections:Sections={following:[],"not-following":[],none:[]};
  if (saved.sections) {
    for (const section of rankingSections) sections[section]=saved.sections[section].filter(entry=>{
      const current=membership.get(entry.id);
      return current?.section===section && current.since===entry.since;
    });
  } else {
    for (const id of saved.ids) {
      const current=membership.get(id);
      if (current) sections[current.section].push({id,since:current.since});
    }
  }
  const visible=new Set(rankingSections.flatMap(section=>sections[section].map(entry=>entry.id)));
  const view={} as RankingView["sections"];
  for (const section of rankingSections) {
    const members=[...membership.keys()].filter(id=>membership.get(id)!.section===section).sort();
    const ids=sections[section].map(entry=>entry.id);
    const token=createHash("sha256").update(JSON.stringify([namespace,section,saved.sectionRevisions?.[section]??0,ids,members.map(id=>[id,membership.get(id)!.since])])).digest("hex");
    view[section]={ids,members,token};
  }
  return {membership,sections,view:{revision:saved.revision,ids:saved.ids.filter(id=>visible.has(id)),sections:view}};
}
export class RankingConflict extends Error {}

function validIds(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length <= 2000 && ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 160) && new Set(ids).size === ids.length;
}
export class ProjectRanking {
  constructor(private directory: string) {}
  async read(): Promise<PersonalRanking> {
    let files: string[];
    try {
      files = await readdir(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {revision: 0, ids: []};
      throw error;
    }
    let latest = 0;
    for (const name of files) {
      const match = /^personal-ranking-v([1-9]\d*)\.json$/.exec(name);
      if (!match) continue;
      const revision = Number(match[1]);
      if (!Number.isSafeInteger(revision)) throw Error("Saved ranking revision could not be read.");
      latest = Math.max(latest, revision);
    }
    // An existing flat or section-aware snapshot is authoritative until the first versioned save.
    if (latest === 0 && !files.includes("personal-ranking.json")) return {revision: 0, ids: []};
    const name = latest ? `personal-ranking-v${latest}.json` : "personal-ranking.json";
    const value = JSON.parse(await readFile(join(this.directory, name), "utf8"));
    if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
        (latest > 0 && latest !== value.revision) || !validIds(value.ids)) throw Error("Saved ranking could not be read.");
    if (value.sections !== undefined && !validSections(value.sections, value.ids)) throw Error("Saved ranking could not be read.");
    const versions=value.sectionRevisions;
    if (versions!==undefined && (!value.sections || !versions || Object.keys(versions).length!==3 ||
        !rankingSections.every(section=>Number.isSafeInteger(versions[section]) && versions[section]>=0 && versions[section]<=value.revision)))
      throw Error("Saved section revisions could not be read.");
    return {revision:value.revision,ids:value.ids,...(value.sections && {sections:value.sections}),...(versions && {sectionRevisions:versions})};
  }
  async save(input: unknown, known: Set<string>): Promise<PersonalRanking> {
    const value = input as {expectedRevision?: number; ids?: unknown} | null;
    if (!value || !Number.isSafeInteger(value.expectedRevision) || !validIds(value.ids) || value.ids.some(id => !known.has(id))) throw Error("Invalid personal ranking.");
    return this.commit(async previous=>{
      if (previous.sections || value.expectedRevision!==previous.revision) throw new RankingConflict("Ranking changed. Reopen it before saving.");
      return {ids:value.ids as string[]};
    });
  }
  // Freeze a legacy preferred row's old section before a real decision moves it.
  // A replay or an unchanged decision never calls this migration.
  async preserveLegacySections(catalogue:Catalogue,id:string) {
    const current=await this.read();
    if(current.sections || !current.ids.includes(id)) return;
    await this.commit(async saved=>({ids:saved.ids,sections:saved.sections??rankingModel(saved,catalogue,this.directory).sections,sectionRevisions:saved.sectionRevisions}));
  }
  async view(catalogue:Catalogue):Promise<RankingView> {
    return rankingModel(await this.read(),catalogue,this.directory).view;
  }
  async saveSection(input:unknown, catalogue:()=>Promise<Catalogue>) {
    const v=input as {section:RankSection; token:string; ids:unknown};
    if (!v || !rankingSections.includes(v.section) || !validIds(v.ids) || typeof v.token!=="string") throw Error("Invalid section ranking.");
    const requested=v.ids;
    await this.commit(async previous=>{
      const {membership,sections,view}=rankingModel(previous,await catalogue(),this.directory);
      const section=view.sections[v.section];
      if (v.token!==section.token || requested.some(id=>membership.get(id)?.section!==v.section))
        throw new RankingConflict("Listings or ranking changed. Reopen the ranking to review.");
      const old=new Set(section.ids), next=[...requested];
      // Replace only this section's slots. Other sections retain their relative order.
      const active=new Set(view.ids);
      const ids=previous.ids.flatMap(id=>old.has(id)?next.splice(0,1):active.has(id)||!membership.has(id)?[id]:[]).concat(next);
      if (!validIds(ids)) throw Error("Too many ranked listings.");
      sections[v.section]=requested.map(id=>({id,since:membership.get(id)!.since}));
      const sectionRevisions={following:0,"not-following":0,none:0,...previous.sectionRevisions};
      if(JSON.stringify(requested)!==JSON.stringify(section.ids)) sectionRevisions[v.section]=previous.revision+1;
      return {ids,sections,sectionRevisions};
    });
    return this.view(await catalogue());
  }
  private async commit(change:(state:PersonalRanking)=>Promise<Omit<PersonalRanking,"revision">>):Promise<PersonalRanking> {
    await mkdir(this.directory, {recursive: true});
    const temporary = join(this.directory, randomUUID() + ".tmp");
    try {
      const previous = await this.read();
      const proposed=await change(previous);
      if (JSON.stringify(previous.ids)===JSON.stringify(proposed.ids) && JSON.stringify(previous.sections)===JSON.stringify(proposed.sections) && JSON.stringify(previous.sectionRevisions)===JSON.stringify(proposed.sectionRevisions)) return previous;
      if (!Number.isSafeInteger(previous.revision + 1)) throw Error("Ranking revision limit reached.");
      const next={revision:previous.revision+1,...proposed};
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); } finally { await handle.close(); }
      // Publishing a complete file under a new name gives competing writers one winner.
      try {
        await link(temporary, join(this.directory, `personal-ranking-v${next.revision}.json`));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new RankingConflict("Ranking changed. Reopen it before saving.");
        throw Error("The private ranking could not be saved on this filesystem.");
      }
      return next;
    } finally {
      await rm(temporary, {force:true});
    }
  }
}
