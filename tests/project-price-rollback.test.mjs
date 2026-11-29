import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NotificationLibrary } from '../apps/worker/dist/notification-library.js';
import { changedEvidence, projectEvidence, projectNow } from './actionable-notification-fixture.mjs';
import { pushFixture } from './notification-fixture.mjs';

const run = promisify(execFile);
// Exact released #321 source. CI fetches its ancestors so rollback coverage cannot silently skip.
const previous = '87edaffc0ee4d9577f01124224de5fb1387adc9b';
async function loadPreviousLibrary(dir) {
  const archive = join(dir, 'source.tar');
  await run('git', ['archive', '--format=tar', '--output', archive, previous,
    'apps/worker/src', 'apps/worker/package.json', 'apps/worker/tsconfig.json']);
  await run('tar', ['-xf', archive, '-C', dir]);
  const source = join(dir, 'apps/worker');
  assert.match(await readFile(join(source, 'src/index.ts'), 'utf8'), /const version = "2\.30\.3"/);
  await run(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', join(source, 'tsconfig.json')]);
  return (await import(pathToFileURL(join(source, 'dist/notification-library.js')).href)).NotificationLibrary;
}

test('released 2.30.3 → new → 2.30.3 → new preserves preferences, devices, both histories and read decisions', async () => {
  // A descendant of this repository root also resolves its already-installed compiler dependencies.
  const dir = await mkdtemp(resolve('.project-price-rollback-'));
  try {
    const PreviousLibrary = await loadPreviousLibrary(dir);
    const file = join(dir, 'synthetic-notifications.json');
    const disk = async () => JSON.parse(await readFile(file, 'utf8'));
    const { config, subscription } = pushFixture();
    const transports = [];
    const open = Library => new Library(file, async () => config, async (_sub, id) => {
      transports.push(id);
      return 'accepted';
    });
    const previousLibrary = open(PreviousLibrary);
    const collections = [{ id: 'synthetic', label: 'Synthetic collection', state: 'error' }];
    let view = await previousLibrary.scan({ collections, projects: { property: { observations: [] } } }, [], projectNow);
    const collection = view.events.find(e => e.kind === 'collection');
    view = await previousLibrary.mutate({ action: 'preferences', expectedRevision: view.revision,
      preferences: { ...view.preferences, weekly: false, 'new-property': true } }, projectNow);
    const property = projectEvidence('property', 1250000);
    view = await previousLibrary.scan({ collections, projects: { property } }, [], projectNow);
    const actionable = view.events.find(e => e.kind === 'new-property');
    assert.ok(collection && actionable);
    await previousLibrary.mutate({ action: 'enroll', expectedRevision: view.revision, permission: 'granted',
      label: 'Synthetic phone', subscription, publicKey: config.publicKey }, projectNow);
    const before = await disk();
    assert.equal(before.projectPriceAlerts, undefined);

    const upgraded = open(NotificationLibrary);
    // The two historical categories are intentionally absent from these source reads.
    // Rechecking a current 2.30.3-era event can legitimately refresh its translated wording.
    const scan = (lib, vehicle) => lib.scan({ projects: { vehicle } }, [], projectNow);
    view = await scan(upgraded, projectEvidence());
    assert.equal(view.events.filter(e => e.kind === 'project-price').length, 0);
    const vehicle = changedEvidence();
    view = await scan(upgraded, vehicle);
    const price = view.events.find(e => e.kind === 'project-price');
    assert.ok(price && !price.baseline && price.pushState === 'handled');
    view = await upgraded.mutate({ action: 'read', id: price.id, expectedRevision: view.revision }, projectNow);
    const upgradedDisk = await disk();
    assert.deepEqual(upgradedDisk.preferences, before.preferences);
    assert.deepEqual(upgradedDisk.devices, before.devices);
    assert.deepEqual(upgradedDisk.actionableAlerts.preferences, before.actionableAlerts.preferences);
    assert.deepEqual(upgradedDisk.actionableAlerts.events, before.actionableAlerts.events);
    assert.deepEqual(upgradedDisk.events, before.events);
    assert.ok(upgradedDisk.projectPriceAlerts.events[0].readAt);
    assert.ok(!upgradedDisk.initialized.includes('vehicles') && !upgradedDisk.initialized.includes('properties'));

    const rolledBack = open(PreviousLibrary);
    view = await rolledBack.read();
    assert.ok(view.events.every(e => e.kind !== 'project-price'));
    assert.ok(view.events.some(e => e.id === actionable.id));
    view = await rolledBack.mutate({ action: 'read', id: collection.id, expectedRevision: view.revision }, projectNow);
    view = await rolledBack.mutate({ action: 'preferences', expectedRevision: view.revision,
      preferences: { ...view.preferences, weekly: true, 'new-property': false, 'open-claim': true } }, projectNow);
    const latest = structuredClone(vehicle);
    latest.observations.push(projectEvidence('vehicle', 25500, '2026-11-23T13:00:00Z').observations[0]);
    await scan(rolledBack, latest);
    const afterRollback = await disk();
    assert.deepEqual(afterRollback.projectPriceAlerts, upgradedDisk.projectPriceAlerts);
    assert.deepEqual(afterRollback.devices, before.devices);

    const restored = open(NotificationLibrary);
    view = await scan(restored, latest);
    assert.ok(view.preferences.weekly && view.preferences['open-claim']);
    assert.equal(view.preferences['new-property'], false);
    assert.ok(view.events.find(e => e.id === collection.id).readAt);
    assert.ok(view.events.some(e => e.id === actionable.id));
    assert.equal(view.events.find(e => e.id === price.id).readAt, price.readAt ?? projectNow.toISOString());
    const ids = view.events.filter(e => e.kind === 'project-price').map(e => e.id);
    assert.equal(new Set(ids).size, 2);
    view = await scan(open(NotificationLibrary), latest);
    assert.deepEqual(view.events.filter(e => e.kind === 'project-price').map(e => e.id), ids);
    assert.deepEqual((await disk()).devices, before.devices);
    assert.deepEqual(transports, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
