import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { normalizeTransactionPages, transactionPageCycle } from '../apps/worker/src/finance-transaction-pages.ts';
import { parseNativeFinanceCsv } from '../apps/worker/src/finance-cloud-native.ts';

const from = '2030-04-01', through = '2030-04-30', retrievedAt = '2030-04-30T20:00:00Z';
const accounts = [{item_id:'fiction-one',account_id:'bank'}, {item_id:'fiction-two',account_id:'card'}];
const query = {query_type:'transactions', date:{op:'between',val:[from,through]}, include_transfers:true, limit:400};
const coverage = {dataset:'transactions', availability:'ready', state:'full_history', is_complete_for_query:true, warning_codes:[]};
const row = (n, account = 0) => ({...accounts[account], transaction_id:'fiction-'+n, date:'2030-04-18',
  iso_currency_code:'CAD', amount:9.99, normalized_amount:-9.99, pending:false, name:'Fiction', merchant_name:null});
const page = rows => ({query, requestCursor:null, result:{coverage, result_count:rows.length, has_more:false, items:rows}});
function collection(pages) {
  const linked = {collectedAt:retrievedAt,rawLinkedAccounts:{isError:false,structuredContent:{
    institutions:[{accounts,status:'linked',account_coverage:{...coverage,dataset:'accounts',state:'complete'}}],coverage:[coverage]}}};
  const cycleId = transactionPageCycle(linked);
  return {from,through,retrievedAt,query,linkedAccounts:accounts,cycleId,linked:{...linked,cycleId},
    pages:pages.map(p=>({collectedAt:retrievedAt,cycleId,...p}))};
}
function chain(...pages) {
  return pages.map((page, i) => ({...page, query:{...query,...(i ? {cursor:'next-'+i} : {})},requestCursor:i?'next-'+i:null,
    result:{...page.result,has_more:i+1<pages.length,next_cursor:i+1<pages.length?'next-'+(i+1):null}}));
}
const columns = ['item_id','account_id','transaction_id','date','iso_currency_code','amount','normalized_amount','pending','name'];
const csvText = rows => '\uFEFF' + [columns.join(','), ...rows.map(r => columns.map(c => (r[c] ?? '').toString())
  .map(v => '"' + v.replaceAll('"','""') + '"').join(','))].join('\r\n');
