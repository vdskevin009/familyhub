/** Built PWA acceptance. Synthetic records and mocked worker only. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { once } from 'node:events';
const root=resolve('apps/web/dist'), output=resolve('output/playwright');
await mkdir(output,{recursive:true});
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname, file=resolve(root,'.'+path.replace(/^\/familyhub/,''));
 if(file!==root&&!file.startsWith(root+sep)){res.writeHead(403);res.end();return;}
 try{const data=await readFile(file===root||path.endsWith('/')?join(root,'index.html'):file);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml'})[extname(file)]||'text/html');res.end(data)}catch{res.writeHead(404);res.end()}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}/familyhub/?view=reimbursements`;

const { tmpdir } = await import('node:os');
const dir=await mkdtemp(join(tmpdir(),'familyhub-pair-browser-'));
process.env.FAMILYHUB_WORKER_DATA=dir;
const api=await import('../../worker/dist/invoices.js');
const common={AccountLabel:'Synthetic portal',AccountEmail:'',SourceMessageId:'portal',ThreadId:'portal',InternetMessageId:'',Sender:'Insurer',Subject:'Claim',ReceivedAt:'2026-08-15T12:00:00Z',Category:0,Status:0,Currency:'CAD',Notes:'',Attachments:[],WorkerManaged:true,ReimbursementEligibility:'unknown',ClassificationSource:'rules',AmountSource:'email-text',HasUnsubscribe:false,AttentionLevel:'none',AttentionReason:'',Reasons:[],Member:'Kevin',ServiceDate:'2026-08-14',BilledAmount:140,Confidence:99,NeedsReview:false,DocumentRole:'insurer-statement',DocumentType:'claim'};
const rows=['Scaling, Two units','Root Planing, Two units'].flatMap((label,i)=>[
 {...common,Id:`dj-${i}`,Fingerprint:`dj-${i}`,Provider:'Desjardins',ClaimedService:i?'APLAN. DE RACINES':'DÉTARTRAGE DEUX UNITÉS',Insurer:'desjardins',StructuredSource:'desjardins-portal',ReimbursedAmount:112,DetectedAmount:112},
 {...common,Id:`bc-${i}`,Fingerprint:`bc-${i}`,Provider:'Blue Cross',ClaimedService:label,Insurer:'blue-cross',StructuredSource:'blue-cross-portal',ReimbursedAmount:28,DetectedAmount:28}
]);
async function setWorkflowFilter(page, name) {
  await page.getByRole('button', {name:/^Filters/}).first().click();
  const dialog = page.getByRole('dialog', {name:'Filter claims'});
  await dialog.getByRole('button',{name}).click();
  await dialog.getByRole('button',{name:/^Show \d+ claims$/}).click();
}
async function openCoverageDetails(page, expectedSummary = /Blue Cross: matches to review/) {
 const coverage=page.getByRole('region',{name:'Insurer collection coverage'});
 const details=coverage.locator(':scope > details'),summary=details.locator(':scope > summary');
 await summary.getByText(/\d+ sources? to review/).waitFor();
 await summary.getByText(expectedSummary).waitFor();
 assert.equal(await details.getAttribute('open'),null,'Coverage starts compact without hiding the warning');
 assert.match(await summary.innerText(),/Blue Cross/,'The compact warning identifies the affected provider');
 assert.match(await summary.innerText(),expectedSummary,'The compact caption identifies the actual source state before opening detail');
 assert.doesNotMatch(await summary.innerText(),/data may be incomplete/,'A completed review must not inherit a blanket incomplete caption');
 assert.equal(await coverage.getByRole('button',{name:'Review Sources',exact:true}).isVisible(),true,'The source action remains immediately available');
 await summary.click();
 assert.notEqual(await details.getAttribute('open'),null,'Native disclosure opens the full coverage evidence');
 return coverage;
}
let browser;
try {
 browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':undefined});
 for(const width of [320,390,1440]) {
  await writeFile(join(dir,'invoices.json'),JSON.stringify({items:rows,accounts:{}}));await api.initializeInvoices();
  const context=await browser.newContext({viewport:{width,height:1000},serviceWorkers:'block'}),page=await context.newPage(),posts=[],errors=[];
  let blueCrossSyncStatus={state:'idle',lastSuccess:new Date().toISOString(),latestResult:{status:'success',applied:false,complete:true,autoImported:0,ambiguous:1,errors:0,pendingNew:0,pendingChanged:0}};
  let invoiceStatus={error:'Some accounts are incomplete.',lastSuccess:'2026-08-01T12:00:00Z',progress:{'synthetic@example.test':{error:'Gmail authorization expired or was rejected. Reconnect this account on the PC.'}}};
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('familyhub.worker.v1',JSON.stringify({Endpoint:'https://synthetic-worker.invalid',ApiKey:'synthetic-key'})));
  await page.route('https://synthetic-worker.invalid/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   const reply=body=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body),headers:{'Access-Control-Allow-Origin':'*'}});
   if(req.method()==='OPTIONS')return reply({});
   if(path==='/health')return reply({status:'ok',version:'2.26.19'});
   if(path==='/invoices')return reply({...await api.invoiceSnapshot(),...invoiceStatus});
   if(path==='/bluecross/status')return reply(blueCrossSyncStatus);
   if(req.method()==='POST'){
    const body=req.postDataJSON();posts.push({path,body});
    assert.equal(path,'/invoices/workflow/status');
    await api.setReimbursementWorkflowStatus(body.expenseId,body.status);return reply({status:'saved'});
   }
   return reply({state:'idle',accounts:[]});
  });
  await page.goto(base);
  await page.getByText(/Gmail sign-in required on the PC/).waitFor();
  await page.getByRole('button',{name:/^To reconcile/}).waitFor();
  await page.getByText(/estimate, not guaranteed/).waitFor();
  assert.ok((await page.locator('html').getAttribute('lang')).startsWith('en'));

  await page.getByRole('region',{name:'Insurer collection coverage'}).getByText(/Blue Cross: matches to review/).waitFor();
  await page.screenshot({path:join(output,`claims-coverage-compact-${width}.png`),fullPage:true});
  const coverage=await openCoverageDetails(page);
  await coverage.getByText(/Collection complete; 1 insurer record needs review before matching/).waitFor();
  assert.equal(await page.getByText(/Collection incomplete\. Recent payments may be missing/).count(),0);
  await page.locator('.reimbursement-totals > summary').click();
  assert.equal(await page.getByRole('link',{name:'Desjardins history',exact:true}).isVisible(),true);
  assert.equal(await page.getByRole('link',{name:'Blue Cross history',exact:true}).isVisible(),true);
  assert.equal(await page.getByRole('link',{name:'Desjardins history',exact:true}).getAttribute('href'),'?view=desjardins');
  assert.equal(await page.getByRole('link',{name:'Blue Cross history',exact:true}).getAttribute('href'),'?view=blue-cross');
  await page.getByText(/Potential to recover is the outstanding balance, not payment history/).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:join(output,`claims-coverage-${width}.png`),fullPage:true});
  await setWorkflowFilter(page,/^Closed 2$/);
  await page.getByRole('button',{name:'Details: Scaling, Two units',exact:true}).waitFor();
  await page.getByRole('button',{name:'Details: Root Planing, Two units',exact:true}).waitFor();
  assert.equal(await page.locator('.expense-card').count(),2);
  const scaling=page.locator('.expense-card').filter({has:page.getByRole('button',{name:'Details: Scaling, Two units',exact:true})});
  const openScaling = async () => {
    await scaling.getByRole('button', {name:'Details: Scaling, Two units',exact:true}).click();
    const dialog = page.getByRole('dialog', {name:'Scaling, Two units',exact:true});
    await dialog.waitFor();
    return dialog;
  };
  let dossier = await openScaling();
  assert.match(await dossier.innerText(),/112\.00/);assert.match(await dossier.innerText(),/28\.00/);
  await dossier.getByText(/The original invoice has not been found/).waitFor();
  assert.equal(await dossier.getByRole('button',{name:/Prepare/}).count(),0);
  await dossier.getByRole('combobox').selectOption('open');
  await dossier.waitFor({state:'hidden'});
  await setWorkflowFilter(page,/^Open 1$/);
  await scaling.waitFor();
  dossier = await openScaling();
  await dossier.getByRole('combobox').selectOption('ignore');
  await dossier.waitFor({state:'hidden'});
  await setWorkflowFilter(page,/^Ignore[d]? 1$/);
  await scaling.waitFor();
  dossier = await openScaling();
  await dossier.getByRole('combobox').selectOption('automatic');
  await dossier.waitFor({state:'hidden'});
  await setWorkflowFilter(page,/^Closed 2$/);
  await scaling.waitFor();
  await page.reload();
  await page.getByRole('button',{name:'Details: Root Planing, Two units',exact:true}).waitFor();
  assert.equal(await page.locator('.expense-card').count(),2);
  assert.ok(posts.every(post=>post.body.expenseId.startsWith('insurer-pair:')));
  assert.equal(posts.length,3);assert.deepEqual(errors,[]);
  dossier = await openScaling();
  await dossier.getByRole('button',{name:'Review nearby Desjardins records'}).click();
  await dossier.getByText('Linked to this claim',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.screenshot({path:join(output,`insurer-pair-${width}.png`),fullPage:true});
  for (const scenario of [
    {name:'unsupported-attachment',status:{failure:{code:'unsupported_attachment'},error:'PRIVATE_ATTACHMENT_NAME.pdf raw checkpoint',progress:{}},expected:/Collection interrupted: the connected source cannot read a Gmail attachment/},
    {name:'held-mail',status:{coverage:{since:'2026-08-01',complete:false,heldMessages:2},error:'PRIVATE_MAIL_SOURCE checkpoint',progress:{}},expected:/Partial collection: 2 Gmail messages need review/},
    {name:'held-mail-interrupted',status:{coverage:{since:'2026-08-01',complete:false,heldMessages:2},failure:{code:'unsupported_attachment'},error:'PRIVATE_ATTACHMENT_NAME.pdf raw checkpoint',progress:{}},expected:/2 Gmail messages need review.*The latest collection was also interrupted/},
    {name:'persisted-held-mail',status:{coverage:{since:'2026-08-01',complete:false,heldMessages:2},progress:{}},expected:/Partial collection: 2 Gmail messages need review/},
  ]) {
    invoiceStatus={...scenario.status,lastSuccess:'2026-08-01T12:00:00Z'};
    await page.reload();
    await page.getByText(scenario.expected).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE_|checkpoint|Gmail sign-in required/);
    assert.equal(await page.getByRole('region',{name:'Insurer collection coverage'}).locator(':scope > details').getAttribute('open'),null);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.screenshot({path:join(output,`claims-${scenario.name}-${width}.png`),fullPage:true,animations:'disabled'});
    assert.equal(posts.length,3,'Inspecting mail failures must not start collection, login or a financial action');
  }
  invoiceStatus={coverage:{since:'2026-08-01',complete:true,heldMessages:0},progress:{}};
  blueCrossSyncStatus={state:'idle',lastSuccess:new Date().toISOString(),latestResult:{status:'success',complete:true,applied:false,pendingNew:1,pendingChanged:0,ambiguous:0,errors:0}};
  await page.reload();
  const pendingCoverage=await openCoverageDetails(page,/Blue Cross: results to review/);
  await pendingCoverage.getByText(/Collected insurer records still need review and Apply/).waitFor();
  assert.equal(await page.getByText(/Partial collection/).count(),0,'Resolved held source count clears the mail warning');
  assert.equal(posts.length,3);
  for (const state of ['legacy-layout','history-error','interrupted-signin']) {
    const lastSuccess='2026-08-01T12:00:00Z';
    blueCrossSyncStatus=state!=='history-error'
      ? {state:'login-required',authReason:state==='legacy-layout'?'layout-changed':'login-incomplete',lastSuccess}
      : {state:'error',error:'Blue Cross claims history could not be opened from the member page. No complete collection was made. Saved claims remain unchanged. Review the history on the PC before trying again.',lastSuccess};
    await page.reload();
    const coverage=await openCoverageDetails(page,state==='legacy-layout'?/Blue Cross: history unavailable/:state==='history-error'?/Blue Cross: incomplete collection/:/Blue Cross: sign-in not confirmed/);
    await coverage.getByText(state!=='history-error'?/Insurer history unavailable/:/Collection incomplete/).waitFor();
    assert.doesNotMatch(await coverage.innerText(),/sign.in required|session expired|reconnect/i);
    await coverage.getByRole('button',{name:'Review Sources'}).first().click();
    const sync=page.getByRole('region',{name:'Blue Cross portal sync'});
    await sync.getByText(state==='legacy-layout'?/insurer page was not recognized/:state==='interrupted-signin'?/outcome is uncertain/:/claims history could not be opened/).waitFor();
    assert.doesNotMatch(await sync.getByRole('status').innerText(),/session expired|reconnect|credentials.*refused/i);
    assert.equal(await sync.getByRole('button',{name:'Apply Blue Cross'}).count(),0);
    await sync.getByText(/Last complete read:/).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.screenshot({path:join(output,`bluecross-${state}-${width}.png`),fullPage:true,animations:'disabled'});
    assert.equal(posts.length,3,'Viewing an error must not trigger login, collection or apply');
    assert.deepEqual(errors,[]);
  }
  await context.close();console.log(`PASS paired evidence ${width}px: two closed cards, atomic workflow, restore, reload and sources`);
 }
} finally {await browser?.close();server.close();await rm(dir,{recursive:true,force:true});}
