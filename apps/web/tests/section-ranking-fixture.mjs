import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Only generated listings and a disposable paired worker. Browser ranking requests
// travel through the production HTTP handler, file store and independent readback.
export async function rankingFixture(kind,cards) {
  const directory=await mkdtemp(join(tmpdir(),"familyhub-rank-browser-"));
  const key="fictional-browser-pairing-key";
  await writeFile(join(directory,"pairing-key.txt"),key);
  const reserve=createServer().listen(0,"127.0.0.1");await once(reserve,"listening");
  const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const child=spawn(process.execPath,["apps/worker/dist/index.js"],{env:{...process.env,FAMILYHUB_WORKER_DATA:directory,
    FAMILYHUB_WORKER_HOST:"127.0.0.1",FAMILYHUB_WORKER_PORT:String(port)},stdio:"ignore"});
  const root="http://127.0.0.1:"+port+"/"+kind+"-project";
  async function request(path,input) {
    return fetch(root+path,{headers:{"x-familyhub-key":key,"Content-Type":"application/json"},
      method:input?"POST":"GET",body:input?JSON.stringify(input):undefined,signal:AbortSignal.timeout(5000)});
  }
  async function close() {
    if(child.exitCode===null && child.signalCode===null){const exit=once(child,"exit");child.kill();await exit;}
    await rm(directory,{recursive:true,force:true});
  }
  try {
    let ready=false;
    for(let n=0;n<100 && !ready;n++){
      try {ready=(await request("")).ok;} catch {}
      if(!ready)await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(ready,"temporary worker is ready");
    for(const card of cards)assert.equal((await request("/observations",card)).status,200);
  } catch(error){await close();throw error;}
  const control={hold:null,fail:false,lastPost:null};
  return {request,close,control,async route(route){
    const post=route.request().method()==="POST";
    if(post && control.hold)await control.hold;
    if(post && control.fail)return route.fulfill({status:503,json:{error:"Synthetic outage"}});
    const result=await request(new URL(route.request().url()).pathname.slice(("/"+kind+"-project").length),
      post?route.request().postDataJSON():undefined);
    const body=await result.text();
    if(post) control.lastPost={status:result.status,error:result.ok?null:JSON.parse(body).error,kind};
    return route.fulfill({status:result.status,contentType:"application/json",body});
  }};
}

export async function exerciseRanking(page,context,width,kind,worker) {
  const open=page.getByRole("button",{name:kind==="property"?"Edit personal ranking":"Personal ranking",exact:true});
  const editor=page.getByRole("dialog",{name:"Personal ranking"}), rows=editor.locator(".rank-rows li");
  const order=async()=>{
    await editor.waitFor();
    await rows.first().waitFor();
    return rows.evaluateAll(elements=>elements.map(el=>el.dataset.rankId));
  };
  const saved=async()=>(await (await worker.request("/personal-ranking/sections")).json()).sections.none.ids;
  await open.click();
  try {
    await editor.waitFor({timeout:8000});
  } catch(error) {
    const alerts=await page.getByRole("alert").allTextContents();
    const result=await worker.request("/personal-ranking/sections");
    throw Error("Synthetic editor did not open: "+JSON.stringify({alerts,http:result.status,groups:await result.json()}),{cause:error});
  }
  assert.equal(await editor.getByRole("combobox",{name:"Section",exact:true}).inputValue(),"none");
  assert.deepEqual(await order(),["a","b"]);
  await editor.getByRole("button",{name:/Move up .* b$/}).press("Enter");
  const movedButton=editor.getByRole("button",{name:/Move up .* b$/});
  assert.ok(await movedButton.evaluate(button=>document.activeElement===button));
  await editor.getByRole("button",{name:"Cancel",exact:true}).click();
  await editor.waitFor({state:"hidden"});
  await page.waitForFunction(id=>document.activeElement?.id===id,"rank-opener-"+kind);
  assert.deepEqual(await saved(),[]);
  await open.click();
  await editor.waitFor();
  await editor.evaluate(async el=>{await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})));});
  const handle=rows.nth(1).locator(".rank-handle");
  await handle.scrollIntoViewIfNeeded();
  const from=await handle.boundingBox();
  const to=await rows.first().boundingBox();
  const x=from.x+from.width/2,y=from.y+from.height/2,end=to.y+to.height/2;
  await mkdir("output/playwright/section-ranking",{recursive:true});
  if(width<500) {
    const cdp=await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y:end}]});
    await editor.locator('[data-rank-id="b"][data-lifted]').waitFor();
    await page.waitForFunction(()=>document.querySelector(".rank-rows li").style.transform.includes("translateY"));
    if(await page.evaluate(()=>matchMedia("(prefers-reduced-motion: reduce)").matches))
      assert.equal(await rows.first().evaluate(el=>getComputedStyle(el).transitionDuration),"0s");
    if(width===390)await page.screenshot({path:"output/playwright/section-ranking/"+kind+"-drag-390.png"});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await cdp.detach();
  } else {
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,end,{steps:5});
    await editor.locator("[data-lifted]").waitFor();await page.mouse.up();
  }
  await page.waitForFunction(()=>document.querySelector(".rank-rows li")?.dataset.rankId==="b");
  assert.deepEqual(await order(),["b","a"]);
  await editor.screenshot({path:"output/playwright/section-ranking/"+kind+"-"+width+".png"});
  worker.control.fail=true;
  await editor.getByRole("button",{name:"Save ranking"}).click();
  await editor.waitFor({state:"hidden"});
  assert.deepEqual(await saved(),[]);
  worker.control.fail=false;
  await open.click();await editor.getByRole("button",{name:/Move up .* b$/}).press("Enter");
  let release;worker.control.hold=new Promise(resolve=>{release=resolve;});
  try{
    await editor.getByRole("button",{name:"Save ranking"}).click();
    assert.ok(await editor.getByRole("button",{name:"Saving…"}).isDisabled());
    assert.deepEqual(await saved(),[]);
  } finally {worker.control.hold=null;release();}
  await editor.waitFor({state:"hidden"});assert.deepEqual(await saved(),["b","a"],JSON.stringify({post:worker.control.lastPost,alerts:await page.getByRole("alert").allTextContents()}));
  await open.click();assert.deepEqual(await order(),["b","a"]);
  // Another ordinary client saves after this dialog opened.
  const snapshot=await (await worker.request("/personal-ranking/sections")).json();
  assert.ok((await worker.request("/personal-ranking/sections",{section:"none",token:snapshot.sections.none.token,ids:["a","b"]})).ok);
  await editor.getByRole("button",{name:/Move up .* a$/}).press("Enter");
  await editor.getByRole("button",{name:"Save ranking"}).click();await editor.waitFor({state:"hidden"});
  await page.getByRole("alert").filter({hasText:"Listings or ranking changed"}).waitFor();
  assert.deepEqual(await saved(),["a","b"]);
  await open.click();await editor.getByRole("button",{name:/Move up .* b$/}).press("Enter");
  await editor.getByRole("button",{name:"Save ranking"}).click();await editor.waitFor({state:"hidden"});
  await open.click();assert.deepEqual(await order(),["b","a"]);
  await editor.getByLabel("Section",{exact:true}).selectOption("not-following");
  await editor.getByText("No listings in this section.").waitFor();
  await editor.getByRole("button",{name:"Cancel",exact:true}).click();
}

