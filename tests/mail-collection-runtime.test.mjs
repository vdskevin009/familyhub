import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MailCollectionRuntime } from '../apps/worker/dist/mail-collection-runtime.js';
import { readMailSourcePolicy, mailSourceReadiness } from '../apps/worker/dist/mail-source-policy.js';
import { planInvoiceMail, planGroceryMail } from '../apps/worker/dist/mail-collection-plan.js';
import { createMailAttachmentCache } from '../apps/worker/dist/mail-attachment-cache.js';
import { GmailPluginCollectionError } from '../apps/worker/dist/gmail-plugin-runner.js';
const at=1793534400, account={email:'synthetic@example.test',label:'Synthetic',linkId:'link_synthetic'};
const other={email:'other@example.test',label:'Other',linkId:'link_other'};
const policy=accounts=>({schema:1,mode:'plugin',accounts});
const scopedPolicy=accounts=>({schema:2,mode:'plugin',accounts});
const now=()=>new Date(at*1000);
const raw=(id='abcdef123456')=>({id,threadId:'thread',internalDate:String(at*1000),labelIds:[],payload:{mimeType:'text/plain',headers:[{name:'From',value:'source@example.test'},{name:'Subject',value:'Synthetic'}],body:{size:0,data:''}}});
function batch(request,attachment=false){const mail=raw(),bytes=Buffer.from('ORIGINAL generic binary\0\u0001');let attachments=[];if(attachment){mail.payload={mimeType:'multipart/mixed',headers:mail.payload.headers,body:{size:0},parts:[mail.payload,{mimeType:'application/octet-stream',filename:'original.bin',body:{size:bytes.length,attachmentId:'source_attachment'}}]};attachments=[{messageId:mail.id,attachmentId:'source_attachment',size:bytes.length,data:bytes.toString('base64url')}];}return {schema:1,account:request.account,messages:attachment?[mail]:[],attachments,queries:request.queries.map(q=>({...q,complete:true,pages:[{messageIds:attachment?[mail.id]:[]}]}))};}
const expected={account:account.email,messageId:'abcdef123456',attachmentId:'source_attachment',filename:'original.bin',mimeType:'application/octet-stream',size:25};
async function setup(t,overrides={},accounts=[account]){const directory=await mkdtemp(join(tmpdir(),'familyhub-mail-runtime-'));t.after(()=>rm(directory,{recursive:true,force:true}));await writeFile(join(directory,'mail-source-policy.json'),JSON.stringify(policy(accounts)));const calls=[];const grocery={plan:async(email,stamp)=>planGroceryMail({},email,stamp),collect:async input=>{calls.push(['groceries',input]);return {busy:false,incomplete:false,accounts:[],counts:{examined:0,imported:0,unchanged:0,conflicts:0}};},status:async()=>({busy:false,incomplete:false,accounts:[],counts:{examined:0,imported:0,unchanged:0,conflicts:0}})};
const deps={directory,grocery,now,invoicePlan:(email,stamp)=>planInvoiceMail({},[],email,stamp),collectInvoices:async input=>{calls.push(['invoices',input]);},importBlueCross:async(...args)=>{calls.push(['bluecross',args]);return {applied:false};},runner:async request=>batch(request),originalRunner:async()=>{throw Error("Synthetic original runner not configured");},...overrides};return {directory,calls,deps,runtime:new MailCollectionRuntime(deps)};}

test('policy missing is legacy; malformed, duplicate and unsupported explicit selections never fallback',async t=>{const f=await setup(t);assert.deepEqual(await mailSourceReadiness(f.directory),{mode:'plugin',ready:true});for(const bad of ['{',JSON.stringify({schema:1,mode:'legacy'}),JSON.stringify(policy([account,account])),JSON.stringify(policy([{...account,email:'UPPER@example.test'}]))]){await writeFile(join(f.directory,'mail-source-policy.json'),bad);await assert.rejects(readMailSourcePolicy(f.directory));}await rm(join(f.directory,'mail-source-policy.json'));assert.deepEqual(await readMailSourcePolicy(f.directory),{schema:1,mode:'legacy'});assert.deepEqual(await mailSourceReadiness(f.directory),{mode:'legacy',ready:false});});

