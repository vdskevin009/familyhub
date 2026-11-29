import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { captureFinancesTransactions, CaptureFailure } from '../apps/worker/src/finances-transaction-capture.ts';
import { normalizeTransactionPages, transactionPageCycle } from '../apps/worker/src/finance-transaction-pages.ts';

const stamp='2031-06-28T14:00:00.000Z';
const query={query_type:'transactions',date:{op:'between',val:['2031-06-01','2031-06-28']},include_transfers:true,limit:4};
const coverage={dataset:'transactions',availability:'ready',state:'full_history',is_complete_for_query:true,warning_codes:[]};
const accounts=[{item_id:'private-institution-a',account_id:'private-account-a'},{item_id:'private-institution-b',account_id:'private-account-b'}];
const linked={collectedAt:stamp,rawLinkedAccounts:{isError:false,structuredContent:{coverage:[coverage],
  institutions:accounts.map(a=>({accounts:[a],item_id:a.item_id,status:'linked',account_coverage:{...coverage,dataset:'accounts',state:'complete'}}))}}};
const options={maxPages:8,maxRows:32,timeoutMs:30000};
const row=(n,account=0)=>({...accounts[account],transaction_id:'private-transaction-'+n,date:'2031-06-24',amount:n,iso_currency_code:'CAD',pending:false,name:'private-description-'+n});
const inline=(rows,next=null)=>({items:rows,coverage,result_count:rows.length,has_more:next!==null,next_cursor:next});
const missing=(count,next=null)=>({coverage,result_count:count,has_more:next!==null,next_cursor:next});
const file=(count,next=null)=>({...missing(count,next),file_id:'private-file-ref',file_name:'private-attachment.csv',items:[row(603)],preview_truncated:true});
function csv(r) { return Buffer.from(Object.keys(r).join(',')+'\r\n'+Object.values(r).join(',')+'\r\n'); }
function harness(get) {
  const requests=[], journal=[], retained=[], traces=[], order=[];
  const deps={now:()=>Date.parse(stamp),query:async(request,signal)=>{assert.ok(signal instanceof AbortSignal); requests.push(request);order.push('query');return get(request);},
    retain:async entry=>{journal.push(entry);order.push('retain');},
    materialize:async reference=>{order.push('materialize');return {...reference,bytes:csv(row(1))};},
    retainVerifiedExport:async(receipt,request)=>{retained.push({receipt,request});order.push('retain-bytes');},
    trace:event=>traces.push(event)};
  return {deps,requests,journal,retained,traces,order};
}
const run=(h,extra={})=>captureFinancesTransactions(query,linked,h.deps,{...options,...extra});

