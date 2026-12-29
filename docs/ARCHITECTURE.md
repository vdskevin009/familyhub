# FamilyHub architecture

## Gmail plugin batch foundation (FH-MAIL-008)

The pure, currently unconnected gmail-plugin-batch module converts the observed full plugin MIME format and preflights exact complete query chains, same-account identities and original attachment bytes before exposing an in-memory GmailCall. There is no credential loading, Google fallback, network, intake route or coverage write. Internal collectors now share exact immutable query builders and accept an explicit account-only source with stale-plan preflight; the default direct source and classifiers remain unchanged. Optional transport provenance prevents mixing legacy and plugin cursors. The opt-in MailCollectionRuntime connects separate plugin retrieval to the existing worker lifecycle and caches every validated original before apply; paired/manual attachment reads reuse exact immutable identities with no OAuth fallback in selected plugin mode. Durable source-selection and browser markers prevent accidental fallback. Production selection remains unchanged. Orchestration, attachment persistence and all-consumer cutover gates are documented in [GMAIL-PLUGIN-MIGRATION.md](GMAIL-PLUGIN-MIGRATION.md).


## Purchase comparison resolution (FH-GROCERY-012)

Authenticated `GET/POST /groceries/purchase-resolution` owns a separate atomic, revision-checked sidecar with immutable candidates and reversible confirmation decisions. React projects confirmed physical formats into comparison calculations while retaining original receipt data and existing price/quantity/locality guards. The existing scanner reconciles exact explicit source product references; it never guesses an identity from a name or price, refreshes old evidence dates or makes a retailer request. Source references are additive, and legacy line keys remain stable when absent. See `requirements/FH-GROCERY-012.md`.

Desjardins preparation uses the existing guarded session, a bounded original-PDF identity parser and explicit adapters for observed intermediate pages through final review. Confirmed beneficiary aliases retain all full-name tokens; paid patient-share amounts remain distinct from the imported primary adjudication's gross. French date masks, decimal-comma controls, source duration and explicit owner coordination defaults remain separate from inferred facts. Every continuation requires fresh read-back and a session reservation; extra controls, unknown pages and ambiguous tabs stop. This narrowly supersedes older blanket manual-Next descriptions below; no generic navigation, consent or submission endpoint exists. The final reader compares the actual beneficiary/provider and expanded expense, observes Confirmer without invoking it, and reports when that screen offers no receipt upload. Live pre-confirmation acceptance passed; release and phone gates are tracked separately in #258.

## PC Express purchase collection (local candidate)

`pc-express-mail.ts` parses bounded complete MIME evidence before generic invoice text truncation. `GroceryCollection` owns separate Gmail coverage, pending evidence and sanitized status in `groceries/collection-status.json`. Complete same-account confirmation/delivery pairs append through the existing `GroceryStore` serialization queue; existing records are never overwritten. Automatic confirmations remain estimated and have explicit automatic provenance rather than a human review timestamp. Paired GET `/groceries/collection-status` is read-only; paired POST `/groceries/collect` starts one bounded phase. The existing daily runner executes invoice and grocery phases with independent outcomes and no uncertain-POST replay. See FH-GROCERY-011 for validation and coordinated-release/rollback gates; this source change does not activate the installed worker.

## Authoritative opportunities and mobile entry (#256)

`opportunities.ts` is a deterministic projection over existing domain APIs; `useOpportunities` loads sources independently with stale-result guards. A current matching contract fingerprint and locally reviewed unchanged offer are required before a sourced first-year net estimate can be shown. Overlapping alternatives cannot be added. Retrieval timestamps never become source dates. Shared lifecycle is a separate atomic revision-protected `opportunities/actions.json` via authenticated `GET/POST /opportunity-actions`; no source record is rewritten. Notification decisions remain separate in existing history and do not equate read, resolved or recovered money.

Today is the default route. The five primary destinations preserve explicit legacy routes in Plus; precise record/tab/job/offer links are cleared when leaving their context. Other domain views are loaded on demand to reduce the initial mobile bundle. No browser storage migration or pairing change is needed. The new entry supersedes the historical Claims-default navigation described below; historical decisions remain documented.

The existing Savings scheduler calls the same daily endpoint. `savings-cadence.ts` permits reuse only for a complete current-fingerprint result within its deadline-dependent freshness window, never a failed/future/expired result. The daily client can recover a uniquely saved attempt by GET after response loss, without replaying POST. See [workflow and remaining acceptance gates](PROACTIVE-ASSISTANT.md).

Claim gross reconstruction normalizes the labelled patient share before capturing
its arithmetic operand; an outstanding balance of zero after payment is not that
share. The bounded old-conflict repair requires a fresh attachment's unique matching
invoice row, subtotal plus tax equalling total, and independently labelled insurer
payments plus patient share equalling that same total. It clears only the exact
prior defective reconstruction and appends private `EvidenceRepairs` provenance.
Other conflicts and manual-authority guards remain active. UI blocking explanations
derive from the existing insurer-specific duplicate status and non-reviewable
conflicts; a source conflict is never rendered as a successful validation.