test('all configured plugin accounts feed one combined invoice and grocery application with fresh plans',async t=>{const requests=[];const f=await setup(t,{runner:async request=>{requests.push(request);return batch(request);}},[account,other]);assert.deepEqual(await f.runtime.accounts(),[{email:account.email,label:account.label,sourceMode:'plugin'},{email:other.email,label:other.label,sourceMode:'plugin'}]);await f.runtime.collectInvoices();await f.runtime.collectGroceries();assert.equal(f.calls.length,2);for(const [,input]of f.calls){assert.equal(input.plans.length,2);assert.deepEqual((await input.source.accounts()).map(a=>a.email),[account.email,other.email]);}assert.equal(requests.length,4);assert.equal(requests[0].queries.length,3);assert.equal(requests[2].queries.length,1);assert.equal(f.runtime.status().error,undefined);});

test('schema 2 routes two grocery accounts without expanding invoice collection',async t=>{
 const requests=[];const f=await setup(t,{runner:async request=>{requests.push(request);return batch(request);}});
 await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(scopedPolicy([{...account,collections:['invoices','groceries']},{...other,collections:['groceries']}])));
 await f.runtime.collectInvoices();await f.runtime.collectGroceries();
 assert.deepEqual((await f.calls[0][1].source.accounts()).map(a=>a.email),[account.email]);
 assert.deepEqual((await f.calls[1][1].source.accounts()).map(a=>a.email),[account.email,other.email]);
 assert.deepEqual(requests.map(r=>r.account),[account.email,account.email,other.email]);
 assert.equal(f.calls[0][1].plans.length,1);assert.equal(f.calls[1][1].plans.length,2);
 assert.equal((await f.runtime.accounts()).length,2); // Identity inventory is not permission for every collection.
});

test('a later grocery run preserves only the allowed invoice timing measurements after restart', async t => {
  const f = await setup(t);
  const path = join(f.directory, 'mail-runtime-status.json');
  const inventory = { count:2, failures:1, totalMs:1300, maxMs:1000 };
  await writeFile(path, JSON.stringify({ schema:1, attempts:{ invoices:{ timing:{ elapsedMs:1900, phases:{
    inventory_before:{ ...inventory, request:'PRIVATE' },
    config_before:{ count:1, failures:2, totalMs:30, maxMs:30 },
    unknown:{ ...inventory, request:'PRIVATE' },
  } } } } }));

  const reloaded = new MailCollectionRuntime(f.deps);
  await reloaded.collectGroceries();
  const text = await readFile(path, 'utf8');
  const { attempts } = JSON.parse(text);
  assert.deepEqual(attempts.invoices.timing, { elapsedMs:1900, phases:{ inventory_before:inventory } });
  assert.equal(attempts.groceries.timing, undefined);
  assert.doesNotMatch(text, /PRIVATE|unknown/);
});

test('explicit scoped policy rejects missing, empty, duplicate, unknown and legacy-injected scopes',async t=>{
 const f=await setup(t);
 for(const collections of [undefined,[],['invoices','invoices'],['mail'],['groceries','invoices','groceries'],'groceries']){
  await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(scopedPolicy([{...account,collections}])));
  await assert.rejects(readMailSourcePolicy(f.directory));await assert.rejects(f.runtime.collectInvoices());
 }
 await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(policy([{...account,collections:['groceries']}])));
 await assert.rejects(readMailSourcePolicy(f.directory));assert.equal(f.calls.length,0);
});