test('bind before first request, retain original CSV and native inline, keep previews out of handoff and logs',async()=>{
  const h=harness(({page})=>page===1?file(1,'private-cursor'):inline([row(2,1)]));
  let time=Date.parse(stamp);h.deps.now=()=>++time;
  const collection=await run(h), n=normalizeTransactionPages(collection), expectedCycle=transactionPageCycle(linked);
  assert.deepEqual(n.reasons,[]);assert.deepEqual(n.rows.map(r=>r.amount),[1,2]);assert.deepEqual(n.pageReceived,[1,1]);
  assert.deepEqual(h.order,['query','retain','materialize','retain-bytes','query','retain']);
  assert.deepEqual(h.requests.map(r=>[r.attempt,r.page,r.cursor,r.query.cursor,r.cycleId]),[
    [1,1,null,null,expectedCycle],[1,2,'private-cursor','private-cursor',expectedCycle]]);
  assert.equal(h.journal[0].result.items[0].amount,603); assert.equal(collection.pages[0].result.items[0].amount,603);
  assert.equal(h.journal[1].retrievedAt,collection.retrievedAt); assert.ok(collection.pages[0].collectedAt<collection.pages[1].collectedAt);
  const bytes=csv(row(1)), encoded=collection.pages[0].csv, receipt=h.retained[0].receipt;
  assert.equal(encoded.base64,bytes.toString('base64'));assert.equal(encoded.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(receipt.fileName,encoded.fileName);assert.equal(receipt.sha256,encoded.sha256);assert.equal(receipt.byteCount,bytes.length);
  assert.deepEqual(Buffer.from(receipt.bytes),bytes);
  assert.deepEqual(h.traces.filter(e=>e.stage==='import-handoff').map(e=>e.receivedRows),[1,1]);
  assert.deepEqual(h.traces.filter(e=>e.page===1).map(e=>[e.stage,e.receivedRows]),
    [['connector-reply',null],['archive-received',null],['transfer-result-received',1],['materialized-on-disk',1],['import-handoff',1]]);
  assert.deepEqual(h.traces.filter(e=>e.page===2).map(e=>[e.stage,e.receivedRows]),
    [['connector-reply',1],['archive-received',1],['import-handoff',1]]);
  assert.doesNotMatch(JSON.stringify(h.traces),/private-|file_name|rawLinkedAccounts/);
});
test('unavailable file P1 retains original response and P2 valid rows, without consuming embedded preview',async()=>{
  const h=harness(({page})=>page===1?file(4,'private-cursor'):inline([row(6,1)]));
  h.deps.materialize=async()=>{throw Error('private-transfer-error')};
  const result=normalizeTransactionPages(await run(h));
  assert.equal(h.requests.length,2);assert.equal(result.expected,5);assert.equal(result.received,1);assert.equal(result.rows[0].amount,6);
  assert.deepEqual(result.pageReceived,[null,1]);assert.ok(result.reasons.includes('missing-rows'));
  assert.equal(h.retained.length,0);assert.equal(h.journal.length,2);
  assert.doesNotMatch(JSON.stringify(h.traces),/private-/);
});
test('bound export materializer returns original bytes; reconstructed or mismatched results cannot import previews',async()=>{
  for(const materialize of [
    async ref=>({...ref,rows:[row(12)],sha256:'a'.repeat(64),byteCount:100}),async ref=>({...ref,fileId:'different',bytes:csv(row(1))}),
    async ref=>({...ref,fileName:'other.csv',bytes:csv(row(1))})]) {
    const h=harness(()=>file(1));h.deps.materialize=materialize;
    const result=normalizeTransactionPages(await run(h));assert.equal(result.received,0);assert.ok(result.reasons.includes('missing-rows'));
    assert.equal(h.retained.length,0);
  }
});
test('incomplete terminal metadata remains an honest gap and a missing terminal preserves the received prefix',async()=>{
  const h=harness(({page})=>page===1?inline([row(3)],'private-continuation'):missing(4));
  const partial=normalizeTransactionPages(await run(h)); assert.equal(partial.expected,5);assert.equal(partial.received,1);
  assert.ok(partial.reasons.includes('missing-rows'));
  const interrupted=harness(({page})=>{if(page===1)return inline([row(4)],'private-next');throw Error('private-source-error');});
  const r=normalizeTransactionPages(await run(interrupted));assert.equal(r.rows.length,1);assert.equal(r.expected,null);
  assert.ok(r.reasons.includes('pagination'));assert.equal(interrupted.journal.length,1);
});
test('bounded sequential retry restarts at null, preserves all filters and selects exactly one independent attempt',async()=>{
  const h=harness(({attempt,page})=>attempt===1 ? (page===1?inline([row(11)],'private-old'):missing(2))
    : (page===1?inline([row(12)],'private-new'):inline([row(13,1)])));
  const r=await run(h,{retryInlineLimit:2});
  assert.deepEqual(r.pages.flatMap(p=>p.result.items.map(x=>x.amount)),[12,13]);assert.deepEqual(normalizeTransactionPages(r).reasons,[]);
  assert.deepEqual(h.requests.map(x=>[x.attempt,x.page,x.query.limit,x.cursor]),[[1,1,4,null],[1,2,4,'private-old'],[2,1,2,null],[2,2,2,'private-new']]);
  for(const a of h.requests){assert.deepEqual(a.query.date,query.date);assert.equal(a.query.include_transfers,true);}
  assert.deepEqual(h.traces.filter(x=>x.stage==='import-handoff').map(x=>x.attempt),[2,2]);
});
test('when both attempts are partial choose the better verifiable posted coverage without splicing retries',async()=>{
  for(const firstBetter of [true,false]) {
    const more=[row(80),row(81,1)],less=[row(82)];const h=harness(({attempt,page})=>page===2?missing(3):
      inline((attempt===1)===firstBetter?more:less,'private-continuation'));
    const r=normalizeTransactionPages(await run(h,{retryInlineLimit:2}));assert.deepEqual(r.rows.map(x=>x.amount),[80,81]);
    assert.equal(r.expected,5);assert.ok(r.reasons.includes('missing-rows'));assert.equal(h.journal.length,4);
  }
});
test('a private archive failure aborts all handoff, even during recovery after a usable first attempt',async()=>{
  for(const byteFailure of [true,false]) {
    const h=harness(({attempt,page})=>attempt===1 ? (page===1?inline([row(7)],'private-next'):missing(1)) : file(1));
    if(byteFailure)h.deps.retainVerifiedExport=async()=>{throw Error('private-archive');};
    else h.deps.retain=async({request})=>{if(request.attempt===2)throw Error('private-archive')};
    await assert.rejects(run(h,{retryInlineLimit:2}),e=>e instanceof CaptureFailure&&e.step==='archive'&&!/private/.test(e.message));
    assert.equal(h.traces.some(e=>e.stage==='import-handoff'),false);assert.equal(h.requests.length,3);
  }
});
test('native owner archive errors thrown inside a transport remain fatal after a verified page',async()=>{
  for(const fromQuery of [true,false]) {
    const h=harness(({page})=>{
      if(page===1)return inline([row(1)],'private-next');
      if(fromQuery)throw new CaptureFailure('archive');
      return file(1);
    });
    h.deps.materialize=async()=>{throw new CaptureFailure('archive');};
    await assert.rejects(run(h,{retryInlineLimit:2}),e=>e instanceof CaptureFailure&&e.step==='archive');
    assert.equal(h.requests.length,2); assert.equal(h.traces.at(-1).errorClass,'archive');
    assert.equal(h.traces.some(e=>e.stage==='import-handoff'||e.attempt===2),false);
    assert.doesNotMatch(JSON.stringify(h.traces),/private-/);
  }
});
test('over-limit results and empty continuation pages keep valid records but cannot establish complete coverage',async()=>{
  const tooMany=harness(()=>inline([row(11),row(12,1)]));
  const c=await captureFinancesTransactions({...query,limit:1},linked,tooMany.deps,options);
  const a=normalizeTransactionPages(c);
  assert.equal(a.received,2); assert.equal(a.rows.length,2); assert.ok(a.reasons.includes('coverage'));
  const h=harness(({page})=>page===1 ? inline([],'private-next') : inline([row(3)]));
  const partial=normalizeTransactionPages(await run(h));
  assert.equal(partial.rows.length,1); assert.ok(partial.reasons.includes('pagination'));
  assert.deepEqual(h.traces.filter(e=>e.page===1).map(e=>[e.stage,e.receivedRows]),
    [['connector-reply',0],['archive-received',0],['import-handoff',0]]);
});
test('a wrong export count or a metadata-only page is unknown at every trace stage',async()=>{
  const h=harness(({page})=>page===1 ? file(2,'private-next') : missing(0));
  const partial=normalizeTransactionPages(await run(h));
  assert.equal(partial.received,0);assert.ok(partial.reasons.includes('missing-rows'));
  assert.ok(h.traces.every(e=>e.receivedRows===null));
  assert.ok(h.traces.some(e=>e.stage==='failed'&&e.errorClass==='invalid-evidence'));
  assert.doesNotMatch(JSON.stringify(h.traces),/private-/);
});
test('source unavailability returns a redacted failure after permitted retries; no empty collection is manufactured',async()=>{
  for(const failReply of [()=>{throw Error('private-source')},()=>({is_error:true}),()=>null]) {
    const h=harness(failReply);
    await assert.rejects(run(h,{retryInlineLimit:2}),e=>e instanceof CaptureFailure&&e.step==='source'&&!/private/.test(e.message));
    assert.equal(h.requests.length,2);assert.equal(h.traces.some(e=>e.stage==='import-handoff'),false);
  }
  const h=harness(()=>inline([]));const empty=normalizeTransactionPages(await run(h,{retryInlineLimit:2}));
  assert.equal(empty.expected,0);assert.deepEqual(empty.reasons,[]);assert.equal(h.requests.length,1);
});
test('invalid scope makes no call, a common deadline retains a usable prefix without an overlapping retry',async()=>{
  const h=harness(()=>inline([row(1)]));
  await assert.rejects(captureFinancesTransactions({...query,account_id:{op:'in',val:['private-account-a']}},linked,h.deps,options));
  assert.equal(h.requests.length,0);
  let time=Date.parse(stamp), active=0, maxActive=0;h.deps.now=()=>time;
  h.deps.query=async({page})=>{active++;maxActive=Math.max(maxActive,active);await Promise.resolve();active--;
    if(page===1){time+=25;return inline([row(1)],'private-next');}throw Error('Unexpected call');};
  const r=normalizeTransactionPages(await run(h,{timeoutMs:10,retryInlineLimit:2}));
  assert.equal(maxActive,1);assert.deepEqual(r.rows.map(r=>r.amount),[1]);assert.ok(r.reasons.includes('pagination'));
});
