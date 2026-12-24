import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MailCollectionRuntime} from '../apps/worker/dist/mail-collection-runtime.js';
import {INVOICE_PHASE_LIMIT_MS} from '../apps/worker/dist/daily-collections.js';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { disabledCodeModeWarning } from '../apps/worker/dist/private-codex-isolation.js';
import { collectGmailPluginBatch } from '../apps/worker/dist/gmail-plugin-runner.js';
import { normalizeInstalledPluginInventory } from '../apps/worker/dist/installed-plugin-inventory.js';
import { privateInvoiceAnalysis } from '../apps/worker/dist/invoice-analysis.js';

const account = 'fixture@example.test';
const linkId = 'link_fixture';
const request = { account, linkId, queries: [] };
const config = { config: { apps: {}, plugins: {}, mcp_servers: {}, model: 'gpt-fixture', service_tier: 'priority' }, layers: [{ name: { type: 'user' }, version: 'fixture' }] };

// Virtual elapsed time is advanced only where the substitute CLI would deliver
// a result. The collector itself creates all deadlines and chooses every command.
function boundedCli(t, scenario = {}) {
  let clock = 0;
  const timers = [];
  const workerTimers = new Set();
  if (scenario.workerClock) {
    t.mock.method(performance, 'now', () => clock);
    const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
    t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
      if (ms !== 720_000 && ms !== INVOICE_PHASE_LIMIT_MS) return realSet(fn, ms, ...args);
      const handle = { at:clock+ms, fire:fn, unref(){return this;}, refresh(){this.at=clock+ms;return this;} };
      workerTimers.add(handle);
      return handle;
    });
    t.mock.method(globalThis, 'clearTimeout', handle=>{
      if (!workerTimers.delete(handle)) realClear(handle);
    });
  }
  const configClosed = [];
  const calls = { config: 0, inventories: 0, gmail: 0, open: 0 };
  t.mock.method(AbortSignal, 'timeout', ms => {
    const timer = { controller: new AbortController(), at: clock + ms };
    timers.push(timer);
    return timer.controller.signal;
  });
  function advance(ms) {
    clock += ms;
    if (scenario.workerClock) scenario.workerClock.elapsed = clock;
    for (const h of workerTimers) if (clock >= h.at) { workerTimers.delete(h); h.fire(); }
    for (const timer of timers) if (timer.at <= clock && !timer.controller.signal.aborted) timer.controller.abort();
    if (scenario.cancelAt && clock >= scenario.cancelAt) scenario.controller.abort();
  }
  t.mock.method(childProcess, 'spawn', (binary, args) => {
    assert.equal(binary, process.execPath);
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    calls.open++;
    let closed = false;
    function close(code) {
      if (closed) return;
      closed = true;
      setImmediate(() => { calls.open--; child.emit('close', code); });
    }
    child.kill = () => close(null);
    function emit(value) { if (!closed) child.stdout.write(JSON.stringify(value) + '\n'); }
    if (args[0] === 'app-server') {
      assert.deepEqual(args, ['app-server', '--stdio', '-c', 'features.hooks=false']);
      let probe;
      child.stdin.write = line => {
        const event = JSON.parse(line);
        if (event.id === 1) setImmediate(() => {
          if (scenario.initMs) advance(scenario.initMs);
          emit({id:1,result:{}});
        });
        if (event.id === 2) setImmediate(() => {
          probe = event.method;
          if (event.method === 'model/list') {
            assert.equal(event.params.includeHidden, true);
            assert.equal(event.params.limit, 100);
            scenario.catalogRequests.push(event.params.cursor);
            const page = scenario.pages[scenario.catalogRequests.length - 1];
            emit({ id: 2, result: page });
            return;
          }
          if (event.method === 'plugin/installed') {
            assert.deepEqual(event.params, {cwds:[tmpdir()]});
            const index = calls.inventories++;
            configClosed[index].then(() => setImmediate(() => {
              advance(scenario.inventoryMs?.[index] ?? 5_000);
              if (closed) return;
              if (scenario.errorAt === index) return close(1);
              if (scenario.partialAt === index) {
                child.stderr.write('Warning: failed to list remote ');
                child.stderr.write('marketplace plugins: synthetic fixture\n');
              }
              const result = inventoryFixture();
              if (scenario.missingGmailAt === index) result.marketplaces[1].plugins.length = 0;
              if (scenario.changedAfter && index === 1) result.marketplaces[1].plugins[0].version = '2';
              if (scenario.localChangeAfter && index === 1) result.marketplaces[0].plugins[0].localVersion = '2';
              if (scenario.loadErrorAt === index) result.marketplaceLoadErrors.push({message:'incomplete'});
              emit({ id: 2, result: scenario.unknownAt === index ? { available: [] } : result });
            }));
            return;
          }
          assert.equal(event.method, 'config/read');
          configClosed[calls.config] = new Promise(resolve => child.once('close', resolve));
          calls.config++;
          if (scenario.configMs) advance(scenario.configMs);
          child.stderr.write('Synthetic configuration notice.\n');
          const result = structuredClone(config);
          if (scenario.nonPriority) result.config.service_tier = 'default';
          if (scenario.changedModelAfter && calls.config === 2) result.config.model = 'gpt-other';
          emit({ id: 2, result });
        });
      };
      child.stdin.end = () => {
        if (probe === 'config/read' && scenario.configExitMs) advance(scenario.configExitMs);
        close(0);
      };
    } else {
      assert.equal(args[0], 'exec');
      assert.deepEqual(args.includes('--model') ? args.slice(args.indexOf('--model'), args.indexOf('--model')+2) : [], scenario.expectedModel ? ['--model',scenario.expectedModel] : []);
      assert.ok(args.includes('read-only') && args.includes('features.hooks=false'));
      assert.ok(args.includes('--json') && args.includes('--ephemeral') && args.includes('--strict-config'));
      child.stdin.end = prompt => setImmediate(() => {
        const search = scenario.syntheticQueries?.[calls.gmail - 1];
        assert.match(prompt, search ? /Execute exactly one Gmail search_email_ids/ : /Execute exactly one Gmail get_profile/);
        calls.gmail++;
        advance(scenario.callMs ?? 20_000);
        if (closed) return;
        if (scenario.rejectedEvent) {
          emit({ type: 'thread.started' });
          emit(scenario.rejectedEvent);
          return close(1);
        }
        for (const event of scenario.preamble || []) emit(event);
        if (scenario.noTool) { emit({ type: 'turn.completed' }); return close(0); }
        const base = { id: 'fixture', type: 'mcp_tool_call', server: 'codex_apps', tool: scenario.tool || (search ? 'gmail.search_email_ids' : 'gmail.get_profile'), arguments: { link_id: scenario.argsLink ?? linkId, ...(search ? {query:search.q, max_results:search.maxResults} : {}) } };
        emit({ type: 'item.started', item: { ...base, status: 'in_progress', result: null, error: null } });
        emit({ type: 'item.completed', item: { ...base, status: 'completed', error: null, result: scenario.result ?? { content: [], structured_content: search ? {message_ids:[],next_page_token:null} : { email: scenario.profileEmail ?? account } } } });
        emit({ type: 'turn.completed', usage: { input_tokens: 3, cached_input_tokens: 0, output_tokens: 1 } });
        close(0);
      });
    }
    return child;
  });
  syncBuiltinESMExports();
  const oldModel = process.env.FAMILYHUB_CLAIMS_GMAIL_MODEL;
  if (scenario.setting !== undefined) process.env.FAMILYHUB_CLAIMS_GMAIL_MODEL = scenario.setting;
  else delete process.env.FAMILYHUB_CLAIMS_GMAIL_MODEL;
  const old = process.env.FAMILYHUB_CODEX_PATH;
  process.env.FAMILYHUB_CODEX_PATH = process.execPath;
  t.after(() => {
    if (oldModel === undefined) delete process.env.FAMILYHUB_CLAIMS_GMAIL_MODEL;
    else process.env.FAMILYHUB_CLAIMS_GMAIL_MODEL = oldModel;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (old === undefined) delete process.env.FAMILYHUB_CODEX_PATH;
    else process.env.FAMILYHUB_CODEX_PATH = old;
  });
  return calls;
}

