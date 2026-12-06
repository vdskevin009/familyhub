/** Private audit sidecar for the unchanged, paired legacy listing import. */
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

async function publish(dir, name, value) {
  const temporary = join(dir, '.' + randomUUID() + '.tmp');
  await writeFile(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  try { await link(temporary, join(dir, name)); }
  finally { await unlink(temporary).catch(() => {}); }
}

export async function beginImportAudit(project, args, option) {
  if (!args.includes('--audit-dir')) return null;
  const dir = option('--audit-dir');
  const runId = option('--run-id');
  const helperRevision = option('--helper-revision');
  const coverage = option('--search-coverage') ?? 'unverified';
  if (!dir || !isAbsolute(dir) || !(await lstat(dir)).isDirectory() ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(runId ?? '') ||
      !/^[0-9a-f]{40}$/.test(helperRevision ?? '') ||
      !['complete', 'partial', 'unverified'].includes(coverage)) {
    throw Error('Invalid private listing import audit configuration');
  }
  const prefix = project + '-' + createHash('sha256').update(runId).digest('hex');
  const run = { schema: 1, project, runId, helperRevision, coverage, startedAt: new Date().toISOString() };
  try { await publish(dir, prefix + '.started.json', { ...run, status: 'unknown' }); }
  catch { throw Error('Private listing import audit unavailable or run already exists; no write'); }
  let stage = 'preflight', attempted = false, duplicates = 0;
  const newlyAdded = new Set(), updated = new Set();
  const finish = async (status, readback) => {
    const receipt = { ...run, status, stage, readback, finishedAt: new Date().toISOString(),
      addedListings: newlyAdded.size, updatedListings: updated.size, duplicateObservations: duplicates };
    try { await publish(dir, prefix + '.finished.json', receipt); }
    catch { throw Error('Private listing import receipt could not be finalized; no replay'); }
    return receipt;
  };
  return {
    processing() { stage = 'import'; },
    writing() { attempted = true; },
    duplicate() { duplicates++; },
    verified(listingId, existed) { (existed ? updated : newlyAdded).add(listingId); },
    async complete(total) {
      stage = 'readback';
      return finish((coverage !== 'complete') ? 'partial' :
        (newlyAdded.size + updated.size === 0 ? 'no-changes' : 'success'),
        total === 0 ? 'not-needed' : 'verified');
    },
    async failure() { return finish(attempted ? 'partial' : 'failed', 'unconfirmed'); },
  };
}
