/** Built PWA and private notification model with synthetic listings. All paired requests are intercepted. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { NotificationLibrary, notificationClientSnapshot } from '../../worker/dist/notification-library.js';
import { changedEvidence, projectEvidence, projectNow, projectSnapshot } from '../../../tests/actionable-notification-fixture.mjs';

const root = resolve('apps/web/dist'), output = resolve('output/playwright/project-notices');
const temp = await mkdtemp(join(tmpdir(), 'familyhub-price-notices-'));
await mkdir(output, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname.replace(/^\/familyhub\//, '/');
  const file = resolve(root, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
  if (!file.startsWith(root + sep)) return response.writeHead(403).end();
  try {
    const bytes = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/familyhub/`, api = 'https://synthetic-worker.invalid';
const screenshots = [], observations = [], pageErrors = [], unexpected = [];
let browser, pushes = 0;
try {
  browser = await chromium.launch({ channel: process.env.FAMILYHUB_TEST_BROWSER_CHANNEL, headless: true });
  for (const width of [320, 390, 768, 1440]) {
    const library = new NotificationLibrary(join(temp, String(width), 'notifications.json'), async () => null, async () => { pushes++; return 'accepted'; });
    const initial = { vehicle: projectEvidence(), property: projectEvidence('property', 1500000) };
    const changed = { vehicle: changedEvidence(), property: changedEvidence('property', 1475000) };
    const source = JSON.stringify(changed);
    await library.scan({ projects: initial }, [], projectNow);
    assert.equal((await library.read()).events.filter(e => e.kind === 'project-price').length, 0);
    await library.scan({ projects: changed }, [], projectNow);
    await library.scan({ projects: changed }, [], projectNow);
    assert.equal((await library.read()).events.filter(e => e.kind === 'project-price').length, 2);
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.clock.install({ time: projectNow });
    page.on('pageerror', e => pageErrors.push(e.message));
    await context.addInitScript(endpoint => localStorage.setItem('familyhub.worker.v1', JSON.stringify({ Endpoint: endpoint, ApiKey: 'synthetic-only' })), api);
    let legacy = false, empty = false, unavailable = false, mutations = 0;
    let vehicleSnapshot = projectSnapshot('vehicle', changed.vehicle);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === new URL(base).origin) return route.continue();
      if (url.origin !== api) { unexpected.push(url.origin); return route.abort(); }
      const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (request.method() === 'OPTIONS') return reply({});
      if (url.pathname === '/notifications') {
        assert.equal(url.searchParams.get('actionAlerts'), '1');
        assert.equal(url.searchParams.get('projectPrices'), '1');
        if (unavailable) return reply({ error: 'Synthetic service unavailable' }, 503);
        let snapshot;
        if (request.method() === 'POST') {
          const command = request.postDataJSON();
          assert.ok(['read', 'project-price-push'].includes(command.action));
          if (command.action === 'read') mutations++;
          snapshot = await library.mutate(command, projectNow);
        } else {
          assert.equal(request.method(), 'GET');
          snapshot = await library.read();
        }
        const response = notificationClientSnapshot(snapshot, true, !legacy);
        if (empty) response.events = [];
        return reply(response);
      }
      assert.equal(request.method(), 'GET');
      if (url.pathname === '/vehicle-project') return reply(vehicleSnapshot);
      if (url.pathname === '/property-project') return reply(projectSnapshot('property', changed.property));
      if (url.pathname === '/health') return reply({ status: 'ok', version: legacy ? '2.30.3' : '2.30.6', capabilities: [] });
      return reply({}, 404);
    });

    const cards = page.locator('article[data-kind="project-price"]');
    const cardFor = kind => cards.filter({ has: page.locator('a[href$="record=synthetic-' + kind + '"]') });
    const heading = () => page.getByRole('heading', { name: 'Notifications', exact: true }).waitFor();
    const fits = async () => assert.equal(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('dialog[open]')].every(dialog => dialog.scrollWidth <= dialog.clientWidth + 1)), true);
    const capture = async name => {
      if (width !== 390) return;
      const filename = name + '-390.png';
      await page.screenshot({ path: join(output, filename) });
      screenshots.push(filename);
    };

    const openNotifications = async () => {
      assert.equal(await page.getByRole('button', { name: 'Open notifications', exact: true }).count(), 0);
      await page.getByRole('button', { name: 'More', exact: true }).filter({ visible: true }).click();
      await page.getByRole('button', { name: /^Notifications\b/ }).click();
    };
    await page.goto(base);
    await openNotifications();
    await heading();
    await cards.nth(1).waitFor();
    await fits();
    await capture('after-mobile');
    await page.getByRole('button', {name:'Preferences',exact:true}).click();
    const priceToggle=page.getByRole('checkbox',{name:'Price changes on followed listings'});
    await priceToggle.waitFor();
    assert.equal(await priceToggle.isChecked(),false);
    await priceToggle.click();
    await page.getByRole('checkbox', {name:'Price changes on followed listings', checked:true}).waitFor();
    assert.equal((await library.read()).projectPricePushEnabled,true);
    await priceToggle.click();
    await page.getByRole('checkbox', {name:'Price changes on followed listings', checked:false}).waitFor();
    assert.equal((await library.read()).projectPricePushEnabled,false);
    await page.keyboard.press('Escape');
    for (const kind of ['vehicle', 'property']) {
      const card = cardFor(kind), snapshot = projectSnapshot(kind, changed[kind]).cards[0];
      await card.getByText('Sources and context', { exact: true }).click();
      await card.getByText('This notice appears only in FamilyHub.', { exact: true }).waitFor();
      const evidence = await card.locator('.notification-source-detail').innerText();
      const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', dateStyle: 'medium', timeStyle: 'short' });
      const [earlier, latest] = changed[kind].observations.map(observation => observation.priceCad);
      const previousFact = money.format(earlier.value) + ' (checked ' + date.format(new Date(earlier.checkedAt)) + ')';
      const latestFact = money.format(latest.value) + ' (checked ' + date.format(new Date(latest.checkedAt)) + ')';
      assert.ok(evidence.includes(previousFact + ' to ' + latestFact), 'Each asking price is paired with its own observed date');
      for (const label of ['Earlier asking price', 'Latest asking price']) {
        assert.equal(await card.getByRole('link', { name: label, exact: true }).getAttribute('href'), snapshot.url);
      }
      const open = card.getByRole('link', { name: 'Open record', exact: true });
      await card.scrollIntoViewIfNeeded();
      await fits(); await capture('evidence-' + kind);
      await open.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name: snapshot.title ?? snapshot.address, exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('record'), snapshot.listingId);
      await fits(); await capture('destination-' + kind);
      await page.keyboard.press('Escape');
      await page.waitForFunction(id => document.activeElement?.id === id, 'project-listing-' + snapshot.listingId);
      assert.equal(await page.getByRole('dialog').count(), 0);
      await openNotifications();
      await cards.nth(1).waitFor();
    }
    await cardFor('vehicle').getByRole('button', { name: 'Mark as read' }).click();
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await cardFor('vehicle').getByText('Read', { exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await cardFor('vehicle').getByText('Read', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Preferences' }).click();
    const settings = page.getByRole('dialog');
    await settings.getByRole('checkbox', { name: 'Claims open for at least 14 days' }).waitFor();
    assert.equal(await settings.getByRole('checkbox', { name: 'Price changes on followed listings' }).isChecked(), false);
    await page.keyboard.press('Escape');
    for (const kind of ['vehicle', 'property']) {
      await page.goto(base + '?view=' + kind + '&record=missing-synthetic');
      await page.getByText('This listing is no longer in the selection.', { exact: true }).waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
    }
    legacy = true;
    await openNotifications();
    await page.getByText('Update the PC service to see price changes for followed listings.', { exact: true }).waitFor();
    assert.equal(await cards.count(), 0);
    await fits(); await capture('old-worker');
    legacy = false; empty = true;
    await page.reload();
    await page.getByText('Nothing new needs action', { exact: true }).waitFor();
    await fits(); await capture('empty');
    unavailable = true;
    await page.reload();
    await page.getByRole('alert').waitFor();
    await fits(); await capture('error');
    unavailable = false; empty = false;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await cards.nth(1).waitFor();
    assert.equal(mutations, 1);
    assert.equal(JSON.stringify(changed), source);
    // Exercise the same scanner that writes the bell's history, without enrolling any device.
    const feeSubjects = ['documented-zero', 'over-budget', 'unknown-fees'];
    const vehicles = feeSubjects.flatMap((model, group) => [27000, 30500, 31000, 31500].map((price, index) => {
      const row = projectEvidence('vehicle', price).observations[0];
      row.listingId = model + '-' + index;
      row.id = 'observation-' + row.listingId;
      row.url = 'https://example.invalid/' + row.listingId;
      row.title = 'Example SUV · ' + model.replaceAll('-', ' ') + ' ' + index;
      for (const fact of Object.values(row)) {
        if (fact && typeof fact === 'object' && fact.sourceUrl) fact.sourceUrl = row.url;
      }
      row.model.value = model;
      row.awd = {...row.used};
      const fees = index === 0 ? [0, 3300, null][group] : 0;
      row.mandatoryFeesCad = fees === null ? {...row.accidentHistory} : {...row.priceCad, value:fees};
      return row;
    }));
    const proof = {observations:vehicles, followingHistory:[]};
    vehicleSnapshot = {followingRevision:0, cards:vehicles.map(row =>
      projectSnapshot('vehicle', {observations:[row], followingHistory:[]}, projectNow).cards[0])};
    const previous = await library.read();
    await library.mutate({action:'preferences',expectedRevision:previous.revision,
      preferences:{...previous.preferences, 'new-vehicle':true}},projectNow);
    await library.scan({projects:{vehicle:proof}}, [], projectNow);
    await library.scan({projects:{vehicle:proof}}, [], projectNow);
    await page.goto(base);
    await openNotifications();
    await heading();
    await page.getByRole('button', {name:'History',exact:true}).click();
    const vehicleNotices = page.locator('article[data-kind="new-vehicle"]');
    const qualified = vehicleNotices.filter({has:page.locator('a[href$="record=documented-zero-0"]')});
    await qualified.waitFor();
    const actualIds = await vehicleNotices.getByRole('link', {name:'Open record'}).evaluateAll(links =>
      links.map(link => new URL(link.href).searchParams.get('record')).sort());
    assert.deepEqual(actualIds, ['documented-zero-0'], 'Unconfirmed fees and a documented budget overrun must not be advertised as a match.');
    await qualified.locator('.notification-evidence summary').click();
    const detail = await qualified.locator('.notification-source-detail').innerText();
    assert.match(detail, /within budget/i);
    assert.match(detail, /mandatory fees/i);
    await qualified.scrollIntoViewIfNeeded();
    await fits();
    if (width <= 390) await qualified.screenshot({path:join(output,'after-vehicle-notice-'+width+'.png')});
    await qualified.getByRole('link',{name:'Open record'}).focus();
    await page.keyboard.press('Enter');
    const destination = vehicles[0];
    await page.getByRole('dialog',{name:destination.title,exact:true}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('record'),destination.listingId);
    await page.keyboard.press('Escape');
    await page.waitForFunction(id=>document.activeElement?.id === id, 'project-listing-'+destination.listingId);
    const expectedBudgets = [/27,000.*Matches/, /30,300.*Does not match/, /mandatory fees are needed/];
    for (const [group, subject] of feeSubjects.entries()) {
      const row = vehicles.find(listing => listing.listingId === subject + '-0');
      const vehicleCard = page.locator('.property-card').filter({has:page.getByRole('button',{name:row.title,exact:true})});
      await vehicleCard.getByRole('button',{name:/Rating for/}).click();
      const assessment = page.getByRole('region',{name:'Rating breakdown'});
      const budget = assessment.locator('li').filter({hasText:'All-in price vs. budget'});
      await budget.waitFor();
      assert.match(await budget.innerText(), expectedBudgets[group]);
      await budget.scrollIntoViewIfNeeded();
      await fits();
      if (width <= 390 && group < 2) await page.getByRole('dialog').screenshot({path:join(output,'after-vehicle-rating-'+subject+'-'+width+'.png')});
      await page.keyboard.press('Escape');
    }
    console.log('PASS fee-aware vehicle bell, one alert after replay and keyboard destination at '+width+'px: '+actualIds.join(','));
    observations.push({ width, uniqueChanges: 2, exactRecords: 2, readPersisted: true, missingLegacyEmptyErrorRecovery: true });
    await context.close();
    console.log('PASS followed listing price notices, evidence and exact record navigation at ' + width + ' px');
  }
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpected, []);
  assert.equal(pushes, 0);
  await writeFile(join(output, 'acceptance.json'), JSON.stringify({ browser: browser.version(), fixtureTime: projectNow, observations, screenshots, externalRequests: unexpected.length, providerCalls: pushes }, null, 2));
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
