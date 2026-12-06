/** Synthetic local browser acceptance; never connects to a financial provider. */
import { rankingFixture, exerciseRanking, checkPopulatedSections } from "./section-ranking-fixture.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { once } from "node:events";
const root = resolve(process.env.FAMILYHUB_WEB_DIST ?? "apps/web/dist");
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const file = resolve(root, "." + pathname.replace(/^\/familyhub/, ""));
  if (file !== root && !file.startsWith(root + sep)) return res.writeHead(403).end();
  try { const bytes = await readFile(file === root || pathname.endsWith("/") ? join(root, "index.html") : file); res.setHeader("Content-Type", {".js":"text/javascript", ".css":"text/css", ".svg":"image/svg+xml"}[extname(file)] || "text/html"); res.end(bytes); } catch { res.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}/familyhub/`;
const browser=await chromium.launch({headless:true, ...(process.platform === 'win32' ? {channel:'chrome'} : {})});
let nativeWorker;
try {
 for(const width of [320,390,1100]){
  const context=await browser.newContext({hasTouch:width<500,viewport:{width,height:844},colorScheme:width===390?'dark':'light',reducedMotion:'reduce'}),page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('familyhub.worker.v1',JSON.stringify({Endpoint:'https://synthetic-worker.invalid',ApiKey:'synthetic-key'})));
  const at=new Date().toISOString(),fact=value=>({value,sourceUrl:value===null?null:'https://example.com/listing',checkedAt:value===null?null:at,note:'Synthetic evidence'});
  const card=(id)=>({id,listingId:id,observedAt:at,address:'Adresse fictive '+id,url:'https://example.com/listing',status:'active',statusEvidence:fact('active'),priceCad:fact(1500000),firstObservedAt:id==='a'?at:new Date(Date.parse(at)-86400000).toISOString(),entranceCount:fact(id==='b'?2:null),livingAreaSqFt:fact(id==='b'?1400:null),bedrooms:fact(3),lowerLonsdale:fact(true),separateEntrances:fact(id==='a'?true:null),airbnb:{status:'unknown',evidence:[]},followStatus:'none',followed:false,changes:[]});
  const cards=[card('b'),card('a')];let revision=0,mode='ready',writes=0; let releaseInitial; const initialGate=new Promise(resolve=>releaseInitial=resolve);
  const worker=nativeWorker=await rankingFixture("property",cards);
  let coverPhotoVersions={};
  await page.route('https://synthetic-worker.invalid/**',async route=>{
   const url=new URL(route.request().url()), path=url.pathname;
   if(path==='/property-project/cover-photos'){
    const input=route.request().method()==='POST'?route.request().postDataJSON():undefined;
    const result=await worker.request('/cover-photos'+url.search,input);
    const body=Buffer.from(await result.arrayBuffer());
    if(input && result.ok){
      // Read back the real worker before completing an edit. Ordinary browser
      // catalogue reads use this last confirmed state, including during teardown.
      ({coverPhotoVersions}=await (await worker.request('')).json());
    }
    return route.fulfill({status:result.status,contentType:result.headers.get('content-type'),body});
   }
   if(path.startsWith('/property-project/personal-ranking'))return worker.route(route);
   if(path==='/property-project/following'){writes++;const input=route.request().postDataJSON();assert.equal((await nativeWorker.request("/following",input)).status,200);if(input.expectedRevision!==revision)return route.fulfill({status:409,json:{error:'Conflict'}});assert.ok(['none','following','not-following'].includes(input.followStatus));Object.assign(cards.find(c=>c.listingId===input.listingId),{followStatus:input.followStatus,followed:input.followStatus==='following'});revision++;return route.fulfill({json:{revision}});}
   if(path==='/property-project/comparison')return route.fulfill({json:{items:[...cards].reverse().map(c=>({...c,budgetHeadroomCad:200000,askingPriceReductionCad:0}))}});
   if(path==='/property-project'){
    await initialGate;
    return route.fulfill({status:mode==='offline'?503:200,json:{cards:mode==='empty'?[]:cards,followingRevision:revision,coverPhotoVersions}});
   }
   return route.fulfill({json:{status:'ok',capabilities:[],items:[],records:[],jobs:[],state:'idle'}});
  });
  await page.goto(base+'?view=projects');await page.getByRole('button',{name:'Property search',exact:true}).click();await page.getByRole('status',{name:'Loading properties'}).waitFor();
  assert.equal(await page.locator('.project-card-loading').count(),2);
  const details=page.locator('.project-search-details');
  assert.ok(!(await details.getByText('Lower Lonsdale',{exact:true}).isVisible()));
  await details.getByText('Search details',{exact:true}).click(); assert.ok(await details.getByText('Lower Lonsdale',{exact:true}).isVisible());
  await details.getByText('Search details',{exact:true}).click();
  const filters=page.getByRole('navigation',{name:'Followed properties'}), bounds=await filters.boundingBox();
  const all=await filters.getByRole('button',{name:'Following',exact:true}).boundingBox(), last=await filters.getByRole('button',{name:'Not following',exact:true}).boundingBox();
  assert.ok(Math.abs(all.width-last.width)<=1 && Math.abs(last.x+last.width-bounds.x-bounds.width)<=1);
  releaseInitial();await page.getByText('No followed properties.').waitFor();assert.equal(await filters.getByRole('button',{name:'Following',exact:true}).getAttribute('aria-pressed'),'true');await filters.getByRole('button',{name:'New',exact:true}).click();await page.locator('article.property-card').first().waitFor();assert.equal(await page.locator('article.property-card').count(),2);assert.equal(writes,0);
  const firstCard = await page.locator('article.property-card').first().boundingBox();
  assert.ok(firstCard.y < 844, 'The first listing starts in the viewport');
  assert.deepEqual(await page.locator('article.property-card h2').allTextContents(), ['Adresse fictive a','Adresse fictive b']);
  assert.equal(await page.getByText('Illustration · No listing photo',{exact:true}).count(),2);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const decision=page.getByRole('combobox',{name:'Follow status for Adresse fictive a'});
  const filter=name=>filters.getByRole('button',{name,exact:true});
  const choose=async value=>{
    await decision.selectOption(value);
    await page.waitForFunction(v=>{return !document.getElementById('decision-a') && !document.querySelector('[aria-label="Refresh properties"]').disabled;},value);
  };
  await filter('New').click();assert.equal(await page.locator('.property-card').count(),2);
  await decision.focus();assert.ok(await decision.evaluate(el=>el===document.activeElement));
  await decision.press('End');
  await page.waitForFunction(()=>!document.getElementById('decision-a'));
  assert.equal(await filter('New').evaluate(el=>el===document.activeElement),true);
  await filter('Not following').click();assert.equal(await decision.inputValue(),'not-following');
  await page.reload();await filter('Not following').click();await decision.waitFor();assert.equal(await decision.inputValue(),'not-following');
  await filter('Following').click();assert.equal(await page.locator('.property-card').count(),0);
  await filter('Not following').click();await choose('following');
  await filter('Following').click();assert.equal(await page.locator('.property-card').count(),1);
  await choose('none');await page.reload();await filter('New').click();await decision.waitFor();
  await filter('New').click();assert.equal(await page.locator('.property-card').count(),2);
  await filter('Not following').click();assert.equal(await page.locator('.property-card').count(),0);
  await filter('New').click();assert.equal(writes,3);
  await page.getByRole('button',{name:'Adresse fictive a',exact:true}).click();await page.getByRole('dialog').waitFor();await page.getByText('About asking prices',{exact:true}).click();assert.ok(await page.getByRole('dialog').getByText('Saved listings show asking prices. Use completed sales to assess the asking price.').isVisible());await page.keyboard.press('Escape');assert.equal(await page.locator('dialog[open]').count(),0);
  if(width===390){
   const open=()=>page.getByRole('button',{name:'Adresse fictive a',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'Adresse fictive a'});
   const input=dialog.getByLabel('Cover photo file');
   const image=page.getByRole('img',{name:'Cover photo · Adresse fictive a'});
   const jpegRoute='/cover-photos?listingId=a';
   const savedVersion=async()=>(await (await nativeWorker.request('')).json()).coverPhotoVersions.a;
   const upload=async width=>{
    const data=await page.evaluate(width=>{
     const canvas=document.createElement('canvas');
     canvas.width=width;canvas.height=80;
     const ctx=canvas.getContext('2d');ctx.fillStyle='#135b7e';ctx.fillRect(0,0,width,80);
     return canvas.toDataURL('image/png').split(',')[1];
    },width);
    await input.setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')});
    await dialog.getByText('Cover photo saved.',{exact:true}).waitFor();
   };
   await open();
   await input.setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('not an image')});
   await dialog.getByRole('alert').getByText('This photo could not be opened.').waitFor();
   await upload(1400);
   const first=await savedVersion();
   assert.ok(first);
   await page.keyboard.press('Escape');
   assert.equal(await image.evaluate(async img=>{await img.decode();return img.naturalWidth;}),1280);
   await open();
   await dialog.getByRole('button',{name:'Replace cover photo'}).waitFor();
   await upload(150);
   assert.notEqual(await savedVersion(),first);
   assert.equal((await nativeWorker.request(jpegRoute)).headers.get('cache-control'),'private, no-store');
   await page.keyboard.press('Escape');
   const update={...cards[1],id:'fresh-property-a',observedAt:new Date(Date.parse(at)+1).toISOString()};
   assert.equal((await worker.request('/observations',update)).status,200);
   ({coverPhotoVersions}=await (await worker.request('')).json());
   await page.reload();await filter('New').click();
   assert.equal(await image.evaluate(async img=>{await img.decode();return img.naturalWidth;}),150);
   assert.equal(await page.getByText('Illustration · No listing photo',{exact:true}).count(),1);
   await open();
   await dialog.getByRole('button',{name:'Remove cover photo'}).click();
   await dialog.getByText('Cover photo removed.',{exact:true}).waitFor();
   assert.equal((await nativeWorker.request(jpegRoute)).status,404);
   await page.keyboard.press('Escape');
   assert.equal(await page.getByText('Illustration · No listing photo',{exact:true}).count(),2);
  }
  assert.equal(await page.getByRole('button',{name:/^Compare \(/}).count(),0);
  await page.getByRole('checkbox',{name:/^Select/}).nth(0).check();assert.ok(await page.getByRole('button',{name:'Compare (1/3)'}).isDisabled());await page.getByRole('checkbox',{name:/^Select/}).nth(1).check();await page.getByRole('button',{name:'Compare (2/3)',exact:true}).click();await page.getByRole('dialog').waitFor();assert.ok(await page.getByText('Below budget',{exact:true}).isVisible());await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByText('Sort',{exact:true}).press('Enter');
  await exerciseRanking(page,context,width,"property",nativeWorker);
  await page.reload();await page.getByRole('button',{name:'New',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.property-card h2')?.textContent.endsWith(' b'));
  await page.getByText('Sort',{exact:true}).click();
  await page.getByLabel('Order by').selectOption('entrances');
  await page.waitForFunction(()=>document.querySelector('.property-card h2')?.textContent.endsWith(' b'));
  assert.equal(await page.locator('.property-key-facts').last().getByText('Unknown',{exact:true}).count(),2);
  await page.getByRole('button',{name:'Sort direction: ascending'}).click();
  assert.deepEqual(await page.locator('.property-card h2').allTextContents(),['Adresse fictive b','Adresse fictive a']);
  await page.getByLabel('Order by').selectOption('added');
  assert.deepEqual(await page.locator('.property-card h2').allTextContents(),['Adresse fictive a','Adresse fictive b']);
  await mkdir('output/playwright/property-ui',{recursive:true});await page.screenshot({path:`output/playwright/property-ui/property-${width}.png`,fullPage:true});
  mode='offline';await page.getByRole('button',{name:'Refresh properties'}).click();await page.getByRole('alert').waitFor();assert.equal(await page.locator('.property-card').count(),2);assert.equal(writes,3);
  mode='empty';await page.getByRole('button',{name:'Refresh properties'}).click();await page.getByText('No properties in this selection.').waitFor();assert.equal(await page.locator('.property-card').count(),0);
  await page.getByRole('button',{name:'Projects',exact:true}).first().click();await page.getByRole('button',{name:'Property search',exact:true}).waitFor();
  const projects=page.locator('.project-showcase-card');
  const covers=['Property search','Vehicles','Groceries','Mortgage'];
  assert.equal(await projects.count(),covers.length);
  assert.deepEqual(await projects.evaluateAll(cards=>cards.map(card=>card.getAttribute('aria-label'))),covers);
  let priorTop=-Infinity;
  for(const [index,name] of covers.entries()){
    const card=projects.nth(index);
    const bounds=await card.boundingBox();
    assert.ok(bounds&&bounds.y>priorTop,name+' is in the ordered shortcut stack');
    priorTop=bounds.y;
    assert.ok(await card.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth>0;}),name+' has a usable cover');
  }
  await page.goBack();await page.getByRole('heading',{name:'Property search',exact:true}).waitFor();
  if(width===390)await checkPopulatedSections(page,"property",nativeWorker,cards[0]);
  assert.deepEqual(errors,[]);await context.close();await nativeWorker.close();nativeWorker=null;
 }
 console.log('Property UI passed: mobile/desktop, cover photo upload and persistence, following, filtering, evidence dialog, comparison, offline preservation, empty, navigation/back.');
}finally{if(nativeWorker)await nativeWorker.close();await browser.close();await new Promise(r=>server.close(r));}