test('private invoice analysis refuses an unavailable invoice model before creating a prompt process', async t => {
  const catalogRequests=[];
  const calls=boundedCli(t,{ setting:'gpt-fixture', pages:[{data:[],nextCursor:null}], catalogRequests });
  await assert.rejects(privateInvoiceAnalysis('synthetic',{},tmpdir()), e=>e.code==='model_unavailable');
  assert.deepEqual(catalogRequests,[null]);
  assert.deepEqual(calls,{config:0,inventories:0,gmail:0,open:0});
});

function inventoryFixture() {
  return { marketplaceLoadErrors: [], marketplaces: [
    {name:'bundled', plugins:[{id:'internal@bundled',name:'internal',installed:true,enabled:false,version:null,localVersion:'1.2.3'}]},
    {name:'openai-curated-remote',plugins:[{id:'gmail@openai-curated-remote',name:'gmail',installed:true,enabled:true,version:'1',localVersion:null}]}
  ]};
}

test('installed inventory binds every installed local and remote version to its exact identity', () => {
  const {installed} = normalizeInstalledPluginInventory(inventoryFixture());
  assert.deepEqual(installed, [
    {pluginId:'internal@bundled',installed:true,enabled:false,version:'[null,"1.2.3"]'},
    {pluginId:'gmail@openai-curated-remote',installed:true,enabled:true,version:'["1",null]'}
  ]);
  for (const change of [
    r => r.marketplaceLoadErrors.push({ message:'private information' }),
    r => delete r.marketplaceLoadErrors,
    r => r.marketplaces.push(r.marketplaces[0]),
    r => r.marketplaces[0].plugins.push(r.marketplaces[0].plugins[0]),
    r => r.marketplaces[0].plugins[0].localVersion = null,
    r => r.marketplaces[1].plugins[0].version = '',
    r => r.marketplaces[1].plugins[0].id = 'gmail@wrong',
    r => r.marketplaces[1].plugins[0].installed = false,
    r => delete r.marketplaces[1].plugins[0].enabled,
    r => r.nextCursor = 'more'
  ]) {
    const inventory = inventoryFixture();
    change(inventory);
    assert.throws(() => normalizeInstalledPluginInventory(inventory), /^Error: Isolated metadata unavailable\.$/);
  }
});