Purchase comparison-only equivalence is additive plan evidence, validated against exact source-line/public-price snapshots and separate from receipts, cart selections, general price approvals and substitution permissions. The existing authenticated revision-checked planning route admits new proofs only with explicit confirmation and actual-source validation; old-client omission preserves them. Renderers fail closed after source/reference changes and show current partial product subtotals against separately labeled source estimates. See `grocery-purchase-evidence.ts` and FH-GROCERY-010. No private example belongs in source fixtures or release notes.

Achats (FH-GROCERY-010 / #155) is a read-only purchase-first projection inside Courses over the existing receipt library and reviewed planning prices. Optional receipt source classification is retained by worker source 2.26.9 and capability-gated web writes (`grocery-source-type-v1`); legacy records require payment verification. Whole-pack outlay and normalized product-only comparisons stay distinct and never imply a completed checkout or final all-in order total. See `docs/requirements/FH-GROCERY-010.md`.

The second observed receipt layout has a suite address, one exact invoice and one Visa payment equal to the payer total/source gross, with patient identity and the matching printed timestamp. This branch does not require a guessed practitioner: explicit missing-practitioner answers live separately in claim-practitioner-answers.json, keyed to a hash of invoice, insurer and all source fields with revision checks. Only a unique exact current provider-option name can be reused, never a source-known practitioner override. Summary comparison can use that session's freshly verified owner-selected option. No invoice/source/ledger update is performed.

Verified-step continuation retains a session marker only after all ten source/owner values and receipt confirmation have matched, with no mandatory pending field. That marker allows the same guarded summary adapter after an operator advances details manually; it does not authorize a repeated summary dispatch. An already checked exact receipt confirmation can become verified evidence after the unchanged PDF and signature/current-state checks without a click. Summary UI suppresses only obsolete unreadable form controls and keeps actual mismatch/stop messages. Consent and submission remain manual.

The live Blue Cross preparation follow-up recognizes the known claim-entry tile with a decorative private-use icon, rejecting any additional independent exact caption. The pre-review summary may expose an eighth Edit | Copy | Delete cell; only that exact known action column is stripped for source comparison, with seven-column receipt review kept separate. Before any prepared claim fields, one stale restored-home-to-login transition may re-enter the shared durable credential guard. A verified new authenticated home allows one fresh entry navigation, while failed/uncertain credential attempts and cooldowns stay blocked. Known server claim controls with no password/challenge can refresh the already-authorized filtered cookies and member marker in the existing encrypted auth-state; no credential or personal Chrome profile is saved. Synthetic dependency injection is internal to the browser launcher and unavailable through the API. Consent is not a standing default, and no final claim submission operation exists.

Explicit receipt recovery is separate from automatic preparation. The paired retry-receipt action requires the current approved revision/name, an explicitly reviewed owner request, a prior pre-selection guard refusal, and a source-matched empty known uploader with unchecked consent. It consumes a session latch and a hash-bound authorization, records an exclusive child reservation before transmission, retains the original reservation and permits no second recovery in that preparation. Error paths consume the authorization too. Normal Prepare never grants recovery.

The end-to-end Blue Cross continuation is limited to the observed Claim Details and Your Expenses screens. It requires a fresh successful read-back of all ten known source/owner answers and no pending mandatory field, then validates the single visible summary against source patient/date/amount and supported benefit/treatment/provider plus the prepared illness before opening review. Each stage reserves a session latch before Next. Unknown or uncertain navigation stops; consent and final submission are never invoked. Durable receipt-guard refusal returns selected:false and blocked:true with accurate not-attached guidance and preserves the original guard.

The observed initial Blue Cross claim-cause adapter reads a separately revisioned private all-invoice owner default; no default is inferred or bundled. It validates all five accessible radio names and IDs on the exact claim path, preserves an existing conflicting selection, checks only the confirmed unrelated option, waits for its postback to expose the initial Next, and reserves both actions before dispatch. Its paired/origin-protected cause-answer read/save action supports explicit revocation with null. Missing/corrupt answers abstain. The claim-kind adapter accepts Healthcare and Health Care through full accessible names, including image labels, and waits for the next known cause/detail screen. Neither adapter touches claim-detail Next, consent or final submission.

The observed Blue Cross review uploader has a separate narrow adapter. It opens only the unique exact Upload my documents control, once per session, after matching the single visible expense's patient/date/amount to the source. The unique Telerik receipt file control is recognized by its observed container and headings, even without a label. Autonomous review preparation is attachment-only; all claim answers, consent and submission remain untouched. Existing named rows and durable upload reservations prevent replay. A read-only verification flag lets the mounted PWA watch for the observed uploader after manual claim-detail navigation and resume preparation once; it does not call inspection repeatedly, replace field revisions, or erase in-progress answers. A unique named visible ruUploadSuccess span verifies upload, while ruUploadFailure takes precedence; missing/ambiguous evidence remains unverified. These are documented [Telerik upload markers](https://www.telerik.com/teststudio/documentation/api/telerik.webaii.controls.html.asyncuploadconstants). The observed optional public/provincial-plan field is explicitly optional unless marked required, never auto-filled with zero. The worker and UI share that pending-field rule; final review directs approval to the insurer window rather than displaying a disabled FamilyHub validation button.

The initial Blue Cross claim-type adapter recognizes the observed question and all five visible choices on the exact insurer origin. Only receipt services already covered by the explicit chiropractic/physiotherapy service mapping can check Healthcare. The operator confirmed checkboxes followed by Next. The adapter requires uniquely labelled controls, preserves other selected categories as a handoff, checks Healthcare without toggling an existing selection, reads it back, and clicks the unique enabled Next only while the initial chooser remains present without claim-detail fields or review text. A separate session latch is reserved before either action; an uncertain result cannot replay. Inspection resumes when Claim Details appears, the question disappears or a trusted tab opens. Unknown/changed/ambiguous choices abstain. Next after prepared claim fields, final consent and submission remain manual.

Blue Cross claim entry is limited to the trusted `/member` subtree and a unique exact visible "Submit Claims & Forms" target. Hidden responsive copies are ignored; the known tile is preferred and an exact text match supports alternate wrappers. Password-visible pages remain login handoffs. The same member-route predicate suppresses unrelated home inputs during inspection, and navigation re-enters authentication inspection when the page changes. Each session reserves at most one entry click before dispatch, including uncertain outcomes.

Explicit illness/injury answers use a separate private `claim-invoice-answers.json` store. Invoice entries contain a SHA-256 scope digest of invoice identity, insurer and source fields, the operator's answer, a revision and confirmation time. An optional independently revisioned `defaultAnswer` applies across invoices/insurers only when explicitly saved with `allInvoices: true`. Existing version-1 entries retain their narrow scope; invoice overrides and null tombstones take priority over the default. The paired/origin-protected `claim-preparation/invoice-answer` action supports read/save/remove without opening a portal or changing source invoices. Only explicit confirmation with the current scope/revision can save or clear an answer. Existing portal values are preserved, corrupt stores abstain, and unknown diagnoses are never inferred.

The Blue Cross receipt checklist adapter recognizes the exact observed text and a unique visible checkbox on the trusted claim form. Before checking, it reads the unique original PDF and validates the observed single-item receipt format against source invoice fields, provider address, full patient name and successful full card payment. The explicit fill API uses the same checks. Changed/extra requirements and unsupported PDFs abstain, and read-back tracks the checkbox. The UI polls inspection while login/challenge is pending, resumes once a form is observed, and stops on errors. The existing browser lock and one-attempt entry latch remain authoritative.

Claim preparation (#110 / FH-CLAIM-007) serializes paired preparation requests and holds the existing insurer profile lock for the bounded browser lifetime. The preparation window may use the existing guarded DPAPI login; no credential endpoint is added. The `prepare`/`resume` operations fill uniquely supported observed fields, stopping and re-reading after choices, while `correct` accepts an operator's missing answers. `validate` rechecks the source, revision, remaining controls and actual values after preparation; it only returns manual Next guidance. There is no general Next, consent or submission operation; only the observed initial Blue Cross category chooser has a guarded navigation Next. A private `claim-upload-attempts` reservation records a hash of insurer, invoice identity and PDF bytes before upload; uncertain attempts cannot be replayed across restarts. Only explicit service-choice corrections may update scoped preferences. Invoice, reconciliation and financial stores remain unchanged by preparation.

Courses (#155 / FH-GROCERY-001/002) has independent PC stores `groceries/purchases.json` and `groceries/planning.json`, guarded by existing origin/pairing checks and atomic revision-protected writes. Device IndexedDB holds endpoint-scoped caches and unfinished work. Sources go only through the existing ephemeral private Codex extraction; optional public research receives a separately reviewed generic product and coarse confirmed home area. No household history, credentials, shell, apps or MCP is available to public research. Whole/split basket comparison uses cents, compatible units, pack rounding and per-order fees/tips; unknown costs, validity and availability block recommendations, and truncated search never claims a global optimum. Purchases and bank movements remain separate observations without consumption inference. See `docs/GROCERIES.md`.

## Product decision

FamilyHub is a **mobile-first, local-first life assistant** rather than a dashboard. The deployed product is a React/TypeScript/Vite PWA. An optional Node worker can run on a household computer and use the Codex SDK for deeper reasoning/research. Both live in this repository so the product remains coherent and manageable.

The architecture optimizes for:

- no mandatory new paid subscription,
- static hosting on GitHub Pages,
- explicit user control over external actions,
- minimal persistence of sensitive Google data,
- a private local execution path for AI-assisted work,
- graceful usefulness when the local worker is offline.

## Components

Notifications use a separate serialized private library under `notifications/history.json`, accessed through the existing key/origin-protected `GET/POST /notifications`. A 15-minute worker scan reads the current invoice, collection, finance and contract snapshots without invoking collectors or modifying their records. Source-derived opaque identities persist before delivery; each newly available source establishes a silent baseline. The 500 most recent events retain authenticated detail and source links; deduplication identities remain stored separately. Concurrent updates require the current revision. Unavailable sources do not resolve prior alerts, and invalid history fails closed without replacement.

The service worker receives only an encrypted opaque event ID and always shows fixed generic text. Clicking opens the same app scope; private details require pairing. Explicit browser permission and registration are per device; sending preferences are shared. Web Push requests use an allowlist of browser push-service hosts, no redirects and an eight-second timeout. A response lost after submission remains unconfirmed and is never automatically replayed. Acceptance by the push service and operator-confirmed receipt are separate states. The worker keeps its existing private network boundary; there is no incoming public push server. See [Notifications](NOTIFICATIONS.md) for optional VAPID setup and acceptance gates.

Invoice ingestion and reconciliation share explicit manual-authority protection across startup, Gmail repairs and insurer imports. Stable source identity and additive JSON enrichment preserve original references and historical decisions; precise uncertainty is persisted separately. See [FH-REIMB-042 architecture and migration](INGESTION-AUTHORITY.md).

### 1. React PWA — `apps/web`

The PWA is the user-facing product. It owns navigation, local persistence, deterministic calculations, Google browser integrations, and the HTTP client for the optional local worker.

Primary areas:

- **Claims** — default healthcare expense-to-insurer reconciliation, with a dedicated mobile-first **À réconcilier** triage view for genuinely unmatched insurer records.
- **Invoices** — indexed expense document sources, without depending on reimbursement status.
- **DJ / BC** — separate Desjardins and Blue Cross insurer source-record libraries.
- **Other** — Today/Assistant, Important Mail, Plan, Money and settings/tools remain available.

The app is deployable under `/familyhub/` and must remain installable as a PWA.

### 2. Google browser bridge — `apps/web/src/google.ts`

Google Identity Services obtains short-lived browser access tokens. Tokens live only in memory.

Scopes:

- `gmail.readonly` — read candidate messages.
- `drive.file` — create/manage only Drive files FamilyHub creates.

When a PC worker is paired, the scheduled worker index is the authoritative Inbox source. The browser bridge's scan is retained only as an unpaired compatibility fallback. Worker processing is two-stage:

1. a bounded Gmail query reduces the candidate set while including explicit security/action signals;
2. deterministic local scoring and Codex classification reject promotion/newsletter/bulk mail, separate important mail from reimbursements, and require stronger evidence for receipts, bills, claims and administrative documents.

Supported PDF and text attachment contents are fetched and read transiently on the PC before classification. The index stores extraction status and character counts, not extracted body text. Images and scanned/image-only PDFs are not OCRed.

Only the normalized local index/status is persisted. Full Gmail message bodies and attachment bytes are transient.

Drive filing is user initiated. FamilyHub proposes a deterministic path such as:

```text
FamilyHub/Administrative/Health/Claims/<year>
FamilyHub/Administrative/Travel/<year>
FamilyHub/Administrative/Finance/Bills/<year>
FamilyHub/Administrative/Purchases/<year>
```

The source Gmail message remains traceable from the Inbox UI.

### 3. Local Codex worker — `apps/worker`

The worker is optional. It runs on the household computer and exposes a small authenticated HTTP API to the PWA:

```text
GET  /health
POST /tasks
GET  /tasks/:id
POST /watches
GET  /watches/:id
POST /watches/:id/run
GET  /invoices
POST /invoices/collect
POST /invoices/:id/correction
POST /invoices/:id/status
GET  /invoices/:id/attachments/:attachmentId
```

The invoice snapshot includes reconciliation cases, match-specific confidence/evidence, persisted manual match decisions, and genuinely unmatched insurer records. A singular evidence-supported association stays matched even when it needs user verification; lower-confidence matches can be confirmed or rejected explicitly. Manual confirmations remain authoritative across recomputation, rejected pairs are not immediately recreated, and unresolved ties/conflicts remain unmatched rather than guessed.

Default network binding is `127.0.0.1:4713`. A random pairing key is generated locally and required on every API request. CORS is restricted to configured FamilyHub origins.

The worker uses the locally configured Codex SDK environment. Tasks are intentionally narrow:

- general household analysis,
- meal-plan suggestions,
- financial review of supplied summaries,
- document classification assistance,
- opportunity research.

The worker prompt explicitly forbids pretending that purchases, messages, seller contact, sign-ins or other external actions occurred. Research watches may re-run automatically only while the worker is running.

For phone access, the worker needs a **private HTTPS route** from the phone to the computer. Do not expose the localhost service directly to the public internet. The pairing key is defense in depth, not a complete network perimeter.

### Manual Blue Cross collector

The local worker's Playwright collector uses a private persistent Chromium profile for user-managed Pacific Blue Cross login. It reads Claims History pages, validates each page through the existing `bluecross.ts` parser, writes an immutable minimal-fact snapshot, then previews or explicitly upserts into the existing `invoices.json` ledger. Existing reconciliation, unmatched projection and manual decisions remain authoritative. The authenticated worker exposes `POST /bluecross/sync` (`{ "apply": false | true }`) and `GET /bluecross/status`. Only summary counts and status reach the PWA; browser storage, credentials and private paths do not. No automatic collection task is registered.

Blue Cross history-access failures after a reserved click are collection errors
when the known member/history page has no visible login/challenge and the only
authentication result was an unrecognized layout. They do not establish an expired
session or allow retries. Existing stored layout failures use neutral insurer-page
copy. See [classification and acceptance](BLUECROSS-HISTORY-CLASSIFICATION.md).

### Manual Desjardins collector

The Desjardins Playwright collector uses a separate private Edge profile on Windows. The user completes login, MFA and dossier selection. Only Desjardins-domain cookies and portal-origin session storage are saved under user-scoped Windows DPAPI for attempted later headless previews; session reuse is subject to live validation and an expired session still needs manual login. It reads processed-claim list pages and each claim's service detail, verifies line payments against list totals, and saves an immutable minimal-fact snapshot in the worker DataDirectory. The optional repeat mode compares two full passes in the same browser session and blocks apply if they differ. The preview planner compares claim lines with existing Desjardins portal and historical Excel/report source records conservatively. A partial or ambiguous preview cannot be applied. Explicit apply runs only in the authenticated localhost worker against a complete private preview less than 24 hours old, backs up the ledger and preserves existing evidence and manual decisions. `GET /desjardins/status` and `POST /desjardins/sync` expose only counts and status to the paired PWA; snapshot paths and browser data stay private. No automatic collection task is registered.

Confirmed beneficiary aliases are stored separately in a DPAPI-protected private mapping keyed by the normalized full-name fingerprint. The parser consults that mapping only for the exact heading. A missing, invalid or conflicting mapping keeps the claim incomplete; it never guesses identity from a partial name. The mapping is loaded for each portal collection and is not exposed by the worker API.

### 4. Browser-local state

Worker 2.22.2 adds paired `POST /desjardins/backfill` with `{ evidence, apply }` for explicitly reviewed original portal payment tables. Evidence includes the exact Desjardins detail-page URL, a capture timestamp less than 24 hours old, and `payments: [{ history, detail }]` in the collector's existing table schema. Preview returns counts and total cents; explicit apply retains a private content-addressed source snapshot and ledger backup, then uses the normal identity planner and serialized reconciliation. It never advances full-history collection coverage or clears authentication errors. Unknown beneficiaries, partial tables, total mismatches and manual conflicts block the whole recovery. Ordinary collection rereads overlapping history and deduplicates those identities after reconnection. Collection retries happen inside the worker, after the prior read releases its browser/lock, with at most three attempts and 2s/8s delays. Authentication and financial/structural warnings stop retries. The scheduled runner still sends only one request and never replays an uncertain POST.

Existing storage keys remain isolated by feature so earlier data can survive the migration:

```text
familyhub.v1
familyhub.savings.v1
familyhub.reimbursements.v1
familyhub.planner.v1
familyhub.spending.v1
familyhub.research.v1
familyhub.worker.v1
familyhub.admin.v1
```

The v2 combined backup exports the household data stores but deliberately excludes Google tokens and the worker pairing key.

Savings adds optional `Contracts` and `Reviews` arrays to `familyhub.savings.v1`, preserving existing subscriptions, grocery offers and mortgage settings. Contract document bytes are in IndexedDB `familyhub.contract-documents.v1`; complete v2 backups include an optional `savingsDocuments` field, while earlier backups remain readable. Explicit sharing copies only saved contracts and attached documents to the existing authenticated PC library at `<FAMILYHUB_WORKER_DATA>/savings/household-contracts.json`. Paired devices load and cache this library when Savings opens. Other household stores, raw spending and review decisions remain device-local. Imports add missing records without overwriting different versions; edits to an already shared record require its exact server revision. Storage is atomic and serialized, bounded to 100 contracts and 20 MB of documents, and damaged storage fails closed. GET `/savings/contracts`, POST `/savings/contracts/import`, POST `/savings/contracts/:id` and GET `/savings/documents/:id` all reuse pairing/origin checks and no-store responses. Private library details are never passed to public research or providers.

The paired worker 2.19.0 exposes authenticated `POST /savings/research` and `GET /savings/research/:id` using the existing origin and pairing checks. A public summary is whitelisted again on the server; only its comparison fingerprint, opaque contract ID and structured baseline are persisted under `<FAMILYHUB_WORKER_DATA>/savings/jobs`. Atomic job files survive disconnection. Interrupted jobs become failed after restart, never automatically replayed. Starts are serialized, duplicates coalesced and at most two jobs run concurrently.

Each requested or explicitly scheduled comparison starts a new Codex thread with live web search, read-only sandbox, ordinary network access disabled and an empty dedicated working directory. The prompt prohibits private-file/session/integration access and provider submissions; this is an agent instruction boundary, not an OS guarantee that no readable private file exists. The caller supplies no documents, ledger, names, credentials or other private context. Runtime validation admits sourced public estimates only. Coverage/benefits still need local review. No personalized quote, provider contact, purchase or switching endpoint exists. See [Savings calculations and acceptance](SAVINGS.md).

Worker 2.21.0 adds authenticated GET `/savings/research` (latest attempt plus last successful comparison per contract, schedule and daily status) and POST `/savings/research/daily` (contract ID only). The worker resolves the explicitly shared contract locally and applies the existing public whitelist and comparison hash. Serialized starts persist a Pacific calendar date before invoking the agent, deduplicating even failed/interrupted attempts across restarts. `Install-SavingsResearch.ps1` registers a separate 09:00 Pacific interactive-user Windows task, invoking `Run-SavingsResearch.ps1` and `savings-daily.mjs` against the existing worker. Named mutex and IgnoreNew prevent runner overlap; searches run sequentially and collection/reconnect overlap is refused. Uncertain POSTs are never replayed. The client records an atomic private daily status, with a two-hour batch bound. Existing invoice/insurer schedules are untouched. PC availability, Windows sign-in and worker/agent authentication remain prerequisites.

Savings loads the latest research on opening or refreshing shared contracts, accepting results only when the fingerprint matches the current local comparison requirements. It preserves all earlier review records and their decisions, and exposes result history. New automatic estimates start unreviewed; existing shortlists remain until a user changes them or their facts/expiry invalidate them. Daily status does not substitute for a completed sourced comparison or prove a natural scheduled run.

Local storage is convenient, not an encrypted security boundary. General household sync is not implemented. The optional daily invoice index and its corrections/statuses sync through the paired worker; see [Daily invoices](DAILY-INVOICES.md).

### 5. Retained .NET code

`src/Core`, `src/Web` and `tests/Core.Tests` remain temporarily while React replaces the original Blazor UI. The .NET executable test harness still runs in CI as a regression safety net for previously implemented domain behavior.

The GitHub Pages artifact is now **only** `apps/web/dist`.

## Data flows

### Gmail triage

```text
Google OAuth token (memory)
        ↓
Gmail candidate query
        ↓
transient message normalization
        ↓
local deterministic classifier
        ↓
browser-local review index
        ↓
user review / claim status / optional Drive archive
```

### Local AI task

```text
PWA creates minimal summarized context
        ↓
private HTTP request + pairing key
        ↓
local worker
        ↓
Codex SDK task
        ↓
result returned to PWA
```

Full Gmail bodies are not included in the assistant household summary.

### Opportunity watch

```text
PWA watch definition
        ↓
local worker persistence
        ↓
manual or due-time Codex research
        ↓
dated result returned/persisted
```

A result is a research lead, not proof of current stock/price until verified.

## Security boundaries

- Never commit secrets, Gmail tokens, pairing keys, personal records, bank exports or real financial account information.
- Worker defaults to localhost.
- Worker requests require an unguessable pairing key and allowed Origin.
- Browser Google tokens are memory-only. Opt-in Windows daily collection separately uses DPAPI-protected offline Gmail credentials. Its index is protected by a private folder ACL. Bounded email text is sent to Codex for classification and may remain in Codex session history.
- Drive uses `drive.file`, not unrestricted Drive access.
- Financial imports are retrieved local preparations in the private worker, with a separate legacy browser CSV tool; neither accepts live bank credentials. See [finance storage and source-preservation boundaries](FINANCES.md).
- Sensitive or irreversible external actions require explicit confirmation and a dedicated integration; the current worker is analysis/research only.
- Do not make a deterministic heuristic appear to be an AI decision, and do not make an AI suggestion appear to be a completed external action.

## CI and deployment

Pull requests:

1. install Node workspaces,
2. typecheck React + worker,
3. build React + worker,
4. run retained .NET domain regression harness.

CI also checks private finance import/decision authorization, idempotence, source preservation, amount normalization and synthetic responsive browser flows alongside the existing Savings, invoice and PWA checks. Finance endpoints reuse pairing/origin/no-store protection and never trigger collectors or research. The private finance ledger is independent from reimbursements and contract documents.

Main performs the same build, prepares `apps/web/dist`, and deploys it through GitHub Pages.

## Evolution

The preferred direction is to add capability behind stable interfaces rather than spin up separate applications. New modules should first ask whether they can fit into Today, Inbox, Plan, Money, More, or the local worker.

Potential future infrastructure (authenticated household sync, push scheduling, server-side integrations) should be introduced only when its benefit justifies the privacy/operations cost and should not make the local-first core dependent on a paid service.

### Optional insurer login (FH-REIMB-040)

The existing collectors first reuse their private browser sessions, then may make one credential login on an exact HTTPS origin using locally configured Windows CurrentUser DPAPI credentials. A shared filesystem profile lock serializes worker, CLI and configuration. Retry protection is persisted before submission; ambiguous outcomes and human challenges remain blocked until successful operator authentication or credential replacement. A 30-minute cooldown survives successful authentication. MFA/CAPTCHA are never automated. The paired API exposes only configuration presence and fixed recovery codes. Saved claims and lastSuccess survive failure; preview/apply and scheduling boundaries are unchanged. See [setup and acceptance](INSURER-LOGIN.md).

The PWA allows up to fifteen minutes for bounded portal preparation actions (prepare/resume/correct/open/fill/explicit receipt recovery), retaining shorter inspection/read deadlines. A transport failure is an uncertain response, not evidence that the worker stopped: no automatic POST retry is added, and the UI directs the operator to inspect the existing insurer window before another preparation or upload.

### Mortgage — FH-MORTGAGE-001

The dedicated Mortgage tab reads authenticated GET /mortgage from the paired local worker. POST /mortgage/snapshots and POST /mortgage/quotes admit bounded, validated, immutable evidence with ID/content deduplication. Separate append-only files under <FAMILYHUB_WORKER_DATA>/mortgage/evidence preserve every attempt and a frozen first complete October20,2026 Vancouver baseline. No existing Savings or household data is migrated. There is no browser-owned shadow ledger, public write endpoint, scraper or scheduler. A separately authorized collector must verify visible Ratehub controls and refreshed tables before ingesting actual observations; failures/partial reads contain four explicit product outcomes. Dated actual quotes, public market observations and optional baseline-spread scenarios are distinct. See MORTGAGE.md for the supported one-shot helper, durable-write contract, backup/lock recovery and production activation limits.


Claim-window recovery (#252 / FH-CLAIM-007) uses the existing paired/origin-protected
POST claim-preparation/window discovery and session-token-bound close action.
The browser remains owned until closure and its token-checked lock release succeed;
closed pages and expired form access do not disable cleanup. Active preparation
and opening remain serialized with Close. A failed close is discoverable for an
explicit retry, and automatic expiry defers while preparation is active. The PWA
recovers a lost UI session after an error, shows the insurer before closure, and
requires a separate restart click. No external collector termination, arbitrary
process API, lock-stealing endpoint or upload-reservation reset is added.

FH-REIMB-046 derives complementary dental insurer-only cases after the ordinary assignment graph. Their stable identity hashes both source row IDs, ExpenseDocumentIds is empty and InferredFromInsurer/OriginalInvoiceMissing remain true. InsurerEvidencePair distinguishes a worker-owned workflow from the browser-only single-row projection. Both statements disappear from unmatched only while reciprocal unique evidence remains valid; no financial row is synthesized or changed. Existing grouped workflow actions retain source provenance and manual choices, and new original expenses take precedence on the next reconciliation. Bilingual identity is deliberately limited to observed scaling/root-planing labels; units may be unknown on one side but cannot conflict. Tests cover the equal-amount distinct-procedure trap and ambiguity/manual boundaries.

Receipt copy resolution (#258 / FH-CLAIM-008) reads up to five original PDF candidates and collapses the session attachment choice only when every loaded PDF has exactly equal bytes and its expected name. Source preparation remains separate and unchanged for API freshness checks. Differing, missing, invalid and oversized candidates abstain. The existing byte-based upload reservation remains authoritative; no source invoice or reconciliation is edited and no portal operation is performed by resolution. The UI suppresses file-choice ambiguity only after the worker reports this actual byte-equivalence proof.

Mortgage decision analysis reuses the existing daily source automation and the authoritative paired worker. It adds private source-dated reports, same-maturity net comparisons, explicit variable scenarios, material alerts and mobile charts while preserving the frozen baseline and all original evidence. See [Mortgage assistant](MORTGAGE-ASSISTANT.md).

FH-GROCERY-013: `grocery-purchase-scenarios` projects bounded, dated estimates separately from the strict comparator. The existing purchase-resolution sidecar stores source-bound scenario hints and derived rows; the existing scanner reconciles historical records and future imports idempotently. Source-format hints and variable-weight pack hints retain provenance; price hints bind to the full price key. Receipt JSON, explicit decisions, cart permissions and savings-alert inputs are preserved. The Achats view displays separate verified/estimated coverage and groups identical references before whole-pack rounding.

FH-GROCERY-014 extends only the Achats projection to four canonical retailers. Source-bound `reference-format` hints preserve inferred reference-pack formats; `count-equivalent` hints keep one explicit common quantity basis across retailers. `referenceLeads` are dated, unverified leads stored separately from prices and never consumed by calculations. The existing scanner retains bounded derived evidence (1,000 rows within the existing 6 MB sidecar limit). Compact cards move evidence into the native dialog, whose owned same-URL history entry closes on Back without remounting the underlying route or discarding focus.

Paired original downloads advertise attachment-preparation-v1 for bounded, idempotent in-memory preparation and polling before ready-only byte serving. Jobs bind ledger source identity, coalesce reads, cancel per caller, and preserve cached local reads independently of live source setup. Network policy checks remain in the mail runtime. No medical or upload authorization is granted by preparing an original.

Blue Cross manual import now uses a request-ID-bound async protocol with durable receipt/status recovery and an explicit pre-apply cancellation boundary. Missing IDs fail before work; legacy synchronous callers must adopt the advertised capability. Preview stays read-only and unknown outcomes never auto-retry. See the migration document for protocol and remaining release gates.

Private classification is now guarded by effective-configuration discovery, explicit inherited-tool denial, narrow per-invocation input filesystem permissions, no sandbox fallback, validated event output and owned-child close semantics. Synthetic Windows MXC capability and fictitious classification proofs passed; production activation and real-mail replay remain separately gated.

## Reviewed finance evidence (FH-FIN-022)

The optional pure full-feed adapter and guarded paired API orchestration are documented in [Finances full feed](FINANCES-FULL-FEED.md). They preserve explicit account identity, pagination, unknown freshness and existing source/manual history. No collector or schedule is activated by importing this module. Presentation and validation gates are in [Finance review](FINANCE-REVIEW.md).

Source-native spending (FH-FIN-025) is a separate paired, no-store /finance/source-expenses API and append-only private finance/source-expenses.json store. Exact query-scoped captures use hashed source identities and conservative provider classification without canonical mappings. The FH-FIN-031 candidate removes the expense dataset switch. Its paired GET /finances/register-bindings reads bounded hash-verified import archives and returns hashed source-to-canonical identities, never raw provider identifiers. One canonical operation contributes once through existing classifiers; every source version remains traceable, while unmapped/conflicting/pending observations stay outside the subtotal. No private write occurs on read. See [Source expenses](FINANCE-SOURCE-EXPENSES.md).

## Source-native trend projection (FH-FIN-025 continuation)

The web-only finance-source-trends projection consumes one validated immutable SourceExpensesSnapshot via the existing read lifecycle. It reuses source classification and pending-identity exclusion; it does not adapt provider accounts into FinanceState or union historical/capture records. FinanceSourceTrends and the canonical FinanceTrends are mutually exclusive. Compatible comparisons require source-attested coverage and compatible elapsed-day periods. No route, worker store, runtime or persistence is added.

## Monthly account versions

The paired account-captures store preserves immutable received snapshots independently of the canonical ledger and legacy inventory. The read-only account-history projection verifies archived import hashes and preserves original source dates and recorded signs. The client selects exactly one version and currency: documented provider conventions support observed net totals, while older recorded sums are labelled separately. Neither source is merged through inferred account identity. See FINANCE-ACCOUNT-CAPTURES.md and FINANCE-MONTHLY-ACCOUNTS-UI.md for contracts, retention and activation gates.


The candidate preoperation-v1 scheduled bridge journals first operation authorization before returning its guard. A serialized live-owner cancellation can release only an unstarted reservation, recording incomplete state and preserving hourly throttling. It cannot recover old admissions or replace operator-established crash evidence. See FINANCE-DAILY-GATE.md; no production activation is implied.

## Vehicle shortlist foundation

FH-VEHICLE-001 adds separate private vehicle evidence and owner decisions through vehicle-project-v1, with a compact project view and guarded intake helper. No live collector or schedule is claimed until verified. See VEHICLE-PROJECT.md.

The FH-FIN-027/028 started recovery candidate keeps the legacy inventory unchanged and dates fresh account evidence through the separate capture store. Exceptional not-applied recovery is a local offline path: the Windows process that holds deny-write/delete handles also owns every gate mutation; a Node child only verifies and plans. Exact before/after bindings, owner stop/drain evidence, immutable partial output and no-write/uncertain-write rejection preserve fail-closed behavior. See [protocol and trust boundaries](FINANCE-STARTED-RECOVERY.md). It is not registered in the worker or scheduled runner.

## Proposed Azure foundation (FH-CLOUD-001)

The [architecture decision](adr/0001-azure-hosting-and-drive-evidence.md) and [Bicep entry point](../infra/azure/README.md) define the candidate cloud boundary, selectable metadata store and Drive document custody. The foundation is staged in source control only.
