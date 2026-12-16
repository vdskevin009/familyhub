import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium, expect } from 'playwright/test';

const cli = promisify(execFile);
const host = '127.0.0.1';
const key = 'synthetic-project-sync';
const dist = resolve('apps/web/dist');
const output = resolve('output/playwright/project-sync');
const directory = await mkdtemp(join(tmpdir(), 'fh-project-sync-browser-'));
const keyFile = join(directory, 'pairing-key.txt');
const input = join(directory, 'synthetic-run.json');
const day = 86_400_000;
const start = Date.now() - 8 * day;
const iso = (days, minutes = 0) => new Date(start + days * day + minutes * 60_000).toISOString();
const listedDay = iso(-1).slice(0, 10);
const sectionName = { property: 'Property search', vehicle: 'Vehicles' };
const outcomes = {
  partial: ['Sync partially completed', 'incomplete-coverage', 'Only part of the search was checked.'],
  failed: ['Sync failed', 'source-unavailable', 'The listing source was unavailable.'],
  skipped: ['Sync skipped', 'not-run', 'The search did not run.'],
};

function listing(kind, date, price, includeListed, suffix = '') {
  const listingId = 'fixture-' + kind + suffix;
  const url = 'https://listing.example.test/' + listingId;
  const fact = value => ({value, sourceUrl: value === null ? null : url, checkedAt: value === null ? null : date, note: 'Synthetic source'});
  const common = {
    id: listingId + '-' + date.slice(0, 10), listingId, url, observedAt: date,
    priceCad: fact(price), status: 'active', statusEvidence: fact('active'),
    ...(includeListed ? {listedOn: {value: listedDay, sourceUrl: url, checkedAt: date}} : {}),
  };
  return kind === 'property'
    ? {...common, address:'Example property'+suffix, bedrooms:fact(3), lowerLonsdale:fact(true), separateEntrances:fact(true),
      airbnb:{status:'unknown', evidence:[]}}
    : {...common, title:'Example vehicle'+suffix, make:fact('Example'), model:fact('Trail'), trim:fact(null), year:fact(2021),
      mileageKm:fact(60000), location:fact('Vancouver'), priceBasis:'before-tax', familySuv:fact(true),
      used:fact(true), greaterVancouver:fact(true), awd:fact(null), accidentHistory:fact(null)};
}

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}
const close = server => new Promise(done => server.close(done));
const web = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (!pathname.startsWith('/familyhub/')) return res.writeHead(404).end();
  const file = resolve(dist, pathname.slice('/familyhub/'.length) || 'index.html');
  if (!file.startsWith(dist + sep)) return res.writeHead(404).end();
  try {
    const bytes = await readFile(file);
    res.setHeader('content-type', ({'.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml',
      '.png':'image/png', '.webmanifest':'application/manifest+json'})[extname(file)] ?? 'text/html');
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
const origin = 'http://' + host + ':' + await listen(web);
const reservation = createServer();
const port = await listen(reservation);
await close(reservation);
assert.notEqual(port, 4713, 'Never use the installed service port');
const endpoint = 'http://' + host + ':' + port;

async function apply(kind, days, status, observations = []) {
  const attemptedAt = iso(days), observedAt = iso(days, 1), finishedAt = iso(days, 2);
  const outcome = {success:'complete', partial:'partial', failed:'failed'}[status];
  const sourceResult = {source:'fixture', outcome, checkedAt:observedAt,
    ...(outcome === 'complete' ? {eligibleListingIds:observations.map(row=>row.listingId)} : {})};
  const run = { schema:1, project:kind, runId:kind+'-'+days, attemptedAt, finishedAt, status,
    reason:outcomes[status]?.[1] ?? null, expectedSources:['fixture'], observations,
    sourceResults:outcome ? [sourceResult] : [] };
  await writeFile(input, JSON.stringify(run));
  const result = await cli(process.execPath, ['scripts/'+kind+'-ingest.mjs', '--file', input,
    '--apply', '--endpoint', endpoint, '--key-file', keyFile], {windowsHide:true, timeout:30_000});
  assert.equal(JSON.parse(result.stdout).verified, true);
}

async function checkProject(browser, kind) {
  const context = await browser.newContext({viewport:{width:390,height:844}, serviceWorkers:'block',
    timezoneId:'America/Toronto', locale:'en-CA'});
  try {
    const page = await context.newPage(), unexpected = [], errors = [];
    let responseShape = 'current';
    page.on('pageerror', e => errors.push(e.message));
    await context.addInitScript(config => localStorage.setItem('familyhub.worker.v1', JSON.stringify(config)), {Endpoint:endpoint, ApiKey:key});
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin && req.method() === 'GET') return route.continue();
      if (url.origin === endpoint && ['OPTIONS','GET'].includes(req.method())) {
        if (responseShape !== 'current' && url.pathname === '/'+kind+'-project' && req.method() === 'GET') {
          const response = await route.fetch();
          const body = await response.json();
          if (responseShape === 'older-worker') {
            delete body.sync;
            for (const item of [...body.cards, ...body.observations]) {
              delete item.materialUpdatedAt;
              delete item.listedOn;
            }
          } else {
            const future = new Date(Date.now()+day).toISOString();
            body.sync.latestAttempt = {attemptedAt:future,finishedAt:future,status:'success',reason:null,newListings:0};
            body.sync.lastSuccess = null;
          }
          return route.fulfill({response,json:body});
        }
        if (['/health','/'+kind+'-project'].includes(url.pathname)) return route.continue();
        return route.fulfill({json:{items:[],records:[],jobs:[],state:'idle'}});
      }
      unexpected.push(req.method()+' '+url.origin);
      return route.abort();
    });
    await page.goto(origin+'/familyhub/?view=projects');
    await page.getByRole('button', {name:sectionName[kind], exact:true}).click();
    if (kind === 'property') await page.getByRole('button', {name:'New',exact:true}).click();
    const syncToggle = page.locator('.project-sync-compact summary');
    await syncToggle.click();
    const receipt = page.getByRole('region',{name:'Listing sync'});
    const card = page.locator('.property-card');
    const refresh = page.getByRole('button',{name:kind === 'property' ? 'Refresh properties' : 'Refresh vehicles'});
    const heading = text => expect(receipt.getByRole('heading')).toHaveText(text);
    const timestamps = async (attempt, success) => {
      await expect(receipt.locator('time')).toHaveCount(2);
      await expect(receipt.locator('time').first()).toHaveAttribute('datetime',attempt);
      await expect(receipt.locator('time').last()).toHaveAttribute('datetime',success);
      await expect(receipt.locator('time').first()).toContainText(/PDT|PST|GMT[-−][78]/);
    };
    const update = async (days, status, rows) => {
      await apply(kind, days, status, rows);
      await refresh.click();
      await expect(receipt.locator('time').first()).toHaveAttribute('datetime',iso(days));
    };
    const dates = card.locator('.project-listing-dates');
    await heading('Sync status unknown');
    if(kind==='property') await expect(receipt).not.toContainText('No sync receipt'); else await expect(receipt).toContainText('No sync receipt is available to confirm success or failure.');
    await expect(receipt.locator('time')).toHaveCount(0);

    // Previously stored listings have no terminal run evidence and no invented publication/change date.
    const initialPrice = kind === 'property' ? 650000 : 24000;
    const initial = listing(kind, iso(0,1), initialPrice, false);
    await writeFile(input, JSON.stringify([initial]));
    await cli(process.execPath, ['scripts/'+kind+'-ingest.mjs', '--file', input, '--apply',
      '--endpoint', endpoint, '--key-file', keyFile], {windowsHide:true, timeout:30_000});
    await refresh.click();
    await expect(card).toHaveCount(1);
    await heading('Sync status unknown');
    await expect(dates).toHaveCount(0);

    await update(1, 'success', [listing(kind, iso(1,1), initialPrice, true)]);
    await heading('Sync succeeded · 0 new listings saved');
    await expect(receipt).toContainText('Covers the sources reported for this run.');
    await timestamps(iso(1), iso(1,2));
    await expect(receipt).toContainText(/Latest receipt is [1-9]\d* days old/);
    await expect(dates.locator('time')).toHaveCount(1);
    await expect(dates).toContainText('Listed ');
    await expect(dates.locator('time')).toHaveAttribute('datetime',listedDay);
    await expect(dates).not.toContainText('Updated');
    await receipt.scrollIntoViewIfNeeded();
    await page.screenshot({path:join(output,kind+'-zero-390.png')});

    // A price change is a new observation of the same listing, not a new listing.
    await update(2, 'success', [listing(kind, iso(2,1), initialPrice-100, true)]);
    await heading('Sync succeeded · 0 new listings saved');
    await expect(card).toHaveCount(1);
    await expect(card.locator('.property-price')).toContainText((initialPrice-100).toLocaleString('en-CA'));
    await expect(dates).toContainText(/Updated .+ \(observed\)/);
    await expect(dates.locator('time').last()).toHaveAttribute('datetime',iso(2,1));

    await update(3, 'success', [listing(kind, iso(3,1), initialPrice-100, false)]);
    await expect(dates.locator('time').first()).toHaveAttribute('datetime',listedDay);
    await expect(dates.locator('time').last()).toHaveAttribute('datetime',iso(2,1));
    // Empty complete search, and transport success with zero records of unknown coverage, differ.
    await update(4, 'success', []);
    await heading('Sync succeeded · 0 new listings saved');
    for (const [index, [state, [title,, reason]]] of Object.entries(outcomes).entries()) {
      await update(5 + index, state, []);
      await heading(title);
      await expect(receipt).toContainText(reason);
      await timestamps(iso(5+index), iso(4,2));
      await expect(receipt).not.toContainText(/\d+ new listings?/);
      await expect(card).toHaveCount(1);
      await expect(dates.locator('time').last()).toHaveAttribute('datetime',iso(2,1));
      if (kind === 'vehicle' && state === 'partial') {
        for (const [width, height] of [[320,568],[390,844]]) {
          for (const colorScheme of ['light','dark']) {
            const entry = await context.newPage();
            try {
              await entry.setViewportSize({width,height});
              await entry.emulateMedia({colorScheme, reducedMotion:'reduce'});
              await entry.goto(origin+'/familyhub/?view=projects');
              await entry.getByRole('button', {name:'Vehicles', exact:true}).click();
              const firstTitle = entry.locator('.property-card').first().getByRole('heading', {level:2}).getByRole('button');
              const toggle = entry.locator('.project-sync-compact summary');
              const panel = entry.getByRole('region',{name:'Listing sync'});
              await expect(firstTitle).toBeVisible();
              await expect(toggle).toContainText('Sync partially completed');
              await expect(panel).not.toBeVisible();
              assert.equal(await entry.evaluate(() => scrollY), 0, 'Vehicle opens at the top');
              const nav = await entry.getByRole('navigation', {name:'Mobile navigation'}).boundingBox();
              const title = await firstTitle.boundingBox(), status = await toggle.boundingBox();
              assert.ok(nav && title && status && title.y >= 0 && status.y >= 0 && title.y + title.height <= nav.y && status.y + status.height <= nav.y, 'Full title and status must clear live navigation: '+JSON.stringify({width,height,colorScheme,nav,title,status}));
              await entry.screenshot({path:join(output, 'vehicle-partial-'+width+'-'+colorScheme+'.png')});
              for (let tab=0; tab<12 && !(await toggle.evaluate(el => el===document.activeElement)); tab++) await entry.keyboard.press('Tab');
              await expect(toggle).toBeFocused();
              await expect(toggle).toHaveCSS('outline-style','solid');
              await entry.keyboard.press('Enter');
              await expect(toggle).toBeFocused();
              await expect(panel).toContainText(reason);
              await entry.keyboard.press('Space');
              await expect(toggle).toBeFocused();
              await expect(panel).not.toBeVisible();
            } finally { await entry.close(); }
          }
        }
      }
      if (state === 'failed') {
        await receipt.scrollIntoViewIfNeeded();
        await page.screenshot({path:join(output,kind+'-failed-390.png')});
        await card.screenshot({path:join(output,kind+'-dates-390.png')});
      }
    }
    await update(7.5, 'success', [listing(kind, iso(7.5,1), initialPrice, false, '-two')]);
    await heading('Sync succeeded · 1 new listing saved');
    await expect(card).toHaveCount(2);
    await expect(card.filter({hasText:'-two'}).locator('.project-listing-dates')).toHaveCount(0);
    // Simulate only a damaged receipt in the GET response. Actual retained cards stay visible.
    responseShape = 'damaged-receipt';
    await refresh.click();
    await heading('Sync status unknown');
    await expect(receipt).not.toContainText(/0 new listings/);
    await expect(card).toHaveCount(2);
    // An earlier worker returns the same listing evidence without the new projections.
    // Neither a previous success nor a previous material date remains on screen.
    responseShape = 'older-worker';
    const oldShapeRead = page.waitForResponse(r => r.url() === endpoint+'/'+kind+'-project' && r.request().method() === 'GET');
    await refresh.click();
    await oldShapeRead;
    await heading('Sync status unknown');
    await expect(receipt.locator('time')).toHaveCount(0);
    if(kind==='property') await expect(receipt).not.toContainText('No sync receipt'); else await expect(receipt).toContainText('No sync receipt is available to confirm success or failure.');
    await expect(receipt).not.toContainText(/0 new listings/);
    await expect(card).toHaveCount(2);
    await expect(dates).toHaveCount(0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
    assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
    console.log('PASS Projects → '+sectionName[kind]+' 390px: CLI receipts, legacy unknown, stale complete zero, partial/failed/skipped, distinct sourced dates; zero browser writes');
  } finally { await context.close(); }
}