test('invoice reads admit a slow complete inventory before and after the same Gmail read', async t => {
  const calls = boundedCli(t, { inventoryMs: [109_000, 95_000] });
  const batch = await collectGmailPluginBatch(request, { allowHeldMessages: true });
  assert.equal(batch.account, account);
  assert.deepEqual(batch.messages, []);
  assert.deepEqual(calls, { config: 2, inventories: 2, gmail: 1, open: 0 });
});

for (const [label, scenario, stage, code, count] of [
  ['inventory over its limit', { inventoryMs: [130_000] }, 'isolation_before', 'metadata_unavailable', 0],
  ['final inventory over its limit', { inventoryMs: [90_000, 121_000] }, 'isolation_after', 'metadata_unavailable', 1],
  ['configuration read over one minute', { configMs: 61_000 }, 'isolation_before', 'metadata_unavailable', 0],
  ['partial catalogue before a read', { partialAt: 0 }, 'isolation_before', 'metadata_unavailable', 0],
  ['partial catalogue after a read', { partialAt: 1 }, 'isolation_after', 'metadata_unavailable', 1],
  ['inventory without Gmail', { missingGmailAt: 0 }, 'isolation_before', 'invalid_evidence', 0],
  ['completion without a tool result', { noTool: true }, 'tool_evidence', 'invalid_evidence', 1],
  ['unavailable inventory process', { errorAt: 0 }, 'isolation_before', 'metadata_unavailable', 0],
  ['unknown inventory shape', { unknownAt: 0 }, 'isolation_before', 'metadata_unavailable', 0],
  ['inventory changed after Gmail returned', { changedAfter: true }, 'isolation_after', 'configuration_changed', 1],
  ['bundled plugin changed after Gmail returned', { localChangeAfter: true }, 'isolation_after', 'configuration_changed', 1],
  ['unknown final inventory', { unknownAt: 1 }, 'isolation_after', 'metadata_unavailable', 1],
  ['inventory load failure before a read', { loadErrorAt: 0 }, 'isolation_before', 'metadata_unavailable', 0],
  ['inventory load failure after a read', { loadErrorAt: 1 }, 'isolation_after', 'metadata_unavailable', 1],
  ['Gmail call over its own limit', { callMs: 130_000 }, 'tool_evidence', 'timeout_or_cancelled', 1],
]) test('invoice rejects ' + label, async t => {
  const calls = boundedCli(t, scenario);
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true }), e => e.code === code && e.stage === stage);
  assert.equal(calls.gmail, count);
  assert.equal(calls.open, 0);
});

