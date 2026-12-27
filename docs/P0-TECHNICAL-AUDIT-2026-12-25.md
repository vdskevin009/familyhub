# P0 collection integrity audit — 2026-12-25

Refs #305, #309, #407, #336; incremental transaction recovery #373 remains a separate delivered implementation. This candidate is based on main `3e397d91f5a7b15de4ae478deb34dee2b32b2a6e`. All input fixtures are synthetic. No installed worker, credential, private ledger, device, source mailbox, insurer portal or financial provider was accessed or changed.

## Publication and installed build

| Evidence | Observed |
|---|---|
| Public [release.json](https://vdskevin009.github.io/familyhub/release.json) | `3f989c80f95c841068895072209962062d7b29bb`, built 2026-12-24 20:08:03 UTC, plugin-only |
| Tested published build | [CI 51658555950](https://github.com/vdskevin009/familyhub/actions/runs/51658555950), success; tested-build-51658555950-1, artifact 17798375987 |
| Approved publication | [51660595845](https://github.com/vdskevin009/familyhub/actions/runs/51660595845), success: artifact revision/all file digests and published index check passed |
| Current main | `3e397d91f5a7b15de4ae478deb34dee2b32b2a6e`, three commits ahead of the published SHA |
| Tested main | [CI 51731662061](https://github.com/vdskevin009/familyhub/actions/runs/51731662061), success; tested-build-51731662061-1, artifact 17826882873 |
| Worker source version | 2.30.9 on **both** revisions; cannot establish which compiled files actually run |

The newer tested artifact is not evidence of publication or worker installation. Keep the existing owner authorization/release gate. The candidate does not assign an installed version or modify the supervisor/pairing/security configuration.

## Reproduced and corrected

| Area | Synthetic reproduction | Candidate behavior |
|---|---|---|
| Gmail | A direct full-message read returned a different ID from the requested one. The wrong message was indexed and the page watermark advanced. | Reject the mismatch at the legacy-source boundary. The failed page's previous watermark and success date are retained; the correct next scan recovers once, then a replay leaves the ledger identical. The plugin-batch path already verifies identities; no source-policy change. |
| Combined receipts | The same source and line IDs with an altered original PDF were reported unchanged. An unfamiliar Jane layout with distinct invoice references could fall through to aggregate classification. | Newly separated lines carry the digest of the original single PDF. A readable native Gmail receipt with an unverified original leaves its scan page unfinished so the next normal scan can retry without creating an aggregate or confirmed lines. Connector replays compare the verified digest as well as IDs, preserve manual choices and never overwrite a differing original. Older native rows lacking a digest require review; original cached connector hashes can still prove exact replay. Recognized multiple distinct invoice references on unsupported layouts abstain. |
| Blue Cross | Missing/conflicting grand totals and repeated claim IDs with differing page markup could be reported complete. An exact claim ID could silently change patient/service date. | Require an observed consistent grand total matching page arithmetic; repeated identities are incomplete; conflicting patient/date evidence is ambiguous. No automatic apply from an incomplete/ambiguous full collection. Existing pending/paid semantics, known zero, monetary fields and operator recovery stay intact. |
| Plaid | A posted transaction referred to a retired pending ID from another account; active pending and posted events for one predecessor could coexist. | Reject both contradictory lifecycle conditions before a candidate register/checkpoint is produced. A consistent same-account retired predecessor still works; existing exact-ID replays and owner decisions are unchanged. |

The supported combined format remains deliberately narrow (one original PDF, explicit invoice rows and a single proven patient payment). Unrecognized layouts, legacy aggregate records and multi-PDF cases needing selection are not restructured automatically. No gross amount, reimbursement, transaction, balance, claim submission or coverage is invented.

## Verification boundary

- Source and selected build/test files were read from the exact main revision; the initially retrieved 538 files matched their Git blob hashes. Dependency installation used the repository lockfile. Local TypeScript checks and web/worker builds passed.
- The final focused run passed 63/63 tests. Seven new focused regressions reproduce failures against the previous code and exercise the corrected paths, including preserved manual choices, replays and checkpoint recovery. The broadened invoice run passed 589 tests, skipped four Windows-only tests and could not execute three existing browser cases because the exact Playwright browser was unavailable (download failed). The UI contract tests passed 93/93 using the Node TypeScript loader; 79 Claims tests passed including the rendered block-reason tests. Plaid/account/recovery regressions passed 86/87 with one Windows-only DPAPI test skipped. The last repeated-claim-identity regression was added after the broadened run and rechecked in the final focused suite.
- Retained .NET and full browser execution, remote candidate CI, publishing and install are separate gates. `dotnet` is unavailable in this executor. No test here proves genuine household coverage, successful authentication or the installed state.

## Private operator acceptance (read-only first)

1. Download the **approved, exact tested-build** artifact; verify its archive digest in GitHub Actions and its `build.revision` / `build.sha256` manifest before comparing. In the extracted artifact compare every worker-dist SHA-256 with the actual running installation's compiled files (including subsidiary modules), not just the Git checkout HEAD, health version or supervisor entry hash. Unexpected, missing or modified files require review, not automatic replacement; confirm the installed process path and authenticated health through the existing private route. Record only safe pass/fail/counts. Do not print pairing keys or copy private state to GitHub.
2. On the existing natural Gmail schedule, capture the before/after document identity counts, held counts, per-account watermarks, terminal outcomes and manual-decision counts twice. Inspect exact message/attachment identities privately; no duplicate or unverified coverage should be promoted. A genuinely new message may legitimately change the second scan.
3. For #407, inspect original PDF row identity, date and patient-paid amounts against the cases; sum the patient shares once, keep gross/insurer amounts unknown unless corroborated, and compare manual classification, match and workflow decisions before/after. Old aggregate/ambiguous documents remain for explicit review.
4. Observe a natural Blue Cross execution to terminal completion. Verify the real selected scope, page sequence, grand total and distinct claim IDs; compare saved reimbursement evidence with the original statements, including known zero vs unknown. Do not submit a claim or force an uncertain retry.
5. For Plaid, compare approved-account identifiers, exact posted/removed source IDs, signed cents, currencies, balance observation times and private checkpoint lineage. Repeat with the ordinary runner and verify no duplicate row, unexplained balance change or changed manual decision. Do not create a new provider connection, run a backfill or send a payment.

No approval, merge, publication, worker install, scheduler edit or production acceptance is implied by this document.