test('grocery-only accounts cannot trigger invoice import or network original reads',async t=>{
 let reads=0;const f=await setup(t,{runner:async request=>{reads++;return batch(request);},originalRunner:async()=>{reads++;throw Error('must not read');}});
 await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(scopedPolicy([{...account,collections:['groceries']}])));
 await assert.rejects(f.runtime.collectInvoices());await assert.rejects(f.runtime.importBlueCross(account.email,['abcdef123456'],false));
 await assert.rejects(f.runtime.attachment(expected));assert.equal(reads,0);assert.equal(f.calls.length,0);
 const bytes=Buffer.from('ORIGINAL generic binary\0\u0001'),source={...expected,size:bytes.length};
 await createMailAttachmentCache(join(f.directory,'mail-attachments')).save(source,{...source,bytes});
 assert.deepEqual(await f.runtime.attachment(source),bytes);assert.equal(reads,0);
});

test('invoice-only selection never reports grocery success or invokes grocery sources',async t=>{
 let reads=0;const f=await setup(t,{runner:async request=>{reads++;return batch(request);}});
 await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(scopedPolicy([{...account,collections:['invoices']}])));
 await assert.rejects(f.runtime.collectGroceries());assert.equal(reads,0);assert.equal(f.calls.length,0);
});

test('scope revision during retrieval invalidates application; missing scoped policy cannot fallback',async t=>{
 let f;f=await setup(t,{runner:async request=>{await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(scopedPolicy([{...account,collections:['groceries']}])));return batch(request);}});
 await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(scopedPolicy([{...account,collections:['invoices','groceries']}])));
 await assert.rejects(f.runtime.collectInvoices());assert.equal(f.calls.length,0);
 await rm(join(f.directory,'mail-source-policy.json'));await assert.rejects(readMailSourcePolicy(f.directory),/explicit source rollback/);
});

test('all validated originals are cached before application regardless of classifier eligibility',async t=>{let checked=false;const f=await setup(t,{runner:async request=>batch(request,true)});f.deps.collectInvoices=async()=>{const bytes=await createMailAttachmentCache(join(f.directory,'mail-attachments')).readSource({...expected,size:Buffer.from('ORIGINAL generic binary\0\u0001').length});assert.equal(bytes.toString(),'ORIGINAL generic binary\0\u0001');checked=true;};await f.runtime.collectInvoices();assert.equal(checked,true);});

test('cache source conflict aborts before collector coverage or decisions can change',async t=>{const f=await setup(t,{runner:async request=>batch(request,true)});const source={...expected,size:Buffer.from('ORIGINAL generic binary\0\u0001').length};const cache=createMailAttachmentCache(join(f.directory,'mail-attachments'));await cache.save(source,{...source,bytes:Buffer.alloc(source.size,1)});await assert.rejects(f.runtime.collectInvoices());assert.equal(f.calls.length,0);assert.match(f.runtime.status().error,/checkpoints were not advanced/);});

test('same worker lifecycle owns retrieval cancellation, waits for shutdown, and rejects overlapping triggers',async t=>{let start,finish;const started=new Promise(r=>start=r);const f=await setup(t,{runner:async(_request,{signal})=>new Promise((resolve,reject)=>{start();signal.addEventListener('abort',()=>{finish=()=>reject(new Error('Stopped'));},{once:true});})});const running=f.runtime.collectInvoices();await started;assert.equal(f.runtime.isBusy(),true);await assert.rejects(f.runtime.collectGroceries(),/already running/);assert.equal(f.runtime.cancel(),true);assert.equal(f.runtime.isBusy(),true);await assert.rejects(f.runtime.collectInvoices(),/already running/);finish();await assert.rejects(running);assert.equal(f.runtime.isBusy(),false);assert.equal(f.calls.length,0);});

test('retrieval timeout aborts its source and never applies a delayed result',async t=>{const f=await setup(t,{timeoutMs:20,runner:async(_request,{signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>setTimeout(()=>reject(new Error('timeout')),10),{once:true});})});const keeper=setTimeout(()=>{},1000);try{await assert.rejects(f.runtime.collectInvoices());assert.equal(f.calls.length,0);assert.equal(f.runtime.isBusy(),false);}finally{clearTimeout(keeper);}});

test('source-policy changes during retrieval invalidate the attempt before application',async t=>{let f;f=await setup(t,{runner:async request=>{await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(policy([other])));return batch(request);}});await assert.rejects(f.runtime.collectInvoices());assert.equal(f.calls.length,0);});

