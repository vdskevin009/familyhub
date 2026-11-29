# Private contribution progress candidate (FH-FIN-020, #281)

This is a local, unconnected candidate. It does not collect Finances, install a schedule, change the active worker, or update the PWA.

The pure projection reads the existing FinanceState and a private plan. Exact source debit account and description matches are observations, never a heuristic based on recurrence. Explicit generic transfer descriptions remain an unassigned list. Positive posted debits with evidence enter observed progress; credit legs, brokerage purchases, unconfigured descriptions, ambiguous duplicates, incompatible saved manual decisions, pending records and other currencies do not. Repeated source occurrences remain distinct. The personal goal is not contribution room. Confirmed contributions and tax room remain null.

Ledger collection date remains distinct from evaluation date and provider source freshness. The current ledger does not certify provider source-as-of; sourceAsOf remains null, sourceFreshness stays unknown and status stays partial. Incomplete coverage, saved source limitations, unavailable accounts and stale observations remain visible. Date boundaries must be supplied explicitly, inclusive, as calendar dates, without interpreting tax deductibility. All household configuration belongs outside the repository.

ContributionReportStore saves immutable content-addressed projection files in a caller-supplied private directory. Complete temporary bytes are published with an exclusive hard link, read back exactly, then the temporary name is removed. Repeated and concurrent delivery deduplicate; older reports remain untouched. A failed/partial projection never advances an ingestion cursor. This is not yet a checkpointed ingestion runner. The caller must not supply a public directory.

## Personal goals measured by transfers sent

Today, Finances and Contributions read the paired `GET /contributions/progress?sourceGoals=1&ownerRules=1` endpoint. The goal accepts amounts only from a response marked `goalProjection: "owner-classified-outgoing-v1"`. An older PC can return a valid amount under different rules. In that case the screen retains the goal and deadline and shows an unknown sent amount.

The existing private owner policy supplies four reviewed selectors. Two match a whole normalized description, and two match a suffix of a structured outgoing transfer reference. Evaluation uses the recorded sending institution and the source account bound by the ordinary import. The sending-side policy in `config.sourcePersonalGoals` identifies the specific plan, owner, beneficiary and source-account fingerprint. It binds the plan identity digest and the evidence for the account and beneficiary. The institution and account come from the same verified source. An account alias, a product name or an old transfer belonging to an earlier plan cannot establish that association. All private selectors and identity evidence stay on the PC.

The goal lists only uniquely assigned posted outgoing transfers. The same canonical debit seen on a statement and in a later import counts once. Conflicting original references, ambiguous allocations, reversals, pending debits and another product cannot increase the total. TFSA is recognized as a separate destination. The two personal goals currently supported are RRSP and RESP. A subtotal can be shown with partial coverage. A known zero and the exact remainder require complete reconciled sending-side coverage for the period. The detail lists counted transfers and relevant source warnings. The flow requires no receiving account, credit, investment feed, bank connection or provider call.

The existing query-free audit projection remains separate. Its inferred rows and destination evidence stay out of personal-goal calculations and screens. A client using the earlier `sourceGoals=1` contract retains its compatible envelope. A separately configured weekly schedule is a forecast. It cannot count as a posted debit.

The synthetic fixtures in `tests/owner-goal-fixture.mjs` exercise a normal register import, a retained statement identity and the authenticated read path. Mobile acceptance opens Finances → Contributions and the goal detail. The [390 px overview](reviews/owner-classified-goals/sent-goals-390.png) and [320 px detail](reviews/owner-classified-goals/rrsp-detail-320.png) show fictional records from a temporary paired worker. Deployment of web and PC components and review of local source bindings are separate operational steps.

## Validation

Run `node --import tsx --test tests/contribution-progress.test.mjs` after dependency installation. Fixtures are synthetic. Tests cover identity/evidence exclusions, manual preservation, boundaries, freshness, deterministic replay, exact private readback, fresh-store replay and concurrent publication.

## Remaining gates

- Verify supported Finances schema and exact stable identity/sign/status/source coverage semantics.
- Map private source accounts and references to the existing ledger, without duplicate cross-provider identities or changing historical source facts.
- Reuse FinanceLibrary preview/apply with fresh expectedRevision, exact readback and repeat-import verification; do not call its TD adapter a generic Finances adapter.
- Confirm private date boundaries and configuration; preserve source exports through the supported private file-transfer route only.
- Coordinate with the owner of PR #280 before any runtime/install changes. No active worker replacement is authorized by these tests.
- Validate every dependency from the future automation environment, offline/unavailable-PC catch-up and uncertain-delivery recovery before activating the daily task.
- Add the paired API/UI projection and run the deployed user journey separately. No live financial import, schedule or UI acceptance is claimed.
## Local validation checkpoint

13 contribution calculation/storage tests and 25 existing Finance/library/change regressions passed. Complete worker and web TypeScript checks and both builds passed using existing installed dependencies via an ignored local node_modules junction. The retained .NET regression harness was not run because dotnet is unavailable on this executor. No browser journey, real-data import or daily run was performed. No runtime, source financial data, public interface or schedule was changed.

## Finances adapter and orchestration candidate

`finances-plugin-import.ts` accepts complete materialized transaction pages only, validates the cursor chain and query coverage separately, rejects truncated export previews, pending/sign/date/currency conflicts and duplicate provider identities. IDs are provider/item/account/transaction hashes, not globally assumed provider IDs. Existing account mappings and transaction resolutions are private and revision-checked. A legacy row binding preserves its immutable description/fingerprint/manual decisions while archiving the new raw evidence. Potential cross-provider duplicate amounts/dates cannot enter as new rows without resolving the old identity. Already imported provider IDs are reused and changed facts fail closed.