test('the enclosing collection cancellation still discards unverified results', async t => {
  const controller = new AbortController();
  const calls = boundedCli(t, { controller, cancelAt: 50_000, inventoryMs: [5_000, 30_000] });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true, signal: controller.signal }), e => e.stage === 'isolation_after');
  assert.equal(calls.gmail, 1);
  assert.equal(calls.open, 0);
});

test('other batch consumers retain the existing metadata deadline', async t => {
  const calls = boundedCli(t, { inventoryMs: [90_000] });
  await assert.rejects(collectGmailPluginBatch(request), e => e.code === 'metadata_unavailable' && e.stage === 'isolation_before');
  assert.equal(calls.gmail, 0);
  assert.equal(calls.open, 0);
});

for (const [flag, rejectedEvent] of [
  ['disabledHostWarning', { type: 'item.completed', item: { type: 'error', message: disabledCodeModeWarning } }],
  ['unrecognizedItem', { type: 'item.completed', item: { type: 'unexpected', message: 'fictional-private-string' } }],
  ['runnerErrorEvent', { type: 'error', message: 'fictional-private-string' }],
  ['failedTurn', { type: 'turn.failed', error: { message: 'fictional-private-string' } }],
]) test('invoice records only the bounded rejection flag ' + flag, async t => {
  const calls = boundedCli(t, { rejectedEvent });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true }), e => {
    assert.equal(e.code, 'invalid_evidence');
    assert.equal(e.stage, 'tool_evidence');
    assert.equal(e.diagnostics[flag], true);
    assert.equal(e.diagnostics.mcpItems, 0);
    assert.equal(e.diagnostics.completed, false);
    assert.doesNotMatch(JSON.stringify(e.diagnostics), /fictional-private-string|Code Mode is unavailable/);
    return true;
  });
  assert.equal(calls.open, 0);
});

const threadStart = { type: 'thread.started', thread_id: 'synthetic-thread' };
const turnStart = { type: 'turn.started' };
const tierText = 'Configured service tier `priority` is not advertised as supported for model `gpt-fixture` and will be omitted from requests.';
const tierNotice = { type: 'item.completed', item: { id: 'item-0', type: 'error', message: tierText } };
const fallbackText = 'Model metadata for `gpt-fixture` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.';
const fallbackNotice = { type: 'item.completed', item: { id: 'item-1', type: 'error', message: fallbackText } };

