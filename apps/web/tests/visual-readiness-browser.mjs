/** Existing screens, synthetic API only. Exercises freshness, stale reads and disclosed detail. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, extname, relative } from 'node:path';
import { once } from 'node:events';

const root = resolve('apps/web/dist'), output = resolve('output/playwright/visual-readiness');
const fixture = JSON.parse(await readFile('apps/web/tests/fixtures/household.json', 'utf8'));
const api = 'https://visual-readiness-fixture.invalid';
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname.replace(/^\/familyhub/, '');
  const file = resolve(root, '.' + (path.endsWith('/') ? path + 'index.html' : path));
  if (relative(root, file).startsWith('..')) return response.writeHead(403).end();
  try {
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' })[extname(file)] || 'text/plain');
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
let browser, diagnostic;
const errors = [], external = [], mutations = [], results = [];
try {
  await mkdir(output, { recursive: true }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/familyhub/`;
  browser = await chromium.launch({ headless: true, channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL || undefined });
  async function contextFor(width, delayed = false, delayedSync = false) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const snapshot = structuredClone(fixture.snapshot); snapshot.lastSuccess = null;
    const state = { invoiceReads: 0, syncs: 0 };
    if (delayed) snapshot.items[0].Provider = 'LATE_UNMOUNTED_RESPONSE';
    await context.addInitScript(state => {
      localStorage.setItem('familyhub.reimbursements.v1', JSON.stringify(state));
      localStorage.setItem('familyhub.worker.v1', JSON.stringify({ Endpoint: 'https://visual-readiness-fixture.invalid', ApiKey: 'synthetic-only' }));
    }, fixture.state);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === new URL(base).origin) return route.continue();
      if (url.origin !== api) { external.push(url.origin); return route.abort(); }
      if (delayedSync && request.method() === 'POST' && url.pathname === '/bluecross/sync') {
        state.syncs++; await gate;
        return route.fulfill({ json: { status: 'success', complete: true, autoImported: 1, new: 1, changed: 0, unchanged: 0 } });
      }
      if (request.method() !== 'GET') { mutations.push(url.pathname); return route.abort(); }
      if (url.pathname === '/invoices') { state.invoiceReads++; if (delayed) await gate; return route.fulfill({ json: snapshot }); }
      const current = new Date().toISOString();
      return route.fulfill({ json: { status: 'ok', version: '2.30.2', capabilities: [], state: 'up-to-date', lastSuccess: current } });
    });
    return { context, release, state };
  }
  for (const width of [320, 360, 390, 412, 768, 1440]) {
    const { context } = await contextFor(width);
    const page = await context.newPage(); diagnostic = page; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '?view=reimbursements');
    await page.locator('.expense-card').first().waitFor();
    assert.equal(await page.locator('.page-subtitle').textContent(), 'Saved results', 'missing success timestamp must never become the current time');
    assert.match(await page.locator('.reimbursement-totals > summary').innerText(), /estimate, not guaranteed/);
    assert.equal(await page.locator('.reimbursement-totals').getAttribute('open'), null, 'method and history details start disclosed on demand');
    await page.locator('.reimbursement-totals > summary').click();
    assert.equal(await page.getByRole('link', { name: 'Desjardins history', exact: true }).isVisible(), true);
    await page.locator('.reimbursement-totals > summary').click();
    const sourceTrigger = page.getByRole('button', { name: /^Sources/ }).first();
    await sourceTrigger.click();
    const dialog = page.getByRole('dialog', { name: 'Sources & sync', exact: true }); await dialog.waitFor();
    // Every collapsed native disclosure in the dialog must remain keyboard-reachable.
    const summaries = await dialog.locator('summary:visible').all();
    assert.ok(summaries.length > 0);
    const expected = await Promise.all(summaries.map(summary => summary.textContent()));
    const visited = new Set();
    for (let index = 0; index < 65; index++) {
      await page.keyboard.press('Tab');
      assert.equal(await dialog.evaluate(element => element.contains(document.activeElement)), true, `Sources at ${width}px lost focus after Tab ${index + 1}`);
      const active = await page.evaluate(() => document.activeElement?.tagName === 'SUMMARY' ? document.activeElement.textContent.trim() : '');
      if (active) visited.add(active);
    }
    for (const summary of expected) assert.ok(visited.has(summary.trim()), `disclosure reachable: ${summary}`);
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await sourceTrigger.evaluate(element => element === document.activeElement), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width} width`);
    await page.screenshot({ path: join(output, `reimbursements-${width}.png`), fullPage: true });
    const nav = page.locator('.bottom-nav:visible, .app-rail nav:visible');
    await nav.getByRole('button', { name: 'Projects', exact: true }).click();
    await page.locator('.project-tiles').getByRole('button', { name: 'Mortgage', exact: true }).click();
    assert.equal(await nav.locator('[aria-current="page"]').count(), 1, 'mortgage must not select both Projects and Plus');
    assert.equal(await nav.locator('[aria-current="page"]').getAttribute('aria-label') || await nav.locator('[aria-current="page"]').innerText(), 'Projects');
    results.push({ width, freshness: true, detailKeyboard: true, navigation: true, overflow: false });
    await context.close();
  }

  // The cold and explicit-refresh paths both use the same card footprint. Failure
  // restores the cached rows without applying a partial or failed response.
  const flow = await contextFor(390);
  const flowPage = await flow.context.newPage(); diagnostic = flowPage;
  flowPage.on('pageerror', err => errors.push(err.message));
  let nextRefresh;
  await flowPage.route(api + '/invoices', async route => {
    const staged = nextRefresh;
    if (!staged) return route.fulfill({json:example});
    nextRefresh = undefined;
    const result = await staged;
    if (result === 'fail') return route.fulfill({ status: 503, json: { error: 'Synthetic refresh unavailable' } });
    return route.fulfill({ json: example });
  });
  const example=structuredClone(fixture.snapshot);
  const statement=example.items.find(item=>item.Id===example.unmatchedReimbursements[0].DocumentId);
  statement.Attachments=[{Id:"synthetic-notice-file",FileName:"sample-statement.pdf",MimeType:"application/pdf",Size:800}];
  statement.WorkerManaged=true;
  await flowPage.goto(base + '?view=reimbursements');
  const cards = flowPage.locator('.expense-list .claim-compact-card:visible');
  await cards.first().waitFor();
  const first = cards.first().getByRole('button', {name:/^Details:/});
  const firstName = await first.getAttribute('aria-label');
  assert.ok(firstName);
  await first.click();
  const details = flowPage.getByRole('dialog', {name: firstName.slice('Details: '.length), exact:true});
  await details.waitFor();
  await details.getByText('Remaining',{exact:true}).first().waitFor();
  await flowPage.keyboard.press('Escape');
  assert.equal(await first.evaluate(element => element === document.activeElement), true);
  const sourcesButton=flowPage.getByRole('button',{name:/^Sources/});
  const beforeSources=await sourcesButton.boundingBox();
  const beforeCard = await cards.first().boundingBox();
  let finish;
  nextRefresh = new Promise(resolve => { finish = resolve; });
  await flowPage.getByRole('button',{name:/^Sources/}).click();
  await flowPage.getByText('More options',{exact:true}).click();
  await flowPage.getByRole('button',{name:'Refresh saved claims',exact:true}).click();
  const loader = flowPage.getByRole('status',{name:'Loading claim cards',exact:true});
  await loader.waitFor();
  await flowPage.getByRole('status',{name:'Loading amount',exact:true}).waitFor();
  assert.equal(await cards.count(),0,'A refresh masks previous amounts, not only the cold path');
  const checkingSources=await sourcesButton.boundingBox();
  assert.ok(Math.abs(checkingSources.y-beforeSources.y)<=1 && Math.abs(checkingSources.height-beforeSources.height)<=1);
  const loadingCard = await loader.locator('.claims-loading-card').first().boundingBox();
  assert.ok(Math.abs(beforeCard.height - loadingCard.height) <= 2,'Skeleton keeps the compact card height');
  finish('fail');
  await flowPage.getByText('Showing saved claims',{exact:true}).waitFor();
  await flowPage.getByRole('button',{name:firstName,exact:true}).waitFor();
  await flowPage.getByRole('button',{name:'Try again',exact:true}).click();
  await flowPage.getByText('Showing saved claims',{exact:true}).waitFor({state:'hidden'});
  await flowPage.getByRole('button',{name:firstName,exact:true}).waitFor();
  await flowPage.getByRole('button',{name:/^To reconcile/}).click();
  await flowPage.getByRole('button',{name:'Review',exact:true}).click();
  const match = flowPage.getByRole('dialog',{name:'Review match',exact:true});
  await match.getByRole('region',{name:'Suggested expense matches'}).waitFor();
  assert.ok(await match.getByRole('button',{name:'Preview statement PDF',exact:true}).isEnabled());
  assert.equal(await match.getByRole('button',{name:'Match to this expense',exact:true}).count(),0);
  assert.equal(await match.getByText(/FamilyHub ranks existing evidence/).isVisible(),true);

  for (const width of [320,390]) {
    await flowPage.setViewportSize({width,height:900});
    const primary=match.getByRole('button',{name:'Search invoices',exact:true});
    assert.ok(await primary.isVisible());
    assert.equal(await match.getByRole('button',{name:'Ignore',exact:true}).count(),0);
    await flowPage.screenshot({path:join(output,`review-match-${width}.png`),animations:'disabled'});
  }
  await match.getByText('Review options',{exact:true}).click();
  assert.equal(await match.getByRole('button',{name:'Ignore',exact:true}).count(),1);
  await match.getByText('Review options',{exact:true}).click();
  await match.getByRole('button',{name:'Search invoices',exact:true}).press('Enter');
  const search=flowPage.getByRole('dialog',{name:'Search invoices',exact:true});
  const query=search.getByRole('searchbox');
  await query.waitFor();
  assert.ok(await query.evaluate(el=>el===document.activeElement));
  await query.fill('Maple Wellness');
  await search.locator('.reconcile-search-results article').first().waitFor();
  await query.fill('$180.00');
  await search.getByText('No invoice in this view',{exact:true}).waitFor();
  await query.fill('Physiotherapy');
  await search.locator('.reconcile-search-results article').first().waitFor();
  await search.getByRole('button',{name:'Show all dates',exact:true}).click();
  await search.getByText('All service dates',{exact:true}).waitFor();
  await flowPage.screenshot({path:join(output,'invoice-search-390.png'),animations:'disabled'});
  await flowPage.getByRole('dialog',{name:'Search invoices',exact:true}).getByRole('button',{name:'Back to review',exact:true}).click();
  await match.waitFor();
  await flowPage.keyboard.press('Escape');
  await match.waitFor({state:'hidden'});
  assert.deepEqual(mutations, [], 'Navigation, evidence and failed refresh do not write private data');
  const ignoreCalls=[];
  const saved=structuredClone(fixture.snapshot);
  await flowPage.route(api+'/invoices',route=>route.fulfill({json:saved}));
  await flowPage.route(api+'/invoices/unmatched/ignore',async route=>{
    assert.equal(route.request().method(),'POST');
    const {reimbursementId,ignored}=route.request().postDataJSON();
    const from=ignored?saved.unmatchedReimbursements:saved.ignoredUnmatchedReimbursements;
    const to=ignored?saved.ignoredUnmatchedReimbursements:saved.unmatchedReimbursements;
    const index=from.findIndex(row=>row.DocumentId===reimbursementId);
    assert.ok(index>=0);
    to.push(...from.splice(index,1));
    ignoreCalls.push({reimbursementId,ignored});
    await route.fulfill({json:{saved:true}});
  });
  await flowPage.getByRole('button',{name:'Review',exact:true}).click();
  await match.getByText('Review options',{exact:true}).click();
  await match.getByRole('button',{name:'Ignore',exact:true}).click();
  await match.waitFor({state:'hidden'});
  await flowPage.locator('.reconcile-ignored summary').click();
  await flowPage.getByRole('button',{name:'Restore',exact:true}).click();
  await flowPage.locator('.reconcile-ignored').waitFor({state:'hidden'});
  assert.deepEqual(ignoreCalls.map(call=>call.ignored),[true,false]);
  assert.equal(ignoreCalls[0].reimbursementId,ignoreCalls[1].reimbursementId);
  assert.equal(saved.unmatchedReimbursements.length,fixture.snapshot.unmatchedReimbursements.length);
  await flow.context.close();

  const { context, release } = await contextFor(390, true);
  const page = await context.newPage(); diagnostic = page; page.on('pageerror', error => errors.push(error.message));
  const started = page.waitForRequest(request => request.url() === api + '/invoices');
  await page.goto(base + '?view=reimbursements'); await started;
  await page.locator('.bottom-nav').getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
  const before = await page.evaluate(() => localStorage.getItem('familyhub.reimbursements.v1'));
  const responded = page.waitForResponse(response => response.url() === api + '/invoices');
  release(); await responded;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => localStorage.getItem('familyhub.reimbursements.v1')), before, 'a late read from a departed screen must not rewrite shared saved state');
  await context.close();
  // A sync already dispatched may finish, but a departed screen must not launch its follow-up read.
  const syncCase = await contextFor(390, false, true);
  const syncPage = await syncCase.context.newPage(); diagnostic = syncPage;
  syncPage.on('pageerror', error => errors.push(error.message));
  await syncPage.goto(base + '?view=reimbursements'); await syncPage.locator('.expense-card').first().waitFor();
  await syncPage.getByRole('button', { name: /^Sources/ }).first().click();
  await syncPage.locator('[data-source="bluecross"] > summary').click();
  const syncStarted = syncPage.waitForRequest(request => request.url() === api + '/bluecross/sync');
  await syncPage.getByRole('button', { name: 'Retry / update Blue Cross', exact: true }).click(); await syncStarted;
  await syncPage.keyboard.press('Escape');
  await syncPage.locator('.bottom-nav').getByRole('button', { name: 'Projects', exact: true }).click();
  await syncPage.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
  const readsBefore = syncCase.state.invoiceReads;
  const syncResponded = syncPage.waitForResponse(response => response.url() === api + '/bluecross/sync');
  syncCase.release(); await syncResponded;
  await syncPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(syncCase.state.invoiceReads, readsBefore, 'late sync completion must not start another shared-state refresh');
  assert.equal(syncCase.state.syncs, 1, 'synthetic sync is never replayed');
  await syncCase.context.close();
  assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(mutations, []);
  await writeFile(join(output, 'regressions.json'), JSON.stringify({ results, staleReadIgnored: true, lateSyncIgnored: true, syntheticSyncs: 1, errors, external, unexpectedMutations: mutations }, null, 2));
  console.log('PASS: six widths, unknown freshness, keyboard disclosures, single active navigation, late read and post-unmount sync ignored; one isolated synthetic sync, no external requests.');
} catch (error) {
  if (diagnostic && !diagnostic.isClosed()) {
    await diagnostic.screenshot({ path: join(output, 'regression-failure.png'), fullPage: true });
    await writeFile(join(output, 'regression-failure.txt'), await diagnostic.locator('body').innerText());
  }
  throw error;
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