export async function checkPopulatedSections(page,kind,worker,example) {
  // Switch the synthetic catalogue read to the same disposable worker as its ranks.
  const path="https://synthetic-worker.invalid/"+kind+"-project";
  await page.route(path,async route=>{
    const response=await worker.request("");
    await route.fulfill({status:response.status,contentType:"application/json",body:await response.text()});
  });
  const snapshot=await (await worker.request("")).json();
  let revision=snapshot.followingRevision;
  for(const [id,followed] of [["rank-c",true],["rank-d",true],["rank-e",false],["rank-f",false]]) {
    const record={...example,id,listingId:id,[kind==="property"?"address":"title"]:"Synthetic "+id};
    assert.ok((await worker.request("/observations",record)).ok);
    assert.ok((await worker.request("/following",{requestId:"rank-test-"+id,listingId:id,followed,expectedRevision:revision++})).ok);
  }
  for(let i=0;i<18;i++){
    const id="scroll-"+i;
    assert.ok((await worker.request("/observations",{...example,id,listingId:id,[kind==="property"?"address":"title"]:"Synthetic "+id})).ok);
  }
  await page.goto(page.url().split("?")[0]+"?view="+(kind==="property"?"property":"vehicle"));
  if(kind==="property")await page.getByText("Sort",{exact:true}).click();
  const opener=page.getByRole("button",{name:kind==="property"?"Edit personal ranking":"Personal ranking",exact:true});
  await opener.click();
  const dialog=page.getByRole("dialog",{name:"Personal ranking"}),selector=dialog.getByRole("combobox",{name:"Section"});
  for(const [section,id] of [["following","rank-d"],["not-following","rank-f"]]){
    await selector.selectOption(section);
    await dialog.getByRole("button",{name:"Move up Synthetic "+id,exact:true}).press("Enter");
    await dialog.getByRole("button",{name:"Save ranking"}).click();await dialog.waitFor({state:"hidden"});
    await opener.click();await selector.selectOption(section);
    assert.ok(await dialog.locator('[data-rank-id="'+id+'"] [aria-pressed=true]').count());
  }
  await selector.selectOption("none");
  const beforeScroll=await (await worker.request("/personal-ranking/sections")).json();
  const area=await dialog.boundingBox(),cdp=await page.context().newCDPSession(page);
  const x=area.x+area.width*.35,y=area.y+area.height*.72;
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
  for(let step=1;step<=5;step++)
    await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y:y-step*42}]});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});await cdp.detach();
  await page.waitForFunction(()=>document.querySelector("dialog[open]").scrollTop>0);
  assert.equal(await dialog.locator("[data-lifted]").count(),0);
  const final=await (await worker.request("/personal-ranking/sections")).json();
  assert.deepEqual(final,beforeScroll);
  assert.ok(final.sections.following.ids.indexOf("rank-d")<final.sections.following.ids.indexOf("rank-c"));
  assert.ok(final.sections["not-following"].ids.indexOf("rank-f")<final.sections["not-following"].ids.indexOf("rank-e"));
  await dialog.getByRole("button",{name:"Cancel"}).click();
}
