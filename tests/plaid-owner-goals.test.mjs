import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preparePlaidOwnerGoalsFixture} from './plaid-owner-goals-fixture.mjs';
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'fh-plaid-goals-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  return preparePlaidOwnerGoalsFixture(dir);
}
const group=(v,kind)=>v.unallocatedTransfers.find(s=>s.kind===kind)?.sourcePersonalGoal;
test('actual Goals reader counts exact outgoing originals once by kind without assigning them to an unproved beneficiary',async t=>{
  const f=await fixture(t), result=await f.read();
  assert.equal(group(result,'rrsp').sentCents,9341);assert.equal(group(result,'rrsp').payments.length,3);
  assert.equal(group(result,'resp').sentCents,6190);assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,7080);
  assert.equal(result.tfsaTransfers.from,'2026-01-01');assert.equal(result.tfsaTransfers.through,'2026-11-29');
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.status,'partial');assert.equal(result.tfsaTransfers.sourcePersonalGoal.remainingCents,null);
  assert.equal(result.tfsaTransfers.personalGoalCents,undefined);
  assert.ok(result.plans.every(p=>p.sourcePersonalGoal.sentCents===null));
  const json=JSON.stringify(result);for(const token of ['FIXTURE RETIREMENT','YX42','Fiction Trust',f.proof.pages[0]])assert.ok(!json.includes(token));
});
test('owner-attested personal RRSP scope preserves both separate debits and removes them from the generic group',async t=>{
  const f=await fixture(t);
  Object.assign(f.config.plans.find(p=>p.kind==='rrsp'),{sourceOwnerId:'fiction-owner',beneficiaryId:'fiction-owner'});
  f.proof.accounts[0].ownerId='fiction-owner';await f.seal();await f.save();
  const result=await f.read(), personal=result.plans.find(p=>p.kind==='rrsp').sourcePersonalGoal;
  assert.equal(personal.sentCents,8080);assert.equal(personal.payments.length,2);
  assert.equal(group(result,'rrsp').sentCents,1261);assert.equal(personal.remainingCents,null);
  assert.deepEqual(await f.read(),result);
});
test('duplicate evidence, modified active rows, missing seal and issuer mismatch each yield unknown',async t=>{
  const f=await fixture(t);
  const fails=async()=>{const v=await f.read();assert.equal(v.tfsaTransfers.sourcePersonalGoal.status,'unavailable');
    assert.equal(v.tfsaTransfers.sourcePersonalGoal.sentCents,null);assert.equal(v.unallocatedTransfers.length,0);};
  f.proof.rows.push(f.proof.rows[0]);await f.seal();await fails();f.proof.rows.pop();
  f.proof.institution='Other Bank';await f.seal();await fails();f.proof.institution='Fiction Trust';await f.seal();
  const label=f.canonical[0].description;f.canonical[0].description='FIXTURE SAVINGS';await fails();f.canonical[0].description=label;
  await writeFile(join(f.directory,'contributions','plaid-owner-proof.sha256'),'f'.repeat(64));await fails();
});
test('unmatched account identity, partial source, duplicate flag and conflicting household decisions remain conservative',async t=>{
  const f=await fixture(t);
  f.canonical[4].duplicateCandidate=true; f.state.decisions[f.canonical[3].id]={nature:'expense',category:'travel',note:'',updatedAt:'2026-11-29'};
  const result=await f.read();assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,null);
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.status,'partial');assert.equal(group(result,'resp'),undefined);
  f.proof.accounts[0].identitySha256='f'.repeat(64);await f.seal();
  assert.equal((await f.read()).tfsaTransfers.sourcePersonalGoal.status,'unavailable');
});
test('product-level tracking survives missing personal plans without creating a target',async t=>{
  const f=await fixture(t);
  await rm(join(f.directory,'contributions','config.json'));
  const result=await f.read();assert.deepEqual(result.plans,[]);
  assert.equal(group(result,'rrsp').sentCents,9341);
  assert.equal(result.tfsaTransfers.sourcePersonalGoal.sentCents,7080);
  assert.equal(result.tfsaTransfers.personalGoalCents,undefined);
});