test('invoice profile survives both verified startup notifications before the genuine tool result', async t => {
  const calls = boundedCli(t, { preamble: [threadStart, tierNotice, fallbackNotice, turnStart] });
  const batch = await collectGmailPluginBatch(request, { allowHeldMessages: true });
  assert.equal(batch.account, account);
  assert.deepEqual(batch.queries, []);
  assert.deepEqual(calls, { config: 2, inventories: 2, gmail: 1, open: 0 });
});

test('both verified notices still require the profile for the configured account', async t => {
  boundedCli(t, { preamble: [threadStart, tierNotice, fallbackNotice, turnStart], profileEmail: 'other@example.test' });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true }), e => e.code === 'profile_mismatch');
});

test('following both notices, a failed turn remains distinct from source evidence', async t => {
  boundedCli(t, { preamble: [threadStart, tierNotice, fallbackNotice, { type: 'turn.failed' }] });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true }), e => e.stage === 'tool_evidence'
    && e.diagnostics.failedTurn && e.diagnostics.tierNoticeSeen && e.diagnostics.fallbackNoticeSeen && e.diagnostics.mcpItems === 0);
});

test('invoice profile survives the verified pre-turn tier notification and still requires a complete MCP result', async t => {
  const calls = boundedCli(t, { preamble: [threadStart, tierNotice, turnStart] });
  const batch = await collectGmailPluginBatch(request, { allowHeldMessages: true });
  assert.equal(batch.account, account);
  assert.deepEqual(batch.messages, []);
  assert.deepEqual(calls, { config: 2, inventories: 2, gmail: 1, open: 0 });
});

for (const [name, preamble, noTool = false, invoice = true] of [
  ['missing thread', [tierNotice, turnStart]],
  ['unexpected thread envelope', [{ ...threadStart, error: true }, tierNotice, turnStart]],
  ['missing turn', [threadStart, tierNotice]],
  ['late notice', [threadStart, turnStart, tierNotice]],
  ['duplicate notice', [threadStart, tierNotice, tierNotice, turnStart]],
  ['different model', [threadStart, { ...tierNotice, item: { ...tierNotice.item, message: tierText.replace('gpt-fixture', 'gpt-other') } }, turnStart]],
  ['different tier', [threadStart, { ...tierNotice, item: { ...tierNotice.item, message: tierText.replace('priority', 'other') } }, turnStart]],
  ['HTTP metadata', [threadStart, { ...tierNotice, item: { ...tierNotice.item, status_code: 403 } }, turnStart]],
  ['unknown second item', [threadStart, tierNotice, { type: 'item.completed', item: { id: 'item-1', type: 'error', message: 'synthetic unknown' } }, turnStart]],
  ['no MCP evidence', [threadStart, tierNotice, turnStart], true],
  ['other consumers', [threadStart, tierNotice, turnStart], false, false],
  ['fallback notice alone', [threadStart, fallbackNotice, turnStart]],
  ['reordered startup notices', [threadStart, fallbackNotice, tierNotice, turnStart]],
  ['reused notice ID', [threadStart, tierNotice, { ...fallbackNotice, item: { ...fallbackNotice.item, id: tierNotice.item.id } }, turnStart]],
  ['duplicate fallback notice', [threadStart, tierNotice, fallbackNotice, fallbackNotice, turnStart]],
  ['different fallback model', [threadStart, tierNotice, { ...fallbackNotice, item: { ...fallbackNotice.item, message: fallbackText.replace('gpt-fixture', 'gpt-other') } }, turnStart]],
  ['fallback with appended details', [threadStart, tierNotice, { ...fallbackNotice, item: { ...fallbackNotice.item, message: fallbackText + ' More detail.' } }, turnStart]],
  ['fallback with structured error', [threadStart, tierNotice, { ...fallbackNotice, item: { ...fallbackNotice.item, error: { code: 403 } } }, turnStart]],
  ['fallback after turn start', [threadStart, tierNotice, turnStart, fallbackNotice]],
  ['fallback followed by an unknown item', [threadStart, tierNotice, fallbackNotice, { type: 'item.completed', item: { id: 'item-2', type: 'error', message: 'unknown' } }, turnStart]],
  ['both notices without a turn', [threadStart, tierNotice, fallbackNotice]],
  ['both notices without MCP evidence', [threadStart, tierNotice, fallbackNotice, turnStart], true],
  ['both notices outside Claims', [threadStart, tierNotice, fallbackNotice, turnStart], false, false],
]) test('the Claims tier notice never validates ' + name, async t => {
  const calls = boundedCli(t, { preamble, noTool });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: invoice }), e => e.code === 'invalid_evidence' && e.stage === 'tool_evidence');
  assert.equal(calls.open, 0);
});

