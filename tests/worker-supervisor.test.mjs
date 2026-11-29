import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

test('Windows supervisor preserves active workers and rejects unsafe startup conditions', { skip: process.platform !== 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'familyhub-supervisor-test-'));
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  const script = join(directory, 'verify.ps1');
  await writeFile(join(directory, 'pairing-key.txt'), 'synthetic-supervisor-key');
  await writeFile(script, `
$ErrorActionPreference='Stop'
$global:entry=${quote(resolve('apps/worker/dist/index.js'))}
$global:node=${quote(process.execPath)}
$global:scenario=''
$global:launches=0
function global:Get-CimInstance {
  param($ClassName,$Filter,$Namespace,$Property,$ErrorAction)
  if($global:scenario -eq 'unavailable'){throw 'Synthetic inventory unavailable.'}
  if($ClassName -eq 'MSFT_NetTCPConnection'){
    if($global:scenario -ne 'missing') { [pscustomobject]@{LocalAddress=$(if($global:scenario -eq 'public'){'0.0.0.0'}else{'127.0.0.1'});OwningProcess=$(if($global:scenario -eq 'foreign'){999}else{123})} }
    return
  }
  $command='"'+$global:node+'" "'+$global:entry+'"'
  if($global:scenario -ne 'missing') { [pscustomobject]@{ExecutablePath=$global:node;CommandLine=$command;ProcessId=123} }
  if($global:scenario -eq 'duplicate') { [pscustomobject]@{ExecutablePath=$global:node;CommandLine=$command;ProcessId=124} }
}
function global:Start-Process { $global:launches++ }
function global:Start-Sleep { throw 'SYNTHETIC_STOP' }
function global:Invoke-WebRequest { [pscustomobject]@{Content='{"status":"ok","capabilities":["worker-startup-preservation-v1"]}';Headers=@{'X-Content-Type-Options'='nosniff'}} }
$workerSha=(Get-FileHash -LiteralPath $global:entry).Hash
$securitySha=(Get-FileHash -LiteralPath (Join-Path (Split-Path $global:entry) 'request-security.js')).Hash
foreach($case in @('healthy','missing','public','foreign','duplicate','unavailable','wrong-hash')) {
  $global:scenario=$case; $global:launches=0; $message=''
  $pin=if($case -eq 'wrong-hash'){'0'*64}else{$securitySha}
  try { & ${quote(resolve('scripts/Run-WorkerSupervisor.ps1'))} -DataDirectory ${quote(directory)} -NodePath $global:node -Port 47130 -WorkerSha256 $workerSha -RequestSecuritySha256 $pin }
  catch { $message=$_.Exception.Message }
  if($case -in @('healthy','missing')) {
    if($message -ne 'SYNTHETIC_STOP') { throw "Expected bounded simulation stop for $case" }
    $expected=$(if($case -eq 'missing'){1}else{0})
    if($global:launches -ne $expected) { throw "Incorrect launch count for $case" }
  } else {
    if($message -eq 'SYNTHETIC_STOP' -or !$message -or $global:launches -ne 0) { throw "Unsafe scenario did not fail closed: $case" }
  }
}
Write-Output 'Supervisor safety scenarios passed.'
`);
  try {
    const { stdout } = await promisify(execFile)(process.env.FAMILYHUB_TEST_POWERSHELL || 'powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script], { timeout: 30000 });
    assert.match(stdout, /Supervisor safety scenarios passed/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Windows operator entry restarts its real isolated worker with the same pairing and files', {
  skip: process.platform !== 'win32', timeout: 130_000
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'familyhub-real-supervisor-'));
  const isAlive = async () => {
    try { return (await fetch(health,{headers,signal:AbortSignal.timeout(800)})).ok; }
    catch { return false; }
  };
  const until = async (predicate, message, ms = 48_000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await delay(200);
    }
    throw new Error(message);
  };
  const key = 'synthetic-supervisor-process';
  const state = '{"watches":[{"Id":"keep","Auto":false}],"retained":"fixture"}';
  for (const [file,value] of [['pairing-key.txt',key],['state.json',state],['worker.log','prior fixture log']]) {
    await writeFile(join(directory,file), value);
  }
  const socket = createServer();
  socket.listen(0,'127.0.0.1'); await once(socket,'listening');
  const port = socket.address().port; await new Promise(resolve=>socket.close(resolve));
  const health = 'http://127.0.0.1:'+port+'/health';
  const headers = {'x-familyhub-key':key, Origin:'https://vdskevin009.github.io'};
  const digest = async file => createHash('sha256').update(await readFile(resolve('apps/worker/dist',file))).digest('hex');
  const args = ['-NoProfile','-NonInteractive','-File',resolve('scripts/Run-WorkerSupervisor.ps1'),
    '-DataDirectory',directory,'-NodePath',process.execPath,'-Port',String(port),
    '-WorkerSha256',await digest('index.js'),'-RequestSecuritySha256',await digest('request-security.js')];
  const shell = process.env.FAMILYHUB_TEST_POWERSHELL || 'powershell.exe';
  const env = {...process.env, FAMILYHUB_TEST_CONTROL_DIR:directory,
    FAMILYHUB_CODEX_PATH:join(directory,'unavailable-fixture-executable'),
    NODE_OPTIONS:'--import='+new URL('./fixtures/worker-startup-offline.mjs',import.meta.url).href};
  let output = '', errors = '';
  const startOwner = () => {
    const child = spawn(shell,args,{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    child.stdout.on('data',chunk=>{output+=chunk;}); child.stderr.on('data',chunk=>{errors+=chunk;});
    return child;
  };
  let owner = startOwner(), exit = once(owner,'exit');
  const launches = async () => (await readdir(directory)).filter(f=>/^started-\d+$/.test(f));
  const ready = async n => {
    if (owner.exitCode !== null) throw Error('Synthetic supervisor exited before readiness: '+errors.slice(0,700));
    return (output.match(/Verified worker ready\./g)||[]).length===n && await isAlive();
  };
  try {
    await until(()=>ready(1),'Initial synthetic worker readiness was not observed.');
    const [first] = await launches();
    assert.ok(first);
    await promisify(execFile)(shell,args,{env,windowsHide:true,timeout:20_000});
    assert.deepEqual(await launches(),[first]);
    await writeFile(join(directory,first.replace('started-','stop-')),'');
    await until(()=>ready(2),'Replacement synthetic worker readiness was not observed.');
    assert.equal((await launches()).length,2);
    const reply=await (await fetch(health,{headers})).json();
    assert.ok(reply.capabilities.includes('worker-startup-preservation-v1'));
    assert.equal(await readFile(join(directory,'pairing-key.txt'),'utf8'),key);
    assert.equal(await readFile(join(directory,'state.json'),'utf8'),state);
    assert.equal(await readFile(join(directory,'worker.log'),'utf8'),'prior fixture log');
    owner.kill(); await exit;
    owner=startOwner(); exit=once(owner,'exit');
    await until(()=>ready(3),'A new operator did not recognise the existing synthetic child.');
    assert.equal((await launches()).length,2);
    assert.ok(!output.includes(key) && !errors.includes(key));
  } finally {
    if (owner.exitCode===null && owner.signalCode===null) owner.kill();
    await exit;
    for(const started of await launches()) await writeFile(join(directory,started.replace('started-','stop-')),'');
    await until(async()=>!(await isAlive()),'Synthetic worker did not stop.',10_000);
    await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
