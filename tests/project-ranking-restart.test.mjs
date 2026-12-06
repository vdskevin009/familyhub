import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProjectRanking } from "../apps/worker/dist/project-ranking.js";

const known=new Set(["sample-a","sample-b"]);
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
    await store.save({expectedRevision:1,ids:[process.argv[4]]},known);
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
    function start(id) {
      const child=fork(new URL(import.meta.url),["writer",directory,id],{execArgv:[],stdio:["ignore","ignore","inherit","ipc"]});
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
  });
}
