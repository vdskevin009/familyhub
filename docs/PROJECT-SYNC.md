# Listing search receipts

Projects → Vehicles and Property search show the latest recorded search attempt and the latest completed successful search. The dates on an individual card describe the listing. A sourced publication date and the observed time of a material change have different meanings. An observation-only replay does not establish that a search ran.

The existing `scripts/vehicle-ingest.mjs` and `scripts/property-ingest.mjs` accept a private terminal run envelope in the normal `--file` argument. Preview and apply use the same commands as the observation-array flow. Legacy arrays continue to ingest observations and leave search status unchanged. A receipt-aware apply requires the paired endpoint's `project-sync-receipts-v1` capability.

The producer records its actual run ID, start and terminal times, the source checks planned for that run, and the outcome/time of each check. Every complete source result identifies the eligible listings that the check found, including an explicit empty list when appropriate. The producer must obtain that evidence from the source check before staging. Emit a success envelope only after every planned source has provided a complete result for the intended search. A scheduled start, a successful job exit, a matching listing page, and an empty staging file cannot establish that completeness. Propagate a source outage, missing coverage, partial read or skipped search at the end of the existing run. If the producer has no trustworthy execution record, leave the status unknown.

Success covers the sources declared for that run. For a plan containing sources A and B, a completed check of A alone cannot establish success. The worker cannot independently establish which sources a separately managed watch was required to search. Before activation, the operator must confirm that the existing producer obtains its plan from the reviewed watch and supplies all its required checks. A source that omits a listing from its own results cannot be detected from this handoff.

Synthetic complete search with zero eligible observations:

```json
{
  "schema": 1,
  "project": "vehicle",
  "runId": "synthetic-source-run-1",
  "attemptedAt": "2026-01-02T10:00:00Z",
  "finishedAt": "2026-01-02T10:01:00Z",
  "status": "success",
  "reason": null,
  "expectedSources": ["synthetic-provider"],
  "sourceResults": [
    {"source": "synthetic-provider", "outcome": "complete", "checkedAt": "2026-01-02T10:00:50Z", "eligibleListingIds": []}
  ],
  "observations": []
}
```

Use `property` for Property. Use non-personal stable keys for source and run identities. At most 64 distinct planned sources and 100 validated observations are accepted. UTC timestamps include the offset `Z`; checks must fall within the attempt and terminal timestamps must not be in the future. For `partial`, `failed` or `skipped`, use a bounded reason (`incomplete-coverage`, `source-unavailable`, `ingest-failed` or, for a skipped search, `not-run`). Failed and skipped runs contain no observations. A skipped run contains no source results. A provider check may report `complete`, `partial` or `failed`.

The worker validates the manifest and observation identities, records an unconfirmed run before any observation write, serializes intake for that domain and rereads the immutable store. Success requires an exact match between the eligible listing identities reported by those sources and the identities in the staged observations. A reported eligible listing missing from staging, or a write that cannot be confirmed, leaves the count unknown. On success the worker counts distinct newly inserted **listing IDs**, regardless of how many observations were added. Reusing the run ID and identical manifest returns the saved result. A changed manifest with the same run ID conflicts. After a crash or uncertain response the helper reads the existing run and never repeats a POST. An unfinished run remains unconfirmed; the earlier success remains independently visible. Only an authenticated successful run can publish a zero. The receipt stores the manifest digest and bounded outcome; raw source text and media stay out of the status.

The paired project snapshot adds `sync.latestAttempt` and `sync.lastSuccess`. A missing, unreadable or corrupt receipt history yields unknown status while valid cards remain available. No historical run is reconstructed from observation or file times.

The external watches and their installed helper copies are separately managed. Until those existing producers record terminal scope and use the reviewed helper on every outcome, their actual search results remain unverified. This change neither installs a helper nor changes a schedule.

Local synthetic acceptance uses `tests/project-sync.test.mjs` and `apps/web/tests/project-sync-browser.mjs`. The existing project intake scripts submit fixture runs to a temporary paired worker. The browser opens Projects and enters each listing view at 390 px. See [Property with zero new listings](reviews/project-sync-20261129/property-zero-390.png), [Property after a failed attempt](reviews/project-sync-20261129/property-failed-390.png), [Vehicles with zero new listings](reviews/project-sync-20261129/vehicle-zero-390.png) and [Vehicles after a failed attempt](reviews/project-sync-20261129/vehicle-failed-390.png). These captures use fictional listings. Production acceptance requires a separately authorized deployment and the next genuine scheduled handoff.

With a 2.30.3 PC service, the web update can explain that the outcome is unknown and keep existing listings usable. A separate compatibility check used the original 2.30.3 Property and Vehicles model and store modules in temporary directories. Four fictional observations in each project produced three distinct cards. Chrome at 390 px displayed all six identities across the two views, without a sync timestamp, a change date or a zero count. The check used a local HTTP fixture for these snapshots. See [Property with the older contract](reviews/project-sync-20261129/property-legacy-2303-390.png) and [Vehicles with the older contract](reviews/project-sync-20261129/vehicle-legacy-2303-390.png). Reporting a verified search result requires both the compatible worker and a normal producer that supplies terminal receipts.

## Private operational audit (no UI impact)

The scheduled observation-array helpers can opt in to a separate import log with
`--audit-dir <existing-private-absolute-directory> --run-id <stable-execution-id> --helper-revision <40-character-verified-git-sha>`.
Use a supervisor-created, owner-only directory on the computer running the collector.
This is not the terminal-envelope mode: it does not update the search status shown
in the app, change listing checks, or replay any historic runs. Preview never writes a receipt.

For each execution the helper publishes a started record and, on completion, a
separate final JSON record. It verifies observations against the existing paired
readback and writes only counts, timestamps, coverage, stage and status; no listing
IDs, addresses, URLs, response bodies or credentials. New and updated counts
are distinct listing identities compared to the initial snapshot. Duplicate counts
refer to observation IDs, not listing IDs. A started-only record is unknown;
never infer success or retry writes from it. Print the final receipt to the
scheduler's report so the nightly review needs no access to listing data.

Set `--search-coverage complete` only with evidence that all planned sources
were checked; otherwise use `partial` or the `unverified` default. A fully
checked run with no new or updated observations is `no-changes`. No receipt
for a run that could not start the helper is not a verified zero; the scheduler
should report that blocker separately. Install and pin the helpers and their
dependencies before changing a scheduled invocation. Preserve the original
schedules, filters, per-write readback, and authorization. Verify the first genuine
scheduled run for both projects; do not replay historical imports for validation.