for (const [flag, event] of [
  ['failedTurn', { type: 'turn.failed' }],
  ['runnerErrorEvent', { type: 'error' }],
  ['disabledHostWarning', { type: 'item.completed', item: { id: 'item-1', type: 'error', message: disabledCodeModeWarning } }],
]) test('a second startup failure retains the bounded ' + flag + ' diagnosis', async t => {
  boundedCli(t, { preamble: [threadStart, tierNotice, event] });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true }), e => e.code === 'invalid_evidence'
    && e.diagnostics.tierNoticeSeen && e.diagnostics[flag] && e.diagnostics.mcpItems === 0);
});

test('a changed tier notice binding after the profile rejects the result', async t => {
  boundedCli(t, { preamble: [threadStart, tierNotice, turnStart], changedModelAfter: true });
  await assert.rejects(collectGmailPluginBatch(request, { allowHeldMessages: true }), e => e.code === 'configuration_changed' && e.stage === 'isolation_after');
});

for (const [name, scenario] of [
  ['wrong tool', {tool:'gmail.search_emails'}],
  ['wrong arguments', {argsLink:'link_other'}],
  ['text without structured evidence', {result:{content:[{type:'text',text:'done'}]}}],
  ['tool result marked as an error', {result:{isError:true,structured_content:{email:account}}}],
  ['configuration without the priority tier', {nonPriority:true}],
  ['unknown envelope before the tool', {preamble:[threadStart,tierNotice,fallbackNotice,turnStart,{type:'warning'}]}],
]) test('startup notices cannot confirm ' + name, async t => {
  const calls = boundedCli(t, {preamble:[threadStart,tierNotice,fallbackNotice,turnStart], ...scenario});
  await assert.rejects(collectGmailPluginBatch(request, {allowHeldMessages:true}), e => e.stage === 'tool_evidence' && e.code === 'invalid_evidence');
  assert.equal(calls.open,0);
});

const model = 'gpt-6.1-sol';
const catalog = {data:[{model}], nextCursor:null};

test('only invoice collection uses the exact explicit model advertised by the same CLI', async t => {
  const catalogRequests = [];
  const notice = { ...tierNotice, item:{...tierNotice.item, message:tierText.replace('gpt-fixture',model)} };
  const calls = boundedCli(t, {setting:model, expectedModel:model, catalogRequests,
    pages:[{data:[], nextCursor:'page-two'}, catalog], preamble:[threadStart,notice,turnStart]});
  const batch = await collectGmailPluginBatch(request, {allowHeldMessages:true});
  assert.equal(batch.account,account);
  assert.deepEqual(catalogRequests,[null,'page-two']);
  assert.deepEqual(calls,{config:2,inventories:2,gmail:1,open:0});
});

for (const [label,setting,pages,code] of [
  ['absent from complete catalogue',model,[{data:[{model:'gpt-different'}],nextCursor:null}],'model_unavailable'],
  ['incomplete response',model,[{data:[]}],'model_catalog_unavailable'],
  ['repeated cursor',model,[{data:[],nextCursor:'same'},{data:[],nextCursor:'same'}],'model_catalog_unavailable'],
  ['malformed setting','--fixture',[],'invalid_model_setting'],
]) test('Claims reports model selection separately: '+label, async t => {
  const calls=boundedCli(t,{setting,pages,catalogRequests:[]});
  await assert.rejects(collectGmailPluginBatch(request,{allowHeldMessages:true}), e=>e.stage==='model_selection' && e.code===code);
  assert.deepEqual(calls,{config:0,inventories:0,gmail:0,open:0});
});