function exported(bytes, n) {
  const csv = {fileId:'file_example',fileName:'transactions.csv',sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
  return {query,requestCursor:null,csv,result:{file_id:csv.fileId,file_name:csv.fileName,result_count:n,has_more:false,coverage,
    preview_columns:['item_id','amount'],preview_rows:[['fiction-preview',41]]}};
}
const parse = pages => normalizeTransactionPages(collection(pages));
test('CSV and inline records share one path across linked institutions and exact cursors', () => {
  const first = row(1), second = {...row(2,1),name:'Fiction, "quoted"\nname'};
  const pages = chain(page([first]),exported(Buffer.from(csvText([second])),1));
  const result = parse(pages);
  assert.deepEqual(result.reasons,[]); assert.equal(result.expected,2); assert.equal(result.received,2);
  assert.equal(result.scopeKeys.length,2); assert.equal(result.invalid,0);
  assert.deepEqual(result.rows.map(r=>[r.transaction_id,r.account_id,r.name,r.amount]), [first,second].map(r=>[r.transaction_id,r.account_id,r.name,r.amount]));
  assert.deepEqual(result.pages.flatMap(p=>p.result.items),result.rows);
});
test('a historical CSV and summary without a bound original query cannot supply a refresh', () => {
  const p = exported(Buffer.from(csvText([row(1)])),1), source = collection([
    {result:{...p.result,has_more:true},csv:p.csv}, {result:{coverage,has_more:false,result_count:9}}
  ]);
  source.query={from,to:through,include_transfers:true,limit:400};
  delete source.cycleId; delete source.linked.cycleId;
  for(const p of source.pages) { delete p.cycleId; p.result.at=p.collectedAt; delete p.collectedAt; }
  assert.throws(()=>normalizeTransactionPages(source), /evidence is invalid/);
});
test('a broken request, receipt time, cycle or continuation retains only the bound prefix', () => {
  for (const change of [
    c => { delete c.pages[1].query; },
    c => { delete c.pages[1].collectedAt; },
    c => { delete c.pages[1].cycleId; },
    c => { delete c.pages[0].result.next_cursor; },
  ]) {
    const c = collection(chain(page([row(1)]), page([row(2)]), page([row(3)])));
    change(c);
    const result = normalizeTransactionPages(c);
    assert.deepEqual(result.rows.map(r => r.transaction_id), ['fiction-1']);
    assert.equal(result.expected, null);
    assert.ok(result.reasons.includes('pagination'));
  }
});
test('zero is certified only with a complete in-scope body, including valid header-only original CSV', () => {
  for(const complete of [page([]), exported(Buffer.from(csvText([])),0)]){
    const result=parse([complete]); assert.equal(result.expected,0); assert.equal(result.received,0); assert.deepEqual(result.reasons,[]);
  }
  for(const incomplete of [{result:{coverage,has_more:false,result_count:0},query},exported(Buffer.from('notes\n'),0),
    {query,result:{coverage,has_more:false,result_count:2,columns:['sum'],rows:[[1]]}}]) {
    assert.ok(parse([incomplete]).reasons.includes('missing-rows'));
  }
  const empty=parse([]); assert.equal(empty.expected,null); assert.ok(empty.reasons.includes('missing-rows'));
});
test('CSV bytes, file ID, file name, byte format and declared count must agree', () => {
  const good = exported(Buffer.from(csvText([row(1)])),1);
  const bad = [ {...good,csv:{...good.csv,fileId:'other'}}, {...good,csv:{...good.csv,fileName:'other.csv'}},
    {...good,csv:{...good.csv,sha256:'0'.repeat(64)}}, {...good,csv:{...good.csv,base64:good.csv.base64+' '}},
    {...good,result:{...good.result,result_count:2}}, exported(Buffer.from([255]),1),
    exported(Buffer.from('invalid "quote",x'),1) ];
  for(const broken of bad){
    const result=parse(chain(page([row(3)]),broken)); assert.equal(result.rows.length,1);
    assert.equal(result.received,1); assert.ok(result.reasons.includes('missing-rows')); assert.equal(result.rows[0].transaction_id,'fiction-3');
  }
});
test('rows from the wrong query, institution, date, aggregate, or continuation cannot enter a different scope', () => {
  const foreign=page([row(1,1)]);
  for (const bad of [{...query,include_transfers:false},{...query,name:{val:'fiction'}},{...query,account_id:{op:'in',val:['bank']}},
    {...query,date:{op:'between',val:[from,'2030-04-17']}}]){
    const c=collection([foreign]); c.query=bad; assert.throws(()=>normalizeTransactionPages(c),/evidence is invalid/);
    const pages=chain(page([row(2)]),foreign); pages[1].query={...bad,cursor:'next-1'};
    const result=parse(pages); assert.deepEqual(result.rows.map(r=>r.transaction_id),['fiction-2']); assert.ok(result.reasons.includes('coverage'));
  }
  const badAccount={...row(2),item_id:'foreign'}; const outsideDate={...row(3),date:'2030-04-31'};
  const result=parse([page([row(1,1),badAccount,outsideDate])]); assert.equal(result.invalid,2); assert.equal(result.rows.length,1);
  const wrongCursor=chain(page([row(1)]),page([row(2)])); wrongCursor[1].requestCursor='unrelated';
  assert.equal(parse(wrongCursor).rows.length,1); assert.ok(parse(wrongCursor).reasons.includes('pagination'));
});
test('repeated provider identity poisons every occurrence, including an invalid duplicate from CSV', () => {
  const broken={...row(1),amount:'12oops'};
  const bytes=Buffer.from(csvText([broken,row(2,1)]));
  const {rows,invalid,received,reasons}=parse(chain(page([row(1)]),exported(bytes,2)));
  assert.equal(invalid,2); assert.equal(received,3); assert.deepEqual(rows.map(r=>r.transaction_id),['fiction-2']);
  assert.ok(reasons.includes('ambiguous-identity')); assert.ok(reasons.includes('invalid-rows'));
  assert.throws(()=>parseNativeFinanceCsv(bytes.toString()),/invalid/);
});
test('inline record isolation, negative amounts, pending, empty identity and invalid precision', () => {
  const good={...row(1),amount:-2.35,normalized_amount:2.35}, pending={...row(2),name:null,pending:true};
  const rows=[good,pending,null,{...row(3),amount:0.005},{...row(4),pending:'false'},
    {...row(5),item_id:''},{...row(6),normalized_amount:9.99},{...row(7),transaction_id:'  '},
    {...row(8),transaction_id:'x'.repeat(513)}, {...row(9),transaction_id:'fiction\u007f10'},
    {...row(10),amount:1e12,normalized_amount:-1e12}];
  const r=parse([page(rows)]); assert.equal(r.received,11); assert.equal(r.invalid,9); assert.deepEqual(r.rows,[good,pending]);
});
test('nullable native request controls are equivalent to omitted controls', () => {
  const c=collection([page([row(1)])]);
  c.query={...query,cursor:null,account_id:null,amount:null,group_by_fields:null,order_by_field:null,select_fields:null};
  c.pages[0].query={...query,cursor:null,provider:null,aggregations:null};
  assert.deepEqual(normalizeTransactionPages(c).reasons,[]);
  c.query.unknown_format=null; assert.throws(()=>normalizeTransactionPages(c),/evidence is invalid/);
});
test('the capture timestamp and source account snapshot cannot be relabelled to clear a later warning', () => {
  const c=collection([page([row(1)])]); c.retrievedAt='2030-05-01T22:00:00Z';
  assert.throws(()=>normalizeTransactionPages(c),/evidence is invalid/);
  const oldLinked=collection([page([row(1)])]); oldLinked.linked.collectedAt='2030-04-01T12:00:00Z';
  assert.throws(()=>normalizeTransactionPages(oldLinked),/evidence is invalid/);
  const wrongCycle=collection([page([row(1)])]); wrongCycle.pages[0].cycleId='older';
  assert.ok(normalizeTransactionPages(wrongCycle).reasons.includes('coverage'));
  assert.equal(normalizeTransactionPages(wrongCycle).received,0);
  const reverse=collection(chain(page([row(1)]),page([row(2)])));
  reverse.pages[1].collectedAt='2030-04-29T11:00:00Z';
  assert.throws(()=>normalizeTransactionPages(reverse),/evidence is invalid/);
  const redated=collection([page([row(1)])]); redated.pages[0].result.at='2030-04-29T10:00:00Z';
  assert.throws(()=>normalizeTransactionPages(redated),/evidence is invalid/);
  const missingStamp=collection([page([row(1)])]); delete missingStamp.pages[0].collectedAt;
  assert.ok(normalizeTransactionPages(missingStamp).reasons.includes('coverage'));
});
test('two different files cannot use one immutable native export ID', () => {
  const r=parse(chain(exported(Buffer.from(csvText([row(1)])),1),exported(Buffer.from(csvText([row(2)])),1),page([row(3)])));
  assert.ok(r.reasons.includes('missing-rows')); assert.equal(r.received,1);
  assert.deepEqual(r.rows.map(x=>x.transaction_id),['fiction-3']);
});
test('connector coverage, linked account inventory and terminal chain independently gate completion', () => {
  const p=page([row(1)]); const partial=parse([{...p,result:{...p.result,coverage:{...coverage,is_complete_for_query:false}}}]);
  assert.equal(partial.rows.length,1); assert.equal(partial.expected,null); assert.ok(partial.reasons.includes('coverage'));
  const unready=parse([{...p,result:{...p.result,coverage:{...coverage,availability:'unavailable'}}}]); assert.equal(unready.rows.length,0);
  const unfinished=parse([{...p,result:{...p.result,has_more:true,next_cursor:'next'}}]); assert.equal(unfinished.expected,null);
  const c=collection([p]); delete c.linked; assert.throws(()=>normalizeTransactionPages(c), /evidence is invalid/);
  const noCycle=collection([p]); delete noCycle.linked.cycleId;
  assert.throws(()=>normalizeTransactionPages(noCycle), /evidence is invalid/);
  const inconsistent=collection([p]); inconsistent.linkedAccounts=[accounts[0]];
  assert.throws(()=>normalizeTransactionPages(inconsistent),/evidence is invalid/);
  const repeated=chain(page([row(1)]),page([row(2)]),page([row(3)]));
  repeated[1].result.next_cursor='next-1'; assert.ok(parse(repeated).reasons.includes('pagination'));
});
