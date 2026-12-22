# FamilyHub

FamilyHub is a React and TypeScript progressive web app for organizing household tasks, grocery shopping, reimbursements and longer-term plans. An optional Node.js worker processes documents locally.

The home screen brings the next action to the surface. For example, when two receipts could match the same reimbursement, FamilyHub leaves the choice to the person reviewing it and keeps the supporting documents together.

[Web setup](#run-the-web-app) · [Architecture](docs/ARCHITECTURE.md) · [Local data and privacy](#local-storage-and-privacy) · [Build and test runs](https://github.com/vdskevin009/familyhub/actions)

Use fictional examples in public issues, screenshots and test fixtures. Keep household records, account identifiers and credentials out of the repository.

## Gmail plugin migration foundation

An opt-in local plugin runtime preserves full MIME and original attachments while reusing existing collectors, manual triggers and the daily lifecycle. Source-policy validation, account-bound retrieval and paired attachment/Drive paths are implemented locally; no production policy or schedule is activated. See [scope and remaining gates](docs/GMAIL-PLUGIN-MIGRATION.md).


## Proactive mobile home

Achats explains incomplete comparisons and opens each blocked line. Dated product/format candidates can be inspected, explicitly confirmed for that purchase and reversed without rewriting the receipt. Exact source references can reuse fresh confirmed formats through the existing scanner; unknown identity and stale prices remain unresolved. See [purchase resolution rules and acceptance](docs/requirements/FH-GROCERY-012.md).

Household event alerts reuse the existing notification scanner: official Bank of Canada changes, documented renewals/GIC maturities, conservatively evidenced grocery price drops and explicitly documented claim deadlines. Missing evidence stays visible. An explicit restore can surface one current Bank of Canada baseline in the action list without sending Push or replaying other history. See [rules, source provenance and activation gates](docs/HOUSEHOLD-EVENTS.md).

Today now uses authoritative paired domain snapshots and exact action links. Five primary destinations retain the existing tools under Plus. Missing/stale evidence stays explicit; potential savings, recoverable balances and confirmed outcomes are distinct. Private snooze/read/treated decisions do not alter any financial record or submit a claim. Existing scheduled research reuses current comparisons according to urgency, and notifications distinguish read from resolved with bounded automatic delivery. See [behavior and acceptance](docs/PROACTIVE-ASSISTANT.md). Public build identity is available at `release.json`.

FamilyHub is a mobile-first PWA that acts as a household assistant: it filters what deserves attention, helps plan meals and groceries, organizes life admin, surfaces money-saving opportunities, and can hand deeper analysis to an optional Codex worker running on your own computer.

[Open FamilyHub](https://vdskevin009.github.io/familyhub/)

## Product principles

Every feature should do at least one of three things:

1. save time,
2. prevent something important from being missed,
3. reduce avoidable spending.

The default experience is **Aujourd’hui**. Primary navigation: Aujourd’hui, Remboursements, Finances, Projets and Plus. Source libraries and household tools remain accessible. See [existing-screen visual readiness](docs/VISUAL-READINESS.md) for the current refinement and verification boundaries.

## Appearance

In **Settings & tools → Appearance**, use **System** to follow this device’s light/dark setting, or choose **Light** or **Dark**. The choice stays in the current browser profile and does not change settings for other devices or the paired PC.

## Current experience

- **Notifications** — a separate private history with source links and shared sending preferences. Opt-in PWA Web Push uses generic lock-screen content; details remain behind pairing. The PC must be running. Per-device permission, registration, revocation and an explicit receipt check are separate from service acceptance. See [setup, evidence rules and limitations](docs/NOTIFICATIONS.md).

- **Claims / Remboursements** — healthcare reconciliation with its existing alerts and actions.
- **Documents** — one navigation entry with separate Invoices, Desjardins and Blue Cross libraries. Existing source links, reconciliation and manual choices remain available.
- **Savings** — shared household contracts, missing-information checklists, documents and public market comparisons on the paired PC. An explicitly enabled daily agent schedule saves dated results for paired phones; previous review choices are retained. Reviewed estimates include promotions, fees and lost discounts; incompatible options do not inflate totals. See [scope and setup](docs/SAVINGS.md).
- **Today / Aujourd’hui** — prioritized household insights, quick actions, and an optional local AI assistant.
- **Important Mail** — review time-sensitive and administrative results prepared by the paired PC agent; promotions/newsletters are filtered and uncertain classifications remain reviewable.
- **Reimbursements** — a healthcare reconciliation screen with paid, primary-insurer, secondary-insurer and outstanding totals; match-specific confidence/evidence; persistent manual confirm/reject decisions; and a dedicated mobile-first **À réconcilier** queue that presents one genuinely unmatched insurer record at a time with ranked expense candidates, in-place search and nearby context.
- **Daily PC collection** — optional offline Gmail authorization, a Windows daily task, Codex classification, bounded PDF/text attachment reading, phone retrieval, attachment downloads and remembered corrections. Low-confidence items go to **À vérifier**. See [setup and limitations](docs/DAILY-INVOICES.md).
- **Reimbursement review** — matches health invoices to insurer statements using the coverage order configured for each member. Ambiguous matches stay open for review. Today shows the next action, and the decision history supports undo.
- **Local agent chain** — scheduled Invoice Collector → deterministic Reimbursement Reconciler → Codex Needs Attention Reviewer. The second review gives evidence-linked suggestions for uncertain cases in the Reimbursements screen; it does not submit claims or automatically link doubtful records. Role boundaries are in [`agents/`](agents/familyhub-supervisor.md).
- **Google Drive archive** — optionally file a selected Gmail attachment into a sensible FamilyHub administrative folder using the limited `drive.file` scope.
- **Plan** — dinner planning, recipe library, generated grocery list, and family tasks.
- **Money** — local CSV transaction import, category summaries, recurring-merchant detection, subscription review, and Canadian mortgage scenario comparison.
- **Opportunity radar** — saved research watches that the optional local worker can run or re-check while it is online.
- **Portable local state** — browser-local data plus a combined JSON backup/restore flow.

Nothing in the UI should pretend a purchase, claim, cancellation, unsubscribe, message, bank connection, or external action happened when it did not.

## Technology

FamilyHub is one repository and one product:

- `apps/web` — React 19 + TypeScript + Vite PWA deployed to GitHub Pages.
- `apps/worker` — optional Node/TypeScript local worker using `@openai/codex-sdk`.
- `src/Core`, `src/Web`, `tests/Core.Tests` — retained .NET/Blazor implementation and regression harness during the migration. They are no longer the GitHub Pages deploy target.
- `.github/workflows/ci.yml` — typechecks/builds the React PWA + worker, runs retained .NET regression tests, and deploys `apps/web/dist` from `main`.

No paid hosting, hosted database, or paid AI API is required by the current design.

## Run the web app

Prerequisites: Node.js 22+.

```sh
npm install
npm run dev:web
```

Production checks:

```sh
npm run typecheck
npm run build
dotnet run --project tests/Core.Tests -c Release
```

Vite is configured for the GitHub Pages base path `/familyhub/`.

## Run the optional local worker

For an owner-authorized recovery of an old uncertain insurer login, worker 2.23.2
adds the paired `POST /{desjardins|bluecross}/recover-login` operation. Supply
`requestId` (a fresh UUID), `expectedAttemptedAt` (the exact old attempt timestamp)
and `acknowledgeUncertainAttempt: true`. Poll the same endpoint with GET for the
collection result. Each request is single-use, retains private evidence and makes
at most one collection attempt; a portal challenge or refusal still stops it.
Ordinary Reconnect remains available for user-managed sign-in. Recovery keeps the
existing import policy and does not authorize a full financial apply. Synthetic
checks and deployment alone do not establish successful live collection.

The worker is deliberately separate from the static PWA process but lives in the same repository.

```sh
npm install
npm run dev:worker
```

On first launch it creates a random pairing key and prints:

- the local endpoint (default `http://127.0.0.1:4713`),
- the pairing key,
- the local path where the key is stored.

In FamilyHub open **Other → Settings & tools → Local AI**, enter the reachable worker endpoint and pairing key, then use **Test connection**.

The worker defaults to localhost only. Do not bind it directly to a public interface. To use it from a phone, expose it only through a private HTTPS route you control (for example an existing private VPN/remote-network setup) and keep the pairing key enabled. The worker never needs to be reachable by GitHub Pages itself outside the browser session.

**Without Tailscale:** [Optional stable ngrok Free HTTPS tunnel](docs/STABLE-TUNNEL-NGROK.md) is available as a separately consented operator setup. The free assigned hostname remains stable, but ngrok is *public internet ingress*, not a private VPN. It requires an existing running localhost worker, the original pairing key, an exact allowed origin and a user-configured ngrok account. No public tunnel is started, scheduled or deployed by the GitHub Pages build; keep sensitive data privacy and the free-tier quota in mind.

Environment overrides:

```text
FAMILYHUB_WORKER_HOST
FAMILYHUB_WORKER_PORT
FAMILYHUB_WORKER_DATA
FAMILYHUB_ALLOWED_ORIGINS
```

Saved research watches are persisted under `~/.familyhub-worker/`. Automatic watch checks only run while the worker process is running.

## Manual Pacific Blue Cross portal collection

For an open invoice-backed expense, choose **Prepare Blue Cross claim**. The updated worker prepares only known source or explicitly confirmed answers, reads them back, and can advance the observed Blue Cross category, confirmed cause, complete Claim Details and single-expense summary to the receipt uploader. Unknown fields, changed screens or mismatches stop preparation. The original PDF is attached once and a named success indicator is required; selecting a file alone is not upload success. An earlier upload attempt remains recorded. A separate explicitly reviewed recovery can attach the same original once to a source-matched empty new preparation, without removing the earlier reservation. Final consent and Submit remain yours in Blue Cross. Preparation never marks an expense claimed; import the actual insurer result separately after submission. Worker 2.26.6 is required for the extended observed flow and receipt recovery; 2.26.7 adds the observed icon-bearing home tile, editable summary and guarded expired-session continuation. Worker 2.26.8 additionally handles a prechecked receipt confirmation, the observed single-digit padded date, and resuming a verified expense summary after manual navigation. A second observed fully paid Visa receipt format is checked against the same source facts. An explicit invoice-only practitioner answer can resolve a missing source practitioner without changing the receipt or invoice records. Previously authorized session cookies are refreshed in existing encrypted storage only after a known server claim screen, without saving a new password or personal Chrome profile; release and real acceptance remain tracked in #110.

Issue #92 / FH-REIMB-032 adds a read-only collector to the local PC worker. It uses the existing Blue Cross import and reimbursement reconciliation. It has **no nightly schedule**. On the PC running the worker:

```sh
npm install
npm run collect:bluecross -- --dry-run --login
npm run collect:bluecross -- --dry-run
npm run collect:bluecross -- --apply
```

On Windows, the collector uses the PC's installed Google Chrome through Playwright; Chrome must be installed and launchable for this user. On other platforms, install Playwright Chromium first with `npx playwright install chromium`.

Set `FAMILYHUB_WORKER_DATA` to the **same** private data directory used by the installed worker before these commands. `--apply` requires that updated worker to be running on localhost; the CLI sends the explicit apply request to it so a separate process cannot overwrite its live in-memory invoice state.

The first command with `--login` opens a visible browser. Sign in yourself within ten minutes, then open **View more claims / Claims History** if needed. The collector waits for the claims table; it never enters credentials or submits a claim. It selects **All Covered Lives** and **24 Months** before reading the table and checks every page against the portal grand total. Subsequent runs reuse the private browser profile. An expired session returns `login-required`; repeat the visible `--login` flow on the PC. A phone can request a preview or apply from Claims through the paired worker, but the first login must be completed on the PC.

The profile is under `<FAMILYHUB_WORKER_DATA>/bluecross/browser-profile` (by default `~/.familyhub-worker/bluecross/browser-profile`). On Windows, Blue Cross session cookies and the portal session marker for repeat previews are also saved at `<FAMILYHUB_WORKER_DATA>/bluecross/auth-state.dpapi`, encrypted for the current Windows user and never returned by the API. Immutable, minimal-fact snapshots are under `<FAMILYHUB_WORKER_DATA>/bluecross/snapshots`. These paths are outside Git. A snapshot is written before every successful or partial portal collection is considered for apply. A partial, malformed or ambiguous collection cannot be applied. Preview writes only its private audit snapshot and sync status; it does not change `invoices.json`.

A portal row marked **Pended** remains a claim with an unknown payment. It is excluded from reimbursement matching. If it contradicts an already recorded payment for the same claim, apply stops for manual review and preserves the known record.

Before enabling any future scheduling, manually confirm an accurate first preview, an immediate repeat, explicit apply, and repeated apply against the real local worker. Check Claims and **À réconcilier**, and confirm previous manual decisions remain intact. Portal layout and authentication require live validation; tests use only fictitious records.

## Manual Desjardins portal collection

Issue #36 / FH-REIMB-033 adds a separate, read-only collector for **Historique → Réclamations traitées** in the Desjardins group-insurance portal. It has **no nightly schedule**. On the PC running the worker, set `FAMILYHUB_WORKER_DATA` to the installed worker's existing private data directory and run:

```sh
npm install
npm run collect:desjardins -- --dry-run --login --repeat
npm run collect:desjardins -- --apply
```

On Windows, the visible login uses installed Microsoft Edge because Chrome may fail to launch on this PC. Complete login, profile selection, MFA and dossier selection yourself; then open **Historique → Réclamations traitées**. The collector reads all-patient/all-category results, opens claim details and checks service-line reimbursements against each list payment. It cannot submit claims. `--repeat` performs two full passes in the same login and blocks apply if their facts differ. The worker saves only Desjardins-domain cookies and portal-origin session storage with user-scoped Windows DPAPI encryption for attempted later headless dry-runs. Session reuse depends on the portal and must be verified live; if it expires or is rejected, rerun `--dry-run --login` and complete MFA yourself.

The browser profile and immutable fact snapshots live under `<FAMILYHUB_WORKER_DATA>/desjardins/`, outside Git. A dry-run writes only its private snapshot and status, never `invoices.json`. The explicit `--apply` command asks the running localhost worker to use the latest complete, unambiguous preview (up to 24 hours old), makes a ledger backup and preserves existing sources and manual decisions. It does not launch another browser or MFA challenge. Existing Excel/report rows are counted as known on exact member, service date, service description, submitted amount and paid amount. A unique historical row with the same member/date/amounts and a long service label that is an exact prefix of the portal label can also be counted as known; this never changes the historical row or creates a global service alias. Other near matches block apply for review. The paired Claims view shows Desjardins status and manual preview/apply actions. Do not enable scheduling until repeated real previews, apply, second apply and phone checks pass.

If a portal beneficiary uses a different legal name, an operator-confirmed **exact-name** mapping can be held in `<FAMILYHUB_WORKER_DATA>/desjardins/member-aliases.dpapi`. The mapping is encrypted for the Windows user and keyed by a normalized name fingerprint; no raw name or family-specific alias is committed. An unconfirmed name, invalid mapping or conflict with the normal name recognizer blocks apply.

## Gmail and Google Drive

FamilyHub ships with its public Google OAuth web client ID. Keep the Gmail API enabled and the GitHub Pages origin allowed in the Google consent/client configuration.

Each household account is connected independently. Tokens are short-lived and remain in JavaScript memory. FamilyHub requests:

- `gmail.readonly` for inbox analysis,
- `drive.file` so it can create/manage only files and folders it creates through FamilyHub.

The scheduled PC scan is the authoritative mailbox-analysis path when a worker is paired. It starts with a bounded Gmail query, then applies a second deterministic filter. Marketing headers, Gmail promotion labels, bulk precedence and common newsletter/sales language lower confidence or remove the candidate. A generic mention of “benefits” or “insurance” is not enough on its own to classify an email as a claim. Browser scanning remains only as an unpaired fallback for older setups.

Detected amounts and document types are heuristics. Review them before filing a claim or treating them as financial records. Full message bodies remain transient. In the opt-in plugin source, original attachment bytes and minimal source identities are cached privately on the worker for reliable later download; this source is not activated by the code change.

## Money data

Plaid bank account import can be enabled on the paired PC. See [Plaid setup and acceptance](docs/FINANCE-PLAID.md). **Finances** has Dépenses, Investissements and Tendances tabs backed by the paired PC's private history store. Retrieved TD preparation files support preview/apply, source preservation and separate reviewed classifications; the history is not cached in browser local storage. Month/year navigation, monthly chart drill-down and save-and-next categorization keep transaction dates and partial coverage explicit. [Personal trends](docs/FINANCE-TRENDS.md) compare observed spending with sufficiently covered prior months, including matching elapsed days for partial months, and retain source editing. Public spending references remain separate and identify their year, population, geography and methodology. Savings groups actual all-in bank payments by the same periods, preserves original contract prices and links services to their contracts/documents. Included services do not add another package cost; unknown tax-inclusive prices and ambiguous charges remain visible for review. See [Finances and recurring services](docs/FINANCES.md).

The earlier browser CSV tool remains under Other and keeps its existing local-storage data; it is not silently migrated or treated as the current private history. Recurring merchant patterns remain candidates. Mortgage comparisons use entered values and are estimates, not lender quotes; spending history never invents principal/interest splits.

The explicit **Épargne / Investissements** category keeps reviewed outgoing and incoming flows separate from spending, with monthly and yearly views (paired worker 2.23.1+). Savings shows each package price on the principal service's first line, with included/shared services beneath it and direct access to the contract and sources. Dated references and out-of-period payments never inflate the selected period's paid total.

## Local storage and privacy

Current household state is browser-local and is not encrypted by FamilyHub. Do not use the app for sensitive production data on a shared browser profile. The optional daily invoice index, corrections and statuses sync through the paired PC while Inbox is open; there is no general household sync.

The combined backup intentionally excludes Gmail access tokens and the local-worker pairing key. The public repository must never contain real family records, account exports, credentials, or financial account identifiers.

## Deployment

Pull requests run typecheck/build/regression checks but do not deploy. A successful merge to `main` builds the React PWA and deploys it to GitHub Pages.

Pages source must be **GitHub Actions** in repository Settings → Pages.

## Near-term roadmap

- improve inbox classification using user corrections without sending full email bodies away,
- richer proactive Today insights and household routines,
- grocery price/opportunity inputs and eventually assisted shopping flows with explicit confirmation,
- better recurring-cost detection and financial anomaly review,
- private worker connectivity from mobile,
- authenticated household sync only if it can be added without weakening the local-first/privacy model.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for boundaries and data flows.

Optional automatic insurer sign-in is configured locally using [secure insurer login](docs/INSURER-LOGIN.md). It does not enable a schedule or automatically apply financial changes.

Daily insurer previews (FH-REIMB-041): on Windows, run `scripts/Install-InsurerPreviews.ps1 -DataDirectory <existing-private-directory> -NodePath <node.exe> -At 04:00`. This opt-in task runs Blue Cross then Desjardins through the existing worker with no financial apply. It leaves the Gmail schedule unchanged. Keep the worker running and this Windows user signed in (a locked session is sufficient); wake requires Windows wake timers, and missed runs start when available. Human verification must be completed manually in Sources & sync. Sanitized runner results are stored in `insurer-automation-status.json` in private storage; Task Scheduler reports failure for attention or an unavailable worker. The runner never retries an uncertain collection request.


Mortgage decision analysis reuses the existing daily source automation and the authoritative paired worker. It adds private source-dated reports, same-maturity net comparisons, explicit variable scenarios, material alerts and mobile charts while preserving the frozen baseline and all original evidence. See [Mortgage assistant](docs/MORTGAGE-ASSISTANT.md).

Purchase comparisons (FH-GROCERY-013/014) separate verified current-local prices from explicit estimated scenarios. Compact Achats cards show qualified equivalent cost and covered/estimated counts for Walmart, Costco, Fresh St. Market and Save-On-Foods. “Plus d’infos” opens the accessible detail modal with sources, assumptions and whole-package outlay; Back closes that modal without rebuilding the page. Unverified price leads stay outside calculated coverage. Missing independent prices remain unavailable. Estimates never authorize substitutions or feed certain-savings alerts.

The local Gmail plugin candidate includes bounded original-file preparation/polling for slow cold reads. Source retrieval checks passed for the reviewed frozen queries, but this is not a production cutover or classifier/parser parity claim; follow the remaining gates in docs/GMAIL-PLUGIN-MIGRATION.md.

Manual Blue Cross email import clients must use the advertised bluecross-import-jobs-v1 request-ID/status protocol; requests without an ID fail before any work. This local candidate has not been activated in production.

The local private-classifier candidate now validates inherited tool restrictions and narrow sandbox input access before analysis, with bounded child-process lifecycle and no unsandboxed fallback. Availability depends on the verified sandbox backend; production cutover remains a separate reviewed step.

Source-native expense snapshots keep their immutable private store. The local FH-FIN-031 candidate presents them in the expense register with archived identity proofs; unmatched records stay visibly outside its subtotal. See [source expense contract and limitations](docs/FINANCE-SOURCE-EXPENSES.md); deployment and private source activation are separate from synthetic tests.

Tendances uses the unified historical register for comparable monthly calculations. Uncorroborated source rows remain visible in Dépenses, outside calculated subtotals, with their scoped count in the coverage information. The approved monthly overview opens a reconciled category-difference panel; collection remains distinct from unknown bank freshness. See [Tendances implementation and release gates](docs/FINANCE-TRENDS-AB-WORK-IN-PROGRESS.md). No collection is triggered by this UI.

## Monthly account versions

The approved compact Accounts view uses month arrows, one selected capture and currency-qualified observed totals. New source accounts remain independent from hash-verified historical register versions, and unknown bank freshness stays explicit. Implementation and activation gates: [monthly account captures](docs/FINANCE-ACCOUNT-CAPTURES.md) and [UI acceptance](docs/FINANCE-MONTHLY-ACCOUNTS-UI.md). No scheduled collection or installed runtime is activated by the source change alone.


Scheduled Finances pre-operation cancellation is an isolated candidate under FH-FIN-027 (#281), not an installed recovery. Source-tool availability must be checked before admission. A new, still-unstarted live reservation may be abandoned without falsely claiming success; old pending cycles remain operator-review-only. See docs/FINANCE-DAILY-GATE.md.

Local Finances navigation/register integration and its release gates are described in [the implementation checkpoint](docs/FINANCE-UNIFIED-WORK-IN-PROGRESS.md). No production data migration or scheduled collection is implied.

## Vehicle shortlist foundation

FH-VEHICLE-001 adds separate private vehicle evidence and owner decisions through vehicle-project-v1, with a compact project view and guarded intake helper. No live collector or schedule is claimed until verified. See docs/VEHICLE-PROJECT.md.

The isolated started schema-2 recovery candidate and retained-forecast preparation correction are documented in [Finance started recovery](docs/FINANCE-STARTED-RECOVERY.md). No live recovery or activation is implied.
