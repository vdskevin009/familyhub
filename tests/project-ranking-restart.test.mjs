import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProjectRanking } from "../apps/worker/dist/project-ranking.js";

const known=new Set(["sample-a","sample-b","sample-c"]);
if (process.argv[2]==="writer") {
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
}
