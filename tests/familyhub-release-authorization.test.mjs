import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src=readFileSync(".github/workflows/publish-approved.yml","utf8");
const inline=src.match(/script: \|\r?\n((?: {12}[^\r\n]*\r?\n)+)/)[1].replace(/^ {12}/gm,"");
const runScript=new (Object.getPrototypeOf(async function(){}).constructor)("context","github","core",inline);
const sha="a".repeat(40), digest="sha256:"+"b".repeat(64);
const fixtures=()=>({
 signal:{head_sha:sha,head_branch:"familyhub-release/123-1-"+sha},
 run:{workflow_id:356683443,repository:{id:1},head_repository:{id:1},head_branch:"main",head_sha:sha,event:"push",conclusion:"success",run_attempt:1},
 main:{object:{sha}}, artifacts:[{name:"tested-build-123-1",digest,expired:false}],
});
const exercise=async(f)=>{
 const out={};
 const github={rest:{git:{getRef:async()=>({data:f.main})},actions:{
   getWorkflowRun:async(input)=>{assert.equal(input.run_id,123);return {data:f.run}},
 }},request:async(method,input)=>{assert.equal(method,"GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts");assert.equal(input.run_id,123);return {data:{artifacts:f.artifacts}}}};
 await runScript({payload:{workflow_run:f.signal,repository:{id:1}},repo:{owner:"o",repo:"r"}},github,{setOutput:(key,v)=>{out[key]=v}});
 return out;
};
test("approval resolves the exact artifact from successful current main",async()=>{
 assert.deepEqual(await exercise(fixtures()),{sha,run:"123",artifact_name:"tested-build-123-1",publish:"true"});
});
test("verification-only approval does not publish",async()=>{
 const f=fixtures(); f.signal.head_branch=f.signal.head_branch.replace("familyhub-release/","familyhub-release-check/");
 assert.equal((await exercise(f)).publish,"false");
});
for(const [scenario,mutate] of [
 ["new commit",f=>f.main.object.sha="c".repeat(40)],
 ["incorrect reference",f=>f.signal.head_sha="c".repeat(40)],
 ["different run commit",f=>f.run.head_sha="c".repeat(40)],
 ["failed tests",f=>f.run.conclusion="failure"],
 ["pull request run",f=>f.run.event="pull_request"],
 ["untrusted workflow",f=>f.run.workflow_id=2],
 ["different repository",f=>f.run.head_repository.id=2],
 ["different run attempt",f=>f.run.run_attempt=2],
 ["expired package",f=>f.artifacts[0].expired=true],
 ["missing digest",f=>delete f.artifacts[0].digest],
 ["ambiguous package",f=>f.artifacts.push({...f.artifacts[0]})],
 ["malformed authorization branch",f=>f.signal.head_branch="familyhub-release/123"],
]){
 test("rejects "+scenario,async()=>{const f=fixtures();mutate(f);await assert.rejects(exercise(f));});
}
test("approval workflow cannot publish with a verification-only result",()=>{
 assert.match(src,/if: needs\.prepare\.outputs\.publish == 'true'/);
 assert.match(src,/github\.event\.workflow_run\.actor\.id == 21633145/);
 assert.match(src,/github\.event\.workflow_run\.event == 'create'/);
 assert.match(src,/main\.object\.sha !== process\.env\.APPROVED_SHA/);
 assert.doesNotMatch(src,/actions\/checkout/);
 assert.doesNotMatch(readFileSync(".github/workflows/ci.yml","utf8"),/actions\/deploy-pages/);
});