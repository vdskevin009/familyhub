/** Synthetic read-only browser test; never reaches the installed worker or external websites. */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, join, relative, extname } from "node:path";
import { once } from "node:events";
const make=(id,total,sourceType,date,reference="")=>({id,revision:"1",status:"saved",reviewedAt:sourceType==="final-receipt"?date:null,extraction:"complete",createdAt:date+"T12:00:00Z",duplicateOf:null,sources:[],receipt:{store:"PC Express",sourceType,currency:"CAD",date,reference,total,delivery:null,service:null,tip:null,tax:null,discount:null,items:[],warnings:[]}});
const records=[make("a",112,"confirmation","2026-10-24","123456789012345"),make("b",112,"confirmation","2026-10-24","123456789012345"),make("c",90,"final-receipt","2026-11-01"),make("older",20,"final-receipt","2025-09-01")];
const plan={schema:1,revision:"",area:"",areaConfirmed:false,currency:"CAD",tipPerOrder:0,items:[],retailers:[],prices:[]};
let writes=0,fail=false,browser;const errors=[],external=[];
const api=createServer((req,res)=>{res.setHeader("Access-Control-Allow-Origin",req.headers.origin||"*");res.setHeader("Access-Control-Allow-Headers","content-type,x-familyhub-key");if(req.method==="OPTIONS")return res.end();if(req.method!=="GET")writes++;res.setHeader("Content-Type","application/json");if(fail){res.writeHead(503);return res.end('{}');}res.end(JSON.stringify(req.url==="/groceries"?{records}:req.url==="/groceries/planning"?plan:{}));});
const root=resolve("apps/web/dist"),directory=resolve("artifacts/grocery-monthly");
const site=createServer(async(req,res)=>{const path=new URL(req.url,"http://localhost").pathname.replace(/^\/familyhub/,""),file=resolve(root,"."+(path||"/index.html"));if(relative(root,file).startsWith("..")){res.writeHead(403);return res.end();}try{const target=path.endsWith("/")?join(file,"index.html"):file;res.setHeader("Content-Type",({".html":"text/html",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml"})[extname(target)]||"application/octet-stream");res.end(await readFile(target));}catch{res.writeHead(404);res.end();}});
try{
 api.listen(0,"127.0.0.1");site.listen(0,"127.0.0.1");await Promise.all([once(api,"listening"),once(site,"listening")]);await mkdir(directory,{recursive:true});
 const endpoint=`http://127.0.0.1:${api.address().port}`,base=`http://127.0.0.1:${site.address().port}/familyhub/?view=groceries&tab=catalogue`;
 browser=await chromium.launch({headless:true,channel:process.env.FAMILYHUB_TEST_BROWSER_CHANNEL||(process.platform==="win32"?"msedge":undefined)});
 for(const width of [320,390,768,1280]){
 const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",locale:"fr-CA",serviceWorkers:"block"});
 await context.route("**/*",route=>{if(new URL(route.request().url()).hostname!=="127.0.0.1"){external.push(route.request().url());return route.abort();}return route.continue();});
 await context.addInitScript(({endpoint})=>localStorage.setItem("familyhub.worker.v1",JSON.stringify({Endpoint:endpoint,ApiKey:"synthetic"})),{endpoint});
 const page=await context.newPage();page.setDefaultTimeout(10000);page.on("pageerror",e=>errors.push(e.message));await page.goto(base);
 const chart=page.getByRole("region",{name:"Monthly PC Express spending",exact:true});await chart.getByText(/112\.00/).first().waitFor();
 assert.equal(new URL(page.url()).searchParams.get("tab"),"tickets");assert.equal(await page.getByRole("button",{name:"Catalogue",exact:true}).count(),0);assert.equal(await page.getByRole("button",{name:"Cheaper elsewhere",exact:true}).count(),0);
 assert.equal(await page.getByRole("button",{name:"Purchases",exact:true}).count(),1);
 await chart.getByText("Monthly amounts and orders · CAD",{exact:true}).click();await chart.getByText(/112\.00.*estimated · 1 order/).waitFor();await chart.getByText(/90\.00.* paid · 1 receipt/).waitFor();
 await chart.getByText("Coverage and method",{exact:true}).click();await chart.getByText(/1 additional source\(s\)/).waitFor();await chart.getByText(/has not been verified/).waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.evaluate(()=>document.activeElement?.blur());await page.screenshot({path:join(directory,`monthly-${width}.png`),fullPage:true});
 await chart.getByLabel("Year",{exact:true}).selectOption("2025");await chart.getByText(/20\.00/).first().waitFor();await chart.getByLabel("Year",{exact:true}).selectOption("2026");
 await chart.getByRole("button",{name:/October 2026.*no verified/}).click(); await chart.getByText("No verified total",{exact:true}).waitFor();
 await chart.getByRole("button",{name:/November 2026.*paid/}).click(); const receipt=chart.getByRole("button",{name:/2026-11-01.*PC Express/}); await receipt.click(); await page.getByRole("dialog").getByText("Total paid",{exact:true}).waitFor(); await page.keyboard.press("Escape"); await page.getByRole("dialog").waitFor({state:"hidden"}); await page.waitForFunction(el => document.activeElement === el, await receipt.elementHandle());
 const graph=chart.getByRole("region",{name:/Monthly chart/});await graph.focus();assert.equal(await graph.evaluate(el=>document.activeElement===el),true);
 fail=true;await page.reload();await page.getByText(/This device shows cached history/).waitFor();await chart.getByText(/Cached data/).waitFor();fail=false;
 for (const oldTab of ["target", "needs", "compare"]) { await page.goto(base.replace("tab=catalogue", "tab=" + oldTab)); await chart.getByText(/112\.00/).first().waitFor(); assert.equal(new URL(page.url()).searchParams.get("tab"), "tickets"); assert.equal(await page.getByRole("button", { name: "Catalogue", exact: true }).count(), 0); }
 await context.close();console.log(`PASS monthly chart, dedup, paid/estimate separation, coverage, year control, removed tabs, cache and no overflow at ${width}px`);
 }
 assert.equal(writes,0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
}finally{await browser?.close();await Promise.all([new Promise(r=>api.close(r)),new Promise(r=>site.close(r))]);}
