import { type ProjectSync, syncReasons } from '../project-sync';

const instantFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver', year: 'numeric', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const calendarFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric',
});

function Timestamp({ at }: { at: string }) {
  return <time dateTime={at}>{instantFormat.format(new Date(at))}</time>;
}

export function ProjectSyncNote({ sync, compact=false, explainMissingReceipt=!compact }: { sync: ProjectSync; compact?:boolean; explainMissingReceipt?:boolean }) {
  const { latestAttempt: attempt, lastSuccess } = sync;
  const titles = {
    partial: 'Sync partially completed', failed: 'Sync failed', skipped: 'Sync skipped', unknown: 'Sync outcome unknown',
  };
  const heading = attempt?.status === 'success'
    ? `Sync succeeded · ${attempt.newListings} new ${attempt.newListings === 1 ? 'listing' : 'listings'} saved`
    : attempt ? titles[attempt.status] : 'Sync status unknown';
  const ageDays = attempt ? Math.floor((Date.now() - Date.parse(attempt.finishedAt ?? attempt.attemptedAt)) / 86_400_000) : 0;
  const body = <section className="project-sync" aria-label="Listing sync" data-outcome={attempt?.status ?? 'unknown'}>
    <h2>{heading}</h2>
    {attempt?.status === 'success' && <p>Covers the sources reported for this run.</p>}
    {attempt?.reason && <p>{syncReasons[attempt.reason]}</p>}
    {explainMissingReceipt && !attempt && <p>No sync receipt is available to confirm success or failure.</p>}
    {attempt && <dl>
      <div><dt>Last attempt</dt><dd><Timestamp at={attempt.attemptedAt}/></dd></div>
      <div><dt>Last success</dt><dd>{lastSuccess ? <Timestamp at={lastSuccess.finishedAt}/> : 'Unknown'}</dd></div>
    </dl>}
    {!attempt && lastSuccess && <p>Last success <Timestamp at={lastSuccess.finishedAt}/></p>}
    {ageDays >= 2 && <p className="project-sync-age">Latest receipt is {ageDays} days old.</p>}
  </section>;
  if (!compact) return body;
  return <details className="project-sync-compact"><summary>{!attempt?"Sync unknown":attempt.status==="success"?"Synced · "+attempt.newListings+" new":titles[attempt.status]}{ageDays>=2?" · Stale":""}</summary>{body}</details>;
}

export function ListingDates({ listedOn, updatedAt }: { listedOn?: string; updatedAt: string | null }) {
  if (!listedOn && !updatedAt) return null;
  return <div className="project-listing-dates">
    {listedOn && <span>Listed <time dateTime={listedOn}>{calendarFormat.format(new Date(listedOn + 'T00:00:00Z'))}</time></span>}
    {updatedAt && <span>Updated <Timestamp at={updatedAt}/> (observed)</span>}
  </div>;
}
