import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProjectRanking } from "../apps/worker/dist/project-ranking.js";

const known=new Set(["sample-a","sample-b","sample-c"]);
const catalogue = {
  cards: ["a","b","c","d","e","f"].map((listingId, i) => ({
    listingId, followStatus: ["following","not-following","none"][i % 3]
  })),
  followingHistory: [
    {listingId:"a", revision:3, followed:true},
    {listingId:"b", revision:4, followed:false}
  ]
};

if (process.argv[2] === "section-writer") {
  const [, , , directory, phase, section, token, ids] = process.argv;
  // Pause only this child at the real filesystem publication boundary.
  const link = fs.link;
  const checkpoint = async () => {
    const resume = once(process, "message");
    process.send(phase);
    await resume;
  };
  fs.link = async (...args) => {
    if (phase === "prepared") await checkpoint();
    const result = await link(...args);
    if (phase === "published") await checkpoint();
    return result;
  };
  syncBuiltinESMExports();
  try {
    const store = new ProjectRanking(directory);
    await store.saveSection({section, token, ids:JSON.parse(ids)}, async () => catalogue);
    process.send("saved");
  } catch (error) {
    if (error.constructor.name !== "RankingConflict") throw error;
    process.send("conflict");
  } finally { process.disconnect(); }
} else if (process.argv[2]==="writer") {
  const store=new ProjectRanking(process.argv[3]);
  const read=store.read.bind(store);
  store.read=async()=>{
    const current=await read();
    process.send("read");
    await once(process,"message");
    return current;
  };
  try {
    await store.save({expectedRevision:Number(process.argv[5]),ids:[process.argv[4]]},known);
    process.send("saved");
  } catch(e) {
    if(e.constructor.name!=="RankingConflict")throw e;
    process.send("conflict");
  } finally {process.disconnect();}
} else {
  test("a killed editor preserves saved ranks and allows the next edit after restart", {timeout:20000}, async t=>{
    const directory=await mkdtemp(join(tmpdir(),"fh-ranking-restart-"));
    const children=[];
    t.after(async()=>{
      await Promise.all(children.filter(child=>child.exitCode===null && child.signalCode===null).map(async child=>{const exit=once(child,"exit");child.kill("SIGKILL");await exit;}));
      await rm(directory,{recursive:true,force:true});
    });
    const original=new ProjectRanking(directory);
    await original.save({expectedRevision:0,ids:["sample-a","sample-b"]},known);
    function start(id,revision=1) {
      const child=fork(new URL(import.meta.url),["writer",directory,id,String(revision)],{execArgv:[],stdio:["ignore","ignore","inherit","ipc"]});
      children.push(child);
      return child;
    }
    const interrupted=start("sample-a");
    assert.equal((await once(interrupted,"message"))[0],"read");
    const exited=once(interrupted,"exit");
    interrupted.kill("SIGKILL");await exited;
    const restarted=new ProjectRanking(directory);
    assert.deepEqual(await restarted.read(),{revision:1,ids:["sample-a","sample-b"]});
    // A fresh process must be able to edit without deleting another writer's lock.
    const saved=await restarted.save({expectedRevision:1,ids:["sample-b"]},known);
    assert.deepEqual(saved,{revision:2,ids:["sample-b"]});
    const first=start("sample-a",2), second=start("sample-c",2);
    const reads=await Promise.all([once(first,"message"),once(second,"message")]);
    assert.deepEqual(reads.map(messages=>messages[0]),["read","read"]);
    const results=Promise.all([once(first,"message"),once(second,"message")]);
    first.send("publish");second.send("publish");
    const outcomes=(await results).map(messages=>messages[0]);
    assert.deepEqual([...outcomes].sort(),["conflict","saved"]);
    const expected=outcomes[0]==="saved"?"sample-a":"sample-c";
    assert.deepEqual(await restarted.read(),{revision:3,ids:[expected]});
  });
  test("an existing snapshot and stranded legacy lock survive migration intact",async t=>{
    const dir=await mkdtemp(join(tmpdir(),"fh-ranking-migration-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const old=JSON.stringify({revision:7,ids:["sample-b","sample-a"]});
    const file=join(dir,"personal-ranking.json");
    await writeFile(file,old);
    await mkdir(join(dir,"personal-ranking.lock"));
    await writeFile(join(dir,"interrupted.tmp"),"{");
    const store=new ProjectRanking(dir);
    assert.deepEqual(await store.read(),JSON.parse(old));
    await store.save({expectedRevision:7,ids:["sample-a"]},known);
    assert.deepEqual(await store.read(),{revision:8,ids:["sample-a"]});
    assert.equal(await readFile(file,"utf8"),old);
    // A damaged committed snapshot must not silently restore an older order.
    await writeFile(join(dir,"personal-ranking-v8.json"),"{");
    await assert.rejects(store.read());
  });
  test("a first decision freezes a legacy flat ranking without rewriting the rollback snapshot", async t => {
    const dir = await mkdtemp(join(tmpdir(), "fh-ranking-first-decision-"));
    t.after(() => rm(dir, {recursive:true, force:true}));
    const legacy = JSON.stringify({revision:7, ids:["b","d","a","c"]});
    const file = join(dir, "personal-ranking.json");
    await writeFile(file, legacy);
    const store = new ProjectRanking(dir);
    await store.preserveLegacySections(catalogue, "f");
    assert.deepEqual(await readdir(dir), ["personal-ranking.json"]);
    const before = await store.view(catalogue);
    await store.preserveLegacySections(catalogue, "a");
    const reopened = new ProjectRanking(dir);
    assert.equal((await reopened.read()).revision, 8);
    assert.deepEqual((await reopened.view(catalogue)).sections, before.sections);
    assert.deepEqual((await reopened.read()).sections.following, [{id:"d",since:0},{id:"a",since:3}]);
    await reopened.preserveLegacySections(catalogue, "a");
    assert.equal((await reopened.read()).revision, 8);
    assert.equal(await readFile(file, "utf8"), legacy);
  });

  test("section saves survive a killed publisher and preserve unrelated concurrent edits", {timeout:45000}, async t => {
    const dir = await mkdtemp(join(tmpdir(), "fh-ranking-section-restart-"));
    const children = [];
    async function stop(child) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    t.after(async () => {
      await Promise.all(children.map(stop));
      await rm(dir, {recursive:true, force:true});
    });
    const initial = {
      revision:7, ids:["a","b","c","d","e","f"],
      sections:{
        following:[{id:"a",since:3},{id:"d",since:0}],
        "not-following":[{id:"b",since:4},{id:"e",since:0}],
        none:[{id:"c",since:0},{id:"f",since:0}]
      },
      sectionRevisions:{following:5, "not-following":6, none:7}
    };
    const legacy = JSON.stringify(initial);
    const file = join(dir, "personal-ranking.json");
    await writeFile(file, legacy);
    await mkdir(join(dir, "personal-ranking.lock"));
    const store = new ProjectRanking(dir);
    const before = await store.view(catalogue);
    async function start(phase, section, token, ids) {
      const child = fork(new URL(import.meta.url), ["section-writer",dir,phase,section,token,JSON.stringify(ids)],
        {execArgv:[], stdio:["ignore","ignore","inherit","ipc"]});
      children.push(child);
      assert.equal((await once(child,"message"))[0], phase);
      return child;
    }
    const following = ["d","a"];
    const interrupted = await start("prepared","following",before.sections.following.token,following);
    await stop(interrupted);
    assert.deepEqual(await store.read(), initial);
    const published = await start("published","following",before.sections.following.token,following);
    await stop(published);
    const reopened = new ProjectRanking(dir);
    const committed = await reopened.view(catalogue);
    assert.equal(committed.revision, 8);
    assert.deepEqual(committed.sections.following.ids, following);
    assert.deepEqual(committed.sections.none, before.sections.none);
    assert.deepEqual(committed.sections["not-following"], before.sections["not-following"]);
    await assert.rejects(reopened.saveSection({section:"following",token:before.sections.following.token,ids:["a","d"]},
      async () => catalogue), /changed/);

    const edits = [
      {section:"none",token:before.sections.none.token,ids:["f","c"]},
      {section:"not-following",token:before.sections["not-following"].token,ids:["e","b"]}
    ];
    const writers = await Promise.all(edits.map(edit => start("prepared",edit.section,edit.token,edit.ids)));
    const outcomes = Promise.all(writers.map(child => once(child,"message")));
    for (const writer of writers) writer.send("publish");
    const responses = (await outcomes).map(([result]) => result);
    assert.deepEqual(responses.slice().sort(), ["conflict","saved"]);
    assert.equal((await reopened.read()).revision, 9);
    const retry = edits[responses.indexOf("conflict")];
    const final = await reopened.saveSection(retry, async () => catalogue);
    assert.equal(final.revision, 10);
    assert.deepEqual(final.sections.following, committed.sections.following);
    for (const edit of edits) assert.deepEqual(final.sections[edit.section].ids, edit.ids);
    const stored = await reopened.read();
    assert.deepEqual(stored.sections.following, [{id:"d",since:0},{id:"a",since:3}]);
    assert.deepEqual(stored.sections["not-following"], [{id:"e",since:0},{id:"b",since:4}]);
    assert.equal(stored.sectionRevisions.following, 8);
    await assert.rejects(reopened.save({expectedRevision:10,ids:["a"]},new Set(initial.ids)), /changed/);
    const same = await reopened.saveSection({...retry,token:final.sections[retry.section].token},async () => catalogue);
    assert.equal(same.revision, 10);
    assert.deepEqual(await reopened.read(), stored);
    assert.equal(await readFile(file,"utf8"), legacy);
    assert.ok((await readdir(dir)).includes("personal-ranking.lock"));
    const latest = join(dir, "personal-ranking-v10.json");
    await writeFile(latest, JSON.stringify({...stored,revision:9}));
    await assert.rejects(reopened.read(), /could not be read/);
    await writeFile(latest, JSON.stringify({...stored,sectionRevisions:{...stored.sectionRevisions,following:11}}));
    await assert.rejects(reopened.read(), /section revisions/);
  });

}
