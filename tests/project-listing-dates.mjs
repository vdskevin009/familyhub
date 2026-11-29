import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
const cli = promisify(execFile);

/** Use the shipped intake CLI, the store's real HTTP route, and an isolated worker. */
export async function checkMaterialDates({ kind, fixture, endpoint, headers, input, keyFile }) {
  const project = new URL(endpoint);
  const card = async () => {
    const response = await fetch(project, { headers });
    assert.equal(response.status, 200);
    return (await response.json()).cards.find(value => value.listingId === fixture.listingId);
  };
  const apply = async record => {
    await writeFile(input, JSON.stringify([record]));
    const result = await cli(process.execPath, [
      `scripts/${kind}-ingest.mjs`, '--file', input, '--apply', '--endpoint', project.origin, '--key-file', keyFile
    ], { windowsHide: true });
    assert.equal(JSON.parse(result.stdout).verified, true);
  };
  assert.equal((await card()).materialUpdatedAt, null);
  assert.equal((await card()).listedOn, undefined);
  const listedOn = { value: '2026-11-13', sourceUrl: fixture.url, checkedAt: fixture.observedAt };
  const observed = (day, fields = {}) => ({ ...fixture, listedOn, id: `check-${day}`, observedAt: `2026-11-${day}T17:00:00Z`, ...fields });
  const repeat = observed(17, { priceCad: { ...fixture.priceCad, checkedAt: '2026-11-17T17:00:00Z', note: 'Same source fact checked again' } });
  await apply(repeat);
  assert.equal((await card()).materialUpdatedAt, null);
  assert.deepEqual((await card()).listedOn, listedOn);

  const price = observed(18, { priceCad: { ...fixture.priceCad, value: fixture.priceCad.value - 100, checkedAt: '2026-11-18T16:59:00Z' } });
  await apply(price);
  assert.equal((await card()).materialUpdatedAt, price.observedAt);
  await apply(price);
  assert.equal((await card()).materialUpdatedAt, price.observedAt);

  const noChange = { ...price, id: 'unchanged', observedAt: '2026-11-19T17:00:00Z', priceCad: { ...price.priceCad, checkedAt: '2026-11-19T17:00:00Z' } };
  delete noChange.listedOn;
  await apply(noChange);
  assert.equal((await card()).materialUpdatedAt, price.observedAt);
  assert.deepEqual((await card()).listedOn, listedOn, 'a later check without a publication date cannot invent or erase it');

  const photo = { ...noChange, id: 'photo', observedAt: '2026-11-20T17:00:00Z', primaryPhoto: {
    url: 'https://image.example.test/first.jpg', sourceUrl: fixture.url, checkedAt: '2026-11-20T17:00:00Z', attribution: 'Synthetic source' } };
  await apply(photo);
  assert.equal((await card()).materialUpdatedAt, photo.observedAt);
  const sold = { ...photo, id: 'sold', observedAt: '2026-11-21T17:00:00Z', status: 'sold',
    statusEvidence: { ...fixture.statusEvidence, value:'sold', checkedAt:'2026-11-21T17:00:00Z' } };
  await apply(sold);
  assert.equal((await card()).materialUpdatedAt, sold.observedAt);
  const old = { ...photo, id: 'late-delivery', observedAt: '2026-11-20T18:00:00Z' };
  await apply(old);
  assert.equal((await card()).materialUpdatedAt, sold.observedAt);
}

export function checkMaterialEvidence({fixture,validate,dates}) {
  const listed = value => ({ value, sourceUrl: fixture.url, checkedAt: fixture.observedAt });
  assert.throws(() => validate({ ...fixture, listedOn: { ...listed('2026-11-01'), sourceUrl: 'https://example.test/another-listing' } }));
  for (const day of ['2026-02-31','2026-11-20','2026-11-01T00:00:00Z'])
    assert.throws(() => validate({ ...fixture, listedOn: listed(day) }));
  assert.throws(() => validate({ ...fixture, listedOn: { ...listed('2026-11-01'), checkedAt:'2026-11-20T12:00:00Z' } }));
  const priced = (id, observedAt, value, checkedAt=observedAt) => validate({
    ...fixture, id, observedAt, priceCad: value===null
      ? {value:null,sourceUrl:null,checkedAt:null,note:'Not observed'}
      : {...fixture.priceCad,value,checkedAt}
  });
  const base = validate(fixture), first = fixture.priceCad.value;
  const a = '2026-11-18T10:00:00Z', b = '2026-11-19T10:00:00Z', c = '2026-11-20T10:00:00Z';
  const changed = priced('a',a,first-100);
  const stamp = (history,now=c) => dates(history,new Date(now)).materialUpdatedAt;
  assert.equal(stamp([base, changed, priced('b',b,null), priced('c',c,first-100)]),a, 'return of the same known fact is not a new change');
  assert.equal(stamp([base, changed, priced('b',b,first-200,fixture.observedAt)]),null, 'older evidence cannot date a new conflicting displayed price');
  assert.equal(stamp([base, changed, priced('b',b,first-200), priced('c',b,first-300)]),null, 'two conflicting snapshots at one instant have no known order');
  assert.equal(stamp([base,changed],fixture.observedAt),null, 'a future current observation cannot establish an already observed change');
  const inconsistentListed = [
    validate({...fixture,listedOn:listed('2026-11-10')}),
    validate({...fixture,id:'another',observedAt:a,listedOn:listed('2026-11-11')})
  ];
  assert.equal(dates(inconsistentListed,new Date(c)).listedOn,undefined);
}