test('post-application failure makes no false rollback or unchanged-checkpoint claim',async t=>{const f=await setup(t,{collectInvoices:async()=>{throw new Error('Synthetic partial apply');}});await assert.rejects(f.runtime.collectInvoices());assert.match(f.runtime.status().error,/Some verified pages may already be saved/);assert.doesNotMatch(f.runtime.status().error,/not advanced/);});

test('bounded source failure exposes sanitized status and does not invoke legacy or collector paths',async t=>{const f=await setup(t,{runner:async()=>{throw new Error('private link and token must not escape');}});await assert.rejects(f.runtime.collectInvoices(),/Mail retrieval/);assert.equal(f.calls.length,0);const status=await readFile(join(f.directory,'mail-runtime-status.json'),'utf8');assert.doesNotMatch(status,/private link|token|synthetic-link/);assert.match(status,/checkpoints were not advanced/);});

test('allowlisted plugin diagnosis survives restart without messages, identities or automatic retry',async t=>{
 let runs=0;const failure=new GmailPluginCollectionError('invalid_evidence');failure.message='PRIVATE account@example.test https://private.test token';failure.stage='tool_evidence';
 failure.diagnostics={eventCount:7,mcpItems:0,agentItems:1,invalid:false,started:false,completed:false,turnComplete:true,reportedAuthorization:true,authError:true,failedTurn:true,unrecognizedItem:false,tierNoticeSeen:true,fallbackNoticeSeen:false,runnerErrorEvent:false,disabledHostWarning:false,exitCode:1,account:'PRIVATE',url:'https://private.test',arguments:{token:'PRIVATE'},extraFlag:true};
 const expected={code:'invalid_evidence',stage:'tool_evidence',diagnostics:{invalid:false,started:false,completed:false,turnComplete:true,reportedAuthorization:true,authError:true,failedTurn:true,unrecognizedItem:false,tierNoticeSeen:true,fallbackNoticeSeen:false,runnerErrorEvent:false,disabledHostWarning:false,eventCount:7,mcpItems:0,agentItems:1,exitCode:1}};
 const f=await setup(t,{runner:async()=>{runs++;throw failure;}});
 await assert.rejects(f.runtime.collectInvoices(),/checkpoints were not advanced/);assert.equal(runs,1);assert.equal(f.calls.length,0);
 assert.deepEqual(f.runtime.status().failure,expected);
 f.runtime.status().failure.diagnostics.authError=false;assert.equal(f.runtime.status().failure.diagnostics.authError,true,'Status consumers cannot mutate the retained diagnosis');
 const saved=await readFile(join(f.directory,'mail-runtime-status.json'),'utf8');assert.doesNotMatch(saved,/PRIVATE|account@example|https:|token|extraFlag|arguments|stack/);assert.deepEqual(JSON.parse(saved).attempts.invoices.failure,expected);
 const restarted=new MailCollectionRuntime(f.deps);await restarted.accounts();assert.deepEqual(restarted.status().failure,expected);assert.equal(runs,1,'Loading and reading status never replay retrieval');
 const recovered=new MailCollectionRuntime({...f.deps,runner:async request=>{runs++;return batch(request);}});await recovered.collectInvoices();assert.equal(recovered.status().failure,undefined);assert.equal(recovered.status().error,undefined);assert.equal(runs,2);assert.equal(f.calls.length,1);
 assert.equal(JSON.parse(await readFile(join(f.directory,'mail-runtime-status.json'),'utf8')).attempts.invoices.failure,undefined);
});

