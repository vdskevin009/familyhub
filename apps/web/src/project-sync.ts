import { date as sourceTimestamp } from '../../worker/src/property-model';

const reasons = {
  'source-unavailable': 'The listing source was unavailable.',
  'incomplete-coverage': 'Only part of the search was checked.',
  'ingest-failed': 'The import could not be verified.',
  'not-run': 'The search did not run.',
} as const;

type Reason = keyof typeof reasons;
type Success = { attemptedAt: string; finishedAt: string; newListings: number };
type Attempt = (Success & { status: 'success'; reason: null }) | {
  attemptedAt: string;
  finishedAt: string | null;
  status: 'partial' | 'failed' | 'skipped' | 'unknown';
  newListings: null;
  reason: Reason | null;
};
export type ProjectSync = { latestAttempt: Attempt | null; lastSuccess: Success | null };

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function instant(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v)) return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && ms <= Date.now() && new Date(ms).toISOString().slice(0, 19) === v.slice(0, 19);
}
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function readSuccess(v: unknown): Success | null {
  if (!record(v) || !instant(v.attemptedAt) || !instant(v.finishedAt) || Date.parse(v.finishedAt) < Date.parse(v.attemptedAt) || !count(v.newListings)) return null;
  return { attemptedAt: v.attemptedAt, finishedAt: v.finishedAt, newListings: v.newListings };
}

function readAttempt(v: unknown): Attempt | null {
  if (!record(v) || !instant(v.attemptedAt)) return null;
  if (v.status === 'success') {
    const success = readSuccess(v);
    return success && v.reason === null ? { ...success, status: 'success', reason: null } : null;
  }
  if (v.status === 'unknown' && v.finishedAt === null) {
    return { attemptedAt: v.attemptedAt, finishedAt: null, status: 'unknown', newListings: null, reason: null };
  }
  if (!(v.status === 'partial' || v.status === 'failed' || v.status === 'skipped')
    || !instant(v.finishedAt) || Date.parse(v.finishedAt) < Date.parse(v.attemptedAt)) return null;
  const reason = typeof v.reason === 'string' && Object.hasOwn(reasons, v.reason) ? v.reason as Reason : null;
  return { attemptedAt: v.attemptedAt, finishedAt: v.finishedAt, status: v.status, newListings: null, reason };
}

// Older workers return listings without run evidence. Keep their cards usable.
export function parseProjectSync(v: unknown): ProjectSync {
  if (!record(v)) return { latestAttempt: null, lastSuccess: null };
  const latestAttempt = readAttempt(v.latestAttempt), lastSuccess = readSuccess(v.lastSuccess);
  if (latestAttempt && lastSuccess && Date.parse(lastSuccess.attemptedAt) > Date.parse(latestAttempt.attemptedAt)) {
    return { latestAttempt: null, lastSuccess: null };
  }
  if (latestAttempt?.status === 'success') {
    // Overlapping searches can finish out of order. The latest success by finish time must cover this one.
    if (!lastSuccess || Date.parse(lastSuccess.finishedAt) < Date.parse(latestAttempt.finishedAt) ||
        (Date.parse(latestAttempt.attemptedAt) === Date.parse(lastSuccess.attemptedAt) &&
         Date.parse(latestAttempt.finishedAt) === Date.parse(lastSuccess.finishedAt) &&
         latestAttempt.newListings !== lastSuccess.newListings)) return { latestAttempt: null, lastSuccess: null };
  }
  return { latestAttempt, lastSuccess };
}

export function observedChangeAt(v: unknown, observedAt: string): string | null {
  return sourceTimestamp(v) && Date.parse(v) <= Math.min(Date.now(), Date.parse(observedAt)) ? v : null;
}
export { reasons as syncReasons };