let worker, browser;
try {
  await mkdir(output, {recursive:true});
  await writeFile(keyFile, key);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^FAMILYHUB_/i.test(name)));
  worker = spawn(process.execPath, ['apps/worker/dist/index.js'], {windowsHide:true,stdio:['ignore','ignore','pipe'],
    env:{...env,FAMILYHUB_WORKER_DATA:directory,FAMILYHUB_WORKER_HOST:host,
      FAMILYHUB_WORKER_PORT:String(port),FAMILYHUB_ALLOWED_ORIGINS:origin}});
  let ready = false, health = 'not checked', stderr = '';
  worker.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-2000); });
  for (let i = 0; i < 120 && worker.exitCode === null; i++) {
    try {
      const response = await fetch(endpoint+'/health',{headers:{'x-familyhub-key':key},signal:AbortSignal.timeout(750)});
      ready = response.ok; health = String(response.status);
    } catch (e) { health = e.cause?.code ?? e.name; }
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready,'Isolated worker startup: '+health+', exit '+worker.exitCode+' '+stderr.replaceAll(key,'[fixture]'));
  browser = await chromium.launch({headless:true, ...(process.platform === 'win32' ? {channel:'chrome'} : {})});
  for (const kind of ['property','vehicle']) await checkProject(browser, kind);
} finally {
  if (browser) await browser.close();
  if (worker?.pid && worker.exitCode === null && worker.signalCode === null) {
    const exited = once(worker,'exit', {signal:AbortSignal.timeout(5000)});
    worker.kill(); await exited;
  }
  await close(web);
  assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
  assert.ok(basename(directory).startsWith('fh-project-sync-browser-'));
  await rm(directory, {recursive:true, force:true});
}