test('advertised model does not excuse missing Gmail tool evidence',async t=>{
  const calls=boundedCli(t,{setting:model,expectedModel:model,pages:[catalog],catalogRequests:[],noTool:true});
  await assert.rejects(collectGmailPluginBatch(request,{allowHeldMessages:true}), e=>e.stage==='tool_evidence' && e.code==='invalid_evidence');
  assert.equal(calls.gmail,1);
});

test('a non-invoice batch ignores the Claims model setting',async t=>{
  const calls=boundedCli(t,{setting:model});
  await collectGmailPluginBatch(request);
  assert.deepEqual(calls,{config:2,inventories:2,gmail:1,open:0});
});

for (const [label, timing, milestones] of [
  ['initialize', {initMs:61_000}, {configInitialized:false,configReadReturned:false,configLocalTimeout:true}],
  ['config/read reply', {configMs:61_000}, {configInitialized:true,configReadReturned:false,configLocalTimeout:true}],
  ['config process exit', {configExitMs:61_000}, {configInitialized:true,configReadReturned:true,configLocalTimeout:true}],
  ['inventory', {inventoryMs:[121_000]}, {configProcessSucceeded:true,inventoryProcessSucceeded:false,inventoryLocalTimeout:true}],
]) test('synthetic Claims isolation identifies the incomplete '+label,async t=>{
  const calls=boundedCli(t,timing);
  await assert.rejects(collectGmailPluginBatch(request,{allowHeldMessages:true}),error=>{
    assert.equal(error.code,'metadata_unavailable');assert.equal(error.stage,'isolation_before');
    assert.equal(error.diagnostics.callInBatch,1);assert.equal(error.diagnostics.isolationSignalAborted,false);
    for(const [key,value] of Object.entries(milestones))assert.equal(error.diagnostics[key],value,key);
    return true;
  });
  assert.equal(calls.gmail,0);assert.equal(calls.open,0);
});

test('an enclosing twelve-minute limit can interrupt a later isolation check with both local probes under budget',async t=>{
  const controller=new AbortController();
  const queries=['fixture-one','fixture-two','fixture-three'].map(q=>({q,maxResults:2}));
  const calls=boundedCli(t,{controller,cancelAt:720_000,syntheticQueries:queries,inventoryMs:Array(8).fill(105_000)});
  await assert.rejects(collectGmailPluginBatch({...request,queries},{signal:controller.signal,allowHeldMessages:true}),error=>{
    assert.equal(error.code,'timeout_or_cancelled');assert.equal(error.stage,'isolation_before');
    assert.equal(error.diagnostics.callInBatch,4);assert.equal(error.diagnostics.configProcessSucceeded,true);
    assert.equal(error.diagnostics.inventoryProcessSucceeded,false);assert.equal(error.diagnostics.inventoryLocalTimeout,false);
    assert.equal(error.diagnostics.isolationSignalAborted,true);return true;
  });
  assert.equal(calls.gmail,3);assert.equal(calls.open,0);
});