test('unknown exceptions and unsupported diagnostic values remain private',async t=>{
 for(const failure of [Object.assign(new Error('PRIVATE'),{code:'invalid_evidence',stage:'tool_evidence',diagnostics:{authError:true}}),new GmailPluginCollectionError('PRIVATE')]) {
  const f=await setup(t,{runner:async()=>{throw failure;}});await assert.rejects(f.runtime.collectInvoices());assert.equal(f.runtime.status().failure,undefined);assert.doesNotMatch(await readFile(join(f.directory,'mail-runtime-status.json'),'utf8'),/PRIVATE|authError/);
 }
 const failure=new GmailPluginCollectionError('runner_unavailable');failure.stage='PRIVATE';failure.diagnostics={eventCount:-1,mcpItems:Infinity,agentItems:1.5,exitCode:999999,authError:'PRIVATE',unknownField:true};
 const f=await setup(t,{runner:async()=>{throw failure;}});await assert.rejects(f.runtime.collectInvoices());assert.deepEqual(f.runtime.status().failure,{code:'runner_unavailable',diagnostics:{unknownField:true}});
});

test('grocery diagnosis stays domain-scoped and old runtime records remain compatible',async t=>{
 const failure=new GmailPluginCollectionError('metadata_unavailable');failure.stage='isolation_before';let runs=0;
 const f=await setup(t,{runner:async()=>{runs++;throw failure;}});await assert.rejects(f.runtime.collectGroceries());
 const status=await f.runtime.groceryStatus();assert.equal(status.incomplete,true);assert.equal(status.error,'gmail-unavailable');assert.deepEqual(status.failure,{code:'metadata_unavailable',stage:'isolation_before'});assert.equal(f.runtime.status().failure,undefined);
 const restarted=new MailCollectionRuntime(f.deps);assert.deepEqual((await restarted.groceryStatus()).failure,status.failure);assert.equal(runs,1);
 await writeFile(join(f.directory,'mail-runtime-status.json'),JSON.stringify({schema:1,attempts:{invoices:{lastAttempt:now().toISOString(),error:'OLD_PRIVATE'}}}));
 const legacy=new MailCollectionRuntime(f.deps);await legacy.accounts();assert.equal(legacy.status().failure,undefined);assert.match(legacy.status().error,/Previous mail retrieval/);assert.doesNotMatch(JSON.stringify(legacy.status()),/OLD_PRIVATE/);
});

test('reload sanitizes stored diagnostic extras and interrupted attempts never reuse an old cause',async t=>{
 const f=await setup(t),attempt={lastAttempt:now().toISOString(),error:'PRIVATE',failure:{code:'profile_mismatch',stage:'isolation_after',diagnostics:{authError:false,account:'PRIVATE',eventCount:2},raw:'PRIVATE'}};
 const path=join(f.directory,'mail-runtime-status.json');await writeFile(path,JSON.stringify({schema:1,attempts:{invoices:attempt}}));
 const runtime=new MailCollectionRuntime(f.deps);await runtime.accounts();assert.deepEqual(runtime.status().failure,{code:'profile_mismatch',stage:'isolation_after',diagnostics:{authError:false,eventCount:2}});assert.doesNotMatch(JSON.stringify(runtime.status()),/PRIVATE/);
 await writeFile(path,JSON.stringify({schema:1,running:'invoices',attempts:{invoices:attempt}}));const interrupted=new MailCollectionRuntime(f.deps);await interrupted.accounts();assert.equal(interrupted.status().failure,undefined);assert.match(interrupted.status().error,/interrupted/);assert.equal(f.calls.length,0);
});

test('corrupt runtime status is preserved instead of being overwritten by a retry',async t=>{const f=await setup(t);const path=join(f.directory,'mail-runtime-status.json');await writeFile(path,'{not valid');const runtime=new MailCollectionRuntime(f.deps);await assert.rejects(runtime.collectInvoices());assert.equal(await readFile(path,'utf8'),'{not valid');assert.equal(f.calls.length,0);});

test('exact original attachment uses persistent cache across restart and never direct Gmail fallback',async t=>{let calls=0;const f=await setup(t,{runner:async()=>{throw Error('Manual original must not collect a batch');},originalRunner:async request=>{calls++;assert.equal(request.expected.messageId,expected.messageId);assert.equal(request.linkId,account.linkId);return Buffer.from('ORIGINAL generic binary\0\u0001');}});const source={...expected,size:Buffer.from('ORIGINAL generic binary\0\u0001').length};assert.equal((await f.runtime.attachment(source)).toString(),'ORIGINAL generic binary\0\u0001');const again=new MailCollectionRuntime({...f.deps,originalRunner:async()=>{throw new Error('Cache should serve it');}});assert.equal((await again.attachment(source)).toString(),'ORIGINAL generic binary\0\u0001');assert.equal(calls,1);await assert.rejects(again.attachment({...source,account:'unconfigured@example.test'}));});

