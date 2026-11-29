/** Normal paired intake of a terminal search result. No source collection, scheduler, or browser interaction. */
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { checkProjectRunRows, parseProjectRun, projectRunFingerprint } from '../apps/worker/dist/project-sync.js';

export async function ingestProjectRun(project, input, validate, args, option) {
  const run = parseProjectRun(input, project);
  if (!args.includes('--apply')) {
    const rows = run.observations.map(validate);
    checkProjectRunRows(run, rows);
    console.log(JSON.stringify({preview:true,observations:rows.length,writes:0}));
    return;
  }
  const endpoint = new URL(option('--endpoint') || 'http://127.0.0.1:4713');
  if (!(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw Error('Use the existing paired endpoint origin');
  const path = option('--key-file');
  if (!path) throw Error('Existing pairing key file required');
  const key = (await readFile(path,'utf8')).trim();
  if (!key) throw Error('Empty pairing key');
  const headers = {'x-familyhub-key':key};
  const read = async route => {
    const r = await fetch(new URL(route,endpoint),{headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15_000)});
    if (!r.ok) throw Error('Private receipt read refused; no replay');
    return r.json();
  };
  const base = '/' + project + '-project';
  const health = await read('/health');
  if (!health.capabilities?.includes(project+'-project-v1') || !health.capabilities.includes('project-sync-receipts-v1')) throw Error('Listing sync receipt capability unavailable; no write');
  const body = JSON.stringify(run);
  if (Buffer.byteLength(body)>3_250_000) throw Error('Listing sync batch exceeds intake size');
  let duplicate = null;
  try {
    const r = await fetch(new URL(base+'/sync-runs',endpoint),{method:'POST',headers:{...headers,'content-type':'application/json'},
      body,redirect:'error',signal:AbortSignal.timeout(60_000)});
    if (r.ok) duplicate = (await r.json()).duplicate;
  } catch { /* Read the actual result, never resend an uncertain write. */ }
  const receipt = await read(base+'/sync-runs/'+encodeURIComponent(run.runId));
  if (receipt.digest !== projectRunFingerprint(run) || receipt.attempt?.status !== run.status
    || receipt.attempt.reason !== run.reason || receipt.attempt.finishedAt !== run.finishedAt) {
    throw Error('Run did not complete as reported; inspect the stored status before retry');
  }
  const rows = run.observations.map(validate);
  if (rows.length) {
    const snapshot = await read(base);
    if (!Array.isArray(snapshot.observations)) throw Error('Invalid project readback');
    const persisted = new Map(snapshot.observations.map(row=>[row.id,validate(row)]));
    if (!rows.every(row=>isDeepStrictEqual(persisted.get(row.id),row))) throw Error('Listing readback failed; no replay');
  }
  console.log(JSON.stringify({verified:true,duplicate,observations:rows.length,attempt:receipt.attempt}));
}