`contribution-sync.ts` uses an injected authoritative paired API transport for GET, preview, apply and readback. It never writes the active ledger directly. A lost apply response causes a read-only check for the exact immutable bundle hash and row facts, never a repeated apply within that run. The final report is written only after confirmed import. Same-evidence replay is deterministic; retrieval time and source freshness remain distinct.

Eight synthetic adapter/orchestration tests cover real temporary FinanceLibrary preview/apply/readback/replay, cross-provider mapping, pagination, malformed evidence and lost-response recovery. Live source mapping is still being reconciled. The existing paired API is reachable in read-only preflight; no actual source import or active configuration change has occurred. The adapter intentionally does not accept selected CSV previews as full source material; upstream materialization must preserve complete originals and exact query/selection provenance.
## Inference-only projection (FH-FIN-029)

`contribution-inference.ts` reads existing source snapshots without imports. Optional private `contributions/inference-policy.json` contains schema 1 and bounded rules: planId, sourceAccountKey, canonicalAccountId, targetAccountId, reference, from, through, evidenceTransactionIds. Each rule is independently reviewed, scoped to an exact source account and exact destination token; at least two prior canonical IDs must remain explicitly verified in that plan and satisfy source/manual guards. Inferred rows cannot seed another rule. Receiving-bank confirmation always remains false.

The regular contribution config and its scheduled hash are untouched. API additions inferredCents (nullable), inferredPayments, inferenceStatus remain separate from identifiedCents and weeklyProjection. Missing policy/source means unknown, not zero. Replays collapse only identical stable source keys. Conflicting source facts are excluded. Any same-account/date/currency/amount canonical candidate conservatively suppresses a raw inference rather than guessing a cross-provider identity. Future canonicalization therefore cannot count both representations. Existing hash-verified immutable source-to-canonical bindings suppress already imported source keys directly; conflicting account bindings fail closed. The fallback overlap abstention may undercount ambiguous legitimate repeated payments and never creates a guessed binding.

Activation requires a reviewed private policy outside Git, scoped installed-baseline build/backup/diff, protected-state hashes, existing-supervisor restart and authenticated readback. No new endpoint, bank call, ledger mutation, scheduled pin or security setting is part of this feature. Public fixtures use fictional references only.

Activation blocker: the pinned scheduled readback currently compares the complete legacy progress response by exact JSON equality. With no inference policy, this feature preserves that response exactly. Activating a policy changes the response and must remain blocked until a separately reviewed verifier release independently validates the extension. Do not edit the pinned checkout, bypass its guard, rewrite old receipts or silently change scope pins. An alternative opt-in endpoint would require separate review of the security-pinned router. This candidate includes that separately reviewed verifier path and next-date migration tests; activation still requires exact-head CI and the coordinated new operational checkout/policy/runbook described in CONTRIBUTION-INFERENCE-ROLLOUT.md. The old operational checkout is never compatible with an active inference policy.

## Plaid transaction evidence

Open **Finances → Contributions** to see the recorded transfers. Each section shows the currency and the period covered by its details. An RRSP or RESP transfer whose product is known can appear above the personal goal ring even when its beneficiary or plan assignment is unknown. Select **View unassigned transfers** to review those dates and amounts. TFSA provides **View transfers sent** and an observed amount. No personal target has been configured for this product.

These mobile screenshots use fictional records. [RRSP](reviews/owner-classified-goals/rrsp-observed-390.png) · [RESP](reviews/owner-classified-goals/resp-observed-390.png) · [TFSA](reviews/owner-classified-goals/tfsa-observed-390.png)

For the owner-rules request, a register with active Plaid IDs uses a read-only operator attestation. The operator verifies the authenticated issuer, maps source accounts to canonical account identities and seals the exact posted rows against the original response pages. The service reads bounded `contributions/plaid-owner-proof.json` and its SHA-256 file in the same owner-controlled directory. The digest detects file drift. The local operator establishes provenance. No API creates these files or returns the account crosswalk, labels, or original pages.

The worker verifies account identity, currency, posted status, source locator, fingerprint, original label digest and signed cents against the active register. An incomplete or changed attestation yields unknown. A transfer can enter a personal goal only with verified ownership and applicable beneficiary evidence. The other verified transfers appear by registered product for the calendar year. The TFSA section tracks observed transfers without a target. These amounts describe outgoing transfers in the available history. A partial history never establishes zero or remaining room.

### Renewing evidence after a transaction import

The repository has no normal transaction producer that publishes authenticated Plaid receipt generations for this consumer. The two-file seal binds the operator-reviewed bytes. It cannot authenticate the issuer of a newly supplied capture. The older label-only account proof is scoped to its original capture and purpose.

A future producer must publish a completed private receipt with the authenticated Item and institution identity, the original ordered response bytes and hashes, verified canonical account identities and currency, the covered account selection and request window, and the committed ledger revision. The producer must resolve those facts from the trusted ingestion archive or an existing authenticated local operator attestation. Caller-supplied names, hashes or reconstructed ledger rows cannot establish those facts. An owner ID is optional and requires independent ownership evidence.

The renewal operation would read the committed register and that receipt, verify every active Plaid row for the selected accounts against its unique original ID and page/record, check dates, signed cents, original label and completeness of pages, then recheck the live revision before publishing the derived document. The old seal remains in place on failure. A partially published pair must remain unreadable. A successful receipt certifies the observed rows only. The operation must keep the register and user settings read-only.

The synthetic renewal regression exercises a committed new debit, rejection of the obsolete pair, acceptance of a separately attested fixture, repeated reads, rejection of the old pair after restoration, and byte-for-byte preservation of the register.

Version 1 binds positions within one set of original pages. A later import can start again at page 1. Combining independent captures requires identifying the archive as well as its original page and record. Preserve original coordinates and verify every archive before renewing that evidence.