test('manual Blue Cross import stays source-bound and validates originals before existing importer',async t=>{const f=await setup(t,{runner:async request=>{assert.deepEqual(request.queries,[]);assert.deepEqual(request.messageIds,['abcdef123456']);return batch(request,true);}});await f.runtime.importBlueCross(account.email,['abcdef123456'],false);assert.equal(f.calls[0][0],'bluecross');assert.equal(f.calls[0][1][2],false);assert.equal(f.calls[0][1][3].source.transport,'plugin-batch');await assert.rejects(f.runtime.importBlueCross('other@example.test',['abcdef123456'],true));});

test('a repaired valid policy can be revalidated after an invalid policy without activating fallback',async t=>{const f=await setup(t);await writeFile(join(f.directory,'mail-source-policy.json'),'{');await assert.rejects(f.runtime.accounts());await assert.rejects(f.runtime.collectInvoices());assert.equal(f.calls.length,0);await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(policy([account])));await f.runtime.collectInvoices();assert.equal(f.calls.length,1);assert.equal(f.runtime.status().sourceMode,'plugin');});


test('missing policy after plugin selection never restores OAuth, while explicit local rollback remains possible',async t=>{
 const f=await setup(t);await f.runtime.accounts();await rm(join(f.directory,'mail-source-policy.json'));
 await assert.rejects(readMailSourcePolicy(f.directory),/explicit source rollback/);
 await assert.rejects(mailSourceReadiness(f.directory));
 const restarted=new MailCollectionRuntime(f.deps);await assert.rejects(restarted.collectInvoices());assert.equal(f.calls.length,0);
 await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify({schema:1,mode:'legacy',allowDirectGmail:true}));
 assert.deepEqual(await readMailSourcePolicy(f.directory),{schema:1,mode:'legacy'});
});

test('lost final status persistence cannot report an unqualified successful operation',async t=>{
 let writes=0;const f=await setup(t,{writeStatus:async()=>{if(++writes===2)throw new Error('Synthetic final status write failed');}});
 await assert.rejects(f.runtime.collectInvoices(),/unverified/);assert.equal(f.calls.length,1);assert.match(f.runtime.status().error,/could not be saved/);assert.equal(f.runtime.isBusy(),false);
});

test('late batch returned after cancellation cannot reach cache or collector application',async t=>{
 let start,release;const started=new Promise(resolve=>start=resolve);const f=await setup(t,{runner:async request=>new Promise(resolve=>{start();release=()=>resolve(batch(request));})});
 const run=f.runtime.collectInvoices();await started;f.runtime.cancel();release();await assert.rejects(run);assert.equal(f.calls.length,0);assert.equal((await readdir(f.directory)).includes('mail-attachments'),false);
});


test('grocery and on-demand originals reject changed source policy before cache or application',async t=>{
 for(const domain of ['groceries','attachment']) {let f;f=await setup(t,{runner:async request=>{await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(policy([other])));return batch(request,true);},originalRunner:async()=>{await writeFile(join(f.directory,'mail-source-policy.json'),JSON.stringify(policy([other])));return Buffer.from('ORIGINAL generic binary\0\u0001');}});
 await assert.rejects(domain==='groceries'?f.runtime.collectGroceries():f.runtime.attachment({...expected,size:Buffer.from('ORIGINAL generic binary\0\u0001').length}));
 assert.equal(f.calls.length,0);await assert.rejects(createMailAttachmentCache(join(f.directory,'mail-attachments')).readSource(expected));
 }
});