test('normal Claims entry completes a slow verified lot past the old operation and batch deadlines',async t=>{
  const queries=['fixture-one','fixture-two','fixture-three'].map(q=>({q,maxResults:2}));
  const workerClock={};
  const calls=boundedCli(t,{workerClock,syntheticQueries:queries,inventoryMs:Array(8).fill(105_000)});
  const directory=await mkdtemp(join(tmpdir(),'fh-invoice-budget-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await writeFile(join(directory,'mail-source-policy.json'),JSON.stringify({schema:2,mode:'plugin',
    accounts:[{email:account,label:'Fixture',linkId,collections:['invoices']}]}));
  let applied=0;
  const runtime=new MailCollectionRuntime({directory, grocery:{},
    invoicePlan:()=>({incremental:queries[0],repair:{request:queries[1]},history:{request:queries[2]},
      upgradeMessageIds:[],retryMessageIds:[],heldMessageIds:[]}),
    collectInvoices:async({source})=>{assert.deepEqual((await source.accounts()).map(a=>a.email),[account]);applied++;}});
  await runtime.collectInvoices();
  assert.equal(applied,1);assert.equal(runtime.isBusy(),false);
  assert.equal(workerClock.elapsed,920_000);
  assert.deepEqual(calls,{config:8,inventories:8,gmail:4,open:0});
  const text = await readFile(join(directory,'mail-runtime-status.json'),'utf8');
  const { timing } = JSON.parse(text).attempts.invoices;
  assert.equal(timing.elapsedMs, 920_000);
  assert.deepEqual(timing.phases.inventory_before, { count:4, failures:0, totalMs:420_000, maxMs:105_000 });
  assert.deepEqual(timing.phases.inventory_after, timing.phases.inventory_before);
  assert.equal(timing.phases.config_before.count, 4);
  assert.equal(timing.phases.config_after.count, 4);
  assert.deepEqual(timing.phases.get_profile, { count:1, failures:0, totalMs:20_000, maxMs:20_000 });
  assert.deepEqual(timing.phases.search_email_ids, { count:3, failures:0, totalMs:60_000, maxMs:20_000 });
  assert.equal(timing.phases.apply_invoices.count, 1);
  assert.doesNotMatch(text, /fixture@example\.test|fixture-one|link_fixture/);
  assert.equal(runtime.status().timing, undefined);
});

test('an inventory timeout saves its timings with the failed invoice attempt', async t => {
  const calls = boundedCli(t, { workerClock:{}, inventoryMs:[121_000] });
  const directory = await mkdtemp(join(tmpdir(),'fh-invoice-timing-failure-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  await writeFile(join(directory,'mail-source-policy.json'), JSON.stringify({ schema:2, mode:'plugin',
    accounts:[{ email:account, label:'Fixture', linkId, collections:['invoices'] }] }));
  const runtime = new MailCollectionRuntime({ directory, grocery:{},
    invoicePlan:() => ({ incremental:{ q:'fixture', maxResults:2 }, upgradeMessageIds:[], retryMessageIds:[], heldMessageIds:[] }),
    collectInvoices:async () => assert.fail('an incomplete attempt must never apply') });

  await assert.rejects(runtime.collectInvoices(), /did not complete/);
  const { attempts, running } = JSON.parse(await readFile(join(directory,'mail-runtime-status.json'),'utf8'));
  assert.equal(running, undefined);
  assert.equal(attempts.invoices.failure.stage, 'isolation_before');
  assert.equal(attempts.invoices.failure.diagnostics.inventoryLocalTimeout, true);
  assert.equal(attempts.invoices.timing.elapsedMs, 121_000);
  assert.deepEqual(attempts.invoices.timing.phases.inventory_before, { count:1, failures:1, totalMs:121_000, maxMs:121_000 });
  assert.equal(attempts.invoices.timing.phases.config_before.failures, 0);
  assert.equal(attempts.invoices.timing.phases.get_profile, undefined);
  assert.equal(calls.gmail, 0);
});

for(const [label,scenario,code] of [
 ['unverified result',{noTool:true},'invalid_evidence'],
 ['failed final isolation',{changedAfter:true},'configuration_changed'],
 ['wrong account',{profileEmail:'other@example.test'},'profile_mismatch'],
]) test('a '+label+' cannot renew the Claims retrieval budget',async t=>{
 const calls=boundedCli(t,scenario);let refreshed=0;
 await assert.rejects(collectGmailPluginBatch(request,{allowHeldMessages:true,
   signal:new AbortController().signal,onVerifiedInvoiceRead:()=>{refreshed++;}}),e=>e.code===code);
 assert.equal(refreshed,0);assert.equal(calls.open,0);
});