test('unnamed binary originals are cached before apply with empty filename and no invented ledger attachment',async t=>{
 let captured;const f=await setup(t,{runner:async request=>{const value=batch(request,true);value.messages[0].payload.parts[1].filename='';value.messages[0].payload.parts[1].mimeType='image/png';captured=value;return value;}});
 const source={...expected,filename:'',mimeType:'image/png',size:Buffer.from('ORIGINAL generic binary\0\u0001').length};let applied=false;
 f.deps.collectInvoices=async()=>{const cache=createMailAttachmentCache(join(f.directory,'mail-attachments'));assert.equal((await cache.lookup(source)).filename,'');assert.equal((await cache.readSource(source)).length,source.size);const {normalizeMail}=await import('../apps/worker/dist/gmail-client.js');assert.deepEqual(normalizeMail(captured.messages[0]).attachments,[]);applied=true;};
 await f.runtime.collectInvoices();assert.equal(applied,true);assert.deepEqual(await createMailAttachmentCache(join(f.directory,'mail-attachments')).readSource(source),Buffer.from('ORIGINAL generic binary\0\u0001'));
});

test('cache-only original miss never starts a retrieval and malformed policy cannot revoke verified private bytes',async t=>{
 let runs=0;const f=await setup(t,{runner:async()=>{runs++;throw Error('must not run');}});
 await assert.rejects(f.runtime.attachment(expected,{cacheOnly:true}),/Prepare this original/);assert.equal(runs,0);
 const bytes=Buffer.alloc(expected.size,1);await createMailAttachmentCache(join(f.directory,'mail-attachments')).save(expected,{...expected,bytes});
 await writeFile(join(f.directory,'mail-source-policy.json'),'{');assert.deepEqual(await f.runtime.attachment(expected,{cacheOnly:true}),bytes);assert.equal(runs,0);
 await assert.rejects(f.runtime.attachment({...expected,attachmentId:'missing'},{cacheOnly:true}));assert.equal(runs,0);
});
test('original job external cancellation aborts retrieval and holds shared lock through shutdown',async t=>{
 let start,release;const started=new Promise(r=>start=r),controller=new AbortController();
 const f=await setup(t,{originalRunner:async(_request,{signal})=>new Promise((resolve,reject)=>{start();signal.addEventListener('abort',()=>{release=()=>reject(Error('stopped'));},{once:true});})});
 const running=f.runtime.attachment(expected,{signal:controller.signal});await started;controller.abort();assert.equal(f.runtime.isBusy(),true);release();await assert.rejects(running);assert.equal(f.runtime.isBusy(),false);assert.equal((await readdir(f.directory)).includes('mail-attachments'),false);
});


test('held-source opt-in is invoice-only and never creates partial grocery or explicit import application',async t=>{
 const calls=[];const f=await setup(t,{runner:async(request,options)=>{
  calls.push({request,options});const mail=raw();mail.payload={mimeType:'multipart/mixed',headers:mail.payload.headers,body:{size:0},parts:[mail.payload,
   {mimeType:'application/ics',filename:'event.ics',readAttachmentSupported:false,body:{size:631,attachmentId:'calendar1'},parts:[]}]};
  return{schema:1,account:request.account,messages:[mail],attachments:[],heldMessages:[{messageId:mail.id,attachments:[{attachmentId:'calendar1',filename:'event.ics',mimeType:'application/ics',size:631,reason:'unsupported_attachment'}]}],
   queries:request.queries.map(q=>({...q,complete:true,pages:[{messageIds:[mail.id]}]}))};
 }});
 await f.runtime.collectInvoices();assert.equal(calls[0].options.allowHeldMessages,true);assert.equal(f.calls.length,1);
 assert.equal((await f.calls[0][1].source.held(account)).length,1);
 await assert.rejects(f.runtime.collectGroceries());assert.equal(calls[1].options.allowHeldMessages,undefined);assert.equal(f.calls.length,1);
 await assert.rejects(f.runtime.importBlueCross(account.email,['abcdef123456'],false));assert.equal(calls[2].options.allowHeldMessages,undefined);assert.equal(f.calls.length,1);
 assert.ok(!(await readdir(f.directory)).includes('mail-attachments'),'No unavailable original is cached');
});

test('invoice cache stores the other original and requires no invented calendar bytes',async t=>{
  const f=await setup(t,{runner:async request=>{
    const result=batch(request,true);
    result.messages[0].payload.parts.push({filename:'synthetic.ics',mimeType:'text/calendar',
      headers:[{name:'Content-Type',value:'text/calendar; method=REQUEST'}],readAttachmentSupported:false,
      body:{size:38,attachmentId:'synthetic-calendar'}});
    return result;
  }});
  await f.runtime.collectInvoices();
  assert.equal(f.calls.length,1);
  const bytes=await createMailAttachmentCache(join(f.directory,'mail-attachments')).readSource({...expected,size:Buffer.from('ORIGINAL generic binary\0\u0001').length});
  assert.ok(bytes?.length);
  await assert.rejects(f.runtime.collectGroceries());assert.equal(f.calls.length,1);
});

test('paired invoice status retains only the model failure category across restart',async t=>{
 const failure=new GmailPluginCollectionError('model_unavailable');failure.stage='model_selection';
 const f=await setup(t,{runner:async()=>{throw failure;}});
 await assert.rejects(f.runtime.collectInvoices());
 const restored=new MailCollectionRuntime(f.deps);await restored.accounts();
 assert.deepEqual(restored.status().failure,{code:'model_unavailable',stage:'model_selection'});
});

for(const timed of [true,false])test('invoice isolation identifies '+(timed?'the runtime deadline':'explicit cancellation')+' after restart',async t=>{
 let started;
 const ready=new Promise(resolve=>{started=resolve;});
 const f=await setup(t,{timeoutMs:timed?100:10_000,runner:async(_request,{signal})=>new Promise((_,reject)=>{
   const stop=()=>{
     const e=new GmailPluginCollectionError('timeout_or_cancelled');e.stage='isolation_before';
     e.diagnostics={callInBatch:4,inventoryProcessSucceeded:false,privatePayload:'PRIVATE'};
     reject(e);
   };
   signal.addEventListener('abort',stop,{once:true});started();if(signal.aborted)stop();
 })});
 const keeper=setTimeout(()=>{},10_000);t.after(()=>clearTimeout(keeper));
 const run=f.runtime.collectInvoices();await ready;if(!timed)assert.equal(f.runtime.cancel(),true);
 await assert.rejects(run);
 const next=new MailCollectionRuntime(f.deps);await next.accounts();
 assert.deepEqual(next.status().failure,{code:'timeout_or_cancelled',stage:'isolation_before',
   diagnostics:{callInBatch:4,inventoryProcessSucceeded:false,operationDeadlineExpired:timed,operationCancelled:!timed}});
 assert.equal(f.calls.length,0);assert.equal(f.runtime.isBusy(),false);
});

test('verified invoice reads renew inactivity only; the fixed phase deadline still aborts the whole retrieval',async t=>{
 const deadlines = new Map(), realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
 t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
   if(ms!==720_000 && ms!==10_800_000)return realSet(fn,ms,...args);
   const handle={fire:fn,refreshes:0,unref(){return this;},refresh(){this.refreshes++;return this;}};
   deadlines.set(ms,handle);return handle;
 });
 t.mock.method(globalThis,'clearTimeout',h=>{
   if (![...deadlines.values()].includes(h)) realClear(h);
 });
 let reachedHardStop=false;
 const f=await setup(t,{runner:async(_request,{signal,onVerifiedInvoiceRead})=>{
   for(let i=0;i<20;i++)onVerifiedInvoiceRead();
   assert.equal(deadlines.get(720_000).refreshes,20);
   assert.equal(deadlines.get(10_800_000).refreshes,0);
   deadlines.get(10_800_000).fire();
   assert.equal(signal.aborted,true);
   assert.throws(onVerifiedInvoiceRead);
   reachedHardStop=true;
   return batch(_request);
 }});
 await assert.rejects(f.runtime.collectInvoices());
 assert.equal(reachedHardStop,true);assert.equal(f.calls.length,0);assert.equal(f.runtime.isBusy(),false);
});
