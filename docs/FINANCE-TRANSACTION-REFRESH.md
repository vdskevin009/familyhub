# Native transaction refresh

FH-FIN-033 extends the ordinary paired `POST /finances/import` handled by the existing worker queue. Current feature tracking includes [#281](https://github.com/vdskevin009/familyhub/issues/281). Deployment, scheduling and source access are separate from this candidate.

## Single collector handoff

1. Check the installed worker advertises `finance-transaction-refresh-v1` at `GET /health`. The existing collector owns the cycle, its original linked-accounts response, and all its transaction calls. Keep these artifacts private. A refresh requests all linked accounts, a bounded inclusive transaction date range and transfers. The connector exposes pagination, filters and field selection. It has no verified input for choosing its response representation.
2. Save the linked response as `linked = {collectedAt, rawLinkedAccounts}` with its original receipt time. Compute `cycleId = transactionPageCycle(linked)` when opening the cycle. Add that digest to the linked wrapper and to each page wrapper when making its query. The digest binds the account snapshot to the cycle. It does not authenticate the provider independently of the collector.
3. Retain each exact native query, response result and receipt time. Follow the returned cursors. Keep inline `result.items` as received. For an export, bind its original bytes to its returned file ID and filename, compute a SHA-256, and send the base64 encoding of those bytes. A result count, summary, preview, grouped table or missing file is insufficient to supply transactions. Preserve it as a gap. Do not synthesize a terminal page, rows, timestamps or linkage.
4. Send one collection to the existing normal import endpoint with `apply:false`. The following lists the envelope fields. It contains no operational data.

   | Field | Source |
   |---|---|
   | `from`, `through`, `query` | Inclusive selection and original first transaction query |
   | `retrievedAt` | Original receipt time of the final observed page |
   | `cycleId`, `linked`, `linkedAccounts` | Cycle digest, original wrapper and all account keys from that response |
   | `pages[].query`, `requestCursor`, `collectedAt`, `cycleId` | Original request and original receipt metadata for that page |
   | `pages[].result` | Native transaction result with its coverage, pagination, count and delivered contents |
   | `pages[].csv` | Optional `{fileId,fileName,sha256,base64}` for the original export |

   Keep historical summaries and files in their archive. Admission requires the original native query, matching linked-account receipt and cycle, and dated responses tied to their actual requests. A missing request, receipt time or cycle binding breaks the chain. Only independently verified rows in the preceding bound pages remain eligible. A missing file body with an intact request/response cursor can still be followed to the next page. Leave unavailable fields absent.

5. The server resolves identities from verified register archives, validates each row and isolates conflicting, ambiguous, invalid and pending entries. Check `transactionRun.status`, counts, reasons, `sourceKey`, `revision`, and `possibleDuplicates`. Confirm `{collection,expectedRevision:preview.revision,apply:true}` once through the same paired route. A partial preview can contain valid additions. A run that changes only coverage can store a dated status without adding a transaction or advancing the last financial import date.
6. Read `GET /finances` and confirm the receipt, expected identities exactly once and protected financial facts. On conflict, get the current revision and preview again. If a response is lost, read back before any retry. A superseded capture leaves the current newer proof in effect. Report only dates, status, stage names and counts. Continue the next ordinary full-scope refresh when partial.

## Run the existing owner

The capture, retention and diagnostic stages incorporate the independent native capture/trace patch based on `25df13045985ac2fb470762cbc021030626564ae` (patch SHA-256 `7715291c554d83d639efa33a3c02190d61393b3ae78aab56f0cc0e690cf8dfbd`). Its per-page assertion remains on the legacy complete-only preparation path. Ordinary refreshes use the partial-capable normalizer. The only ledger writer is the paired worker's existing import queue.

The native owner opens a new private cycle directory with `openNativeTransactionStage(directory, linked, transports)` and supplies the resulting `capture` and `retainHandoff` to `runFinanceTransactionOwner({query, linked, capture, retainHandoff, options, transport})`. Call the official transactions query with the supplied `{queries:[query]}` and return the original MCP reply. The materializer returns the native file ID, name and original bytes from the approved transfer. Await every callback. The trace contains only stage, UTC, continuity, representation, counts and a bounded failure class. Its handoff event precedes preview. Worker readback establishes the outcome.

A file reference may carry a preview table. Only its verified file bytes supply ledger rows. A failed file transfer with a sound next cursor still permits the following page in that attempt. An optional smaller-page retry starts at the first cursor, after the previous call has settled, within the same owner and deadline. A smaller limit does not force inline representation. Only one attempt is selected, preferring complete coverage and otherwise verified rows. A failed durable archive stops the handoff. Source failure before any native evidence arrives does not create a zero-row run.

When capture and completion are on separate hosts, the designated owner transfers both original private files, `transaction-collection.json` and `selected-attempt.json`, together in one trusted cycle directory. Preserve their exact bytes. The CLI checks the selected attempt, page count and SHA-256 before pairing. Use it in place of the in-process completion. It never calls Finances. Check the singleton worker against its trusted runtime configuration before using its pairing. Keep this configuration outside the incoming cycle.

```text
node scripts/Complete-FinanceTransactionRefresh.mjs --cycle <absolute-private-cycle-directory> --runtime <absolute-trusted-runtime.json>
node scripts/Complete-FinanceTransactionRefresh.mjs --cycle <same-directory> --runtime <same-runtime.json> --expected-revision <reviewed-preview-revision> --review <preview-token>
```

The first command previews only. The second revalidates the reviewed revision and makes at most one apply request. A previously verified replay needs only preview and readback. After a lost response the owner rereads the ledger and receipts without resending. It verifies the expected native identities, amounts, dates, currency and description against the actual additions, checks preservation of existing ledger facts, and reports confirmed counts. A conflicting or unverifiable result needs a fresh review. The independently scheduled balances flow retains its own scope.

For an owner authorised to apply complete batches only, keep capture and admission separate. Use the staged capture and the first CLI command. A partial preview ends that cycle even when it proposes new rows. Keep the source evidence and wait for a new complete capture. The combined `runFinanceTransactionOwner` includes the apply step and is unsuitable for that policy. Apply a reviewed complete preview only under the owner's existing authorisation.

## Storage and interpretation

The worker writes the native collection to its private `finances/transaction-evidence/<sha256>.json` directory before the atomic ledger update. A receipt carries that hash, the stable digest of the collection, the account-scope hashes, and counts. New transactions also use the existing content-addressed finance preparation archive. Other registers, balance observations, decisions, investments, Contribution configuration and previous financial facts are outside this mutation.

An older partial status is resolved only by a later complete collection that covers its full date range and account universe. Unknown expected counts remain unknown. A source-declared and verified empty result can establish coverage without erasing historical entries. A newly received debit can appear in the register without establishing a credit to a registered plan.

## Native rollback after a recorded attempt

The original 2.30.4 worker predates transaction receipts. It can read their ledger schema but can display an outdated complete goal after an overlapping partial attempt. Preserve its original ZIP for verification. Once the new writer has recorded an attempt, use a compatibility rollback prepared and verified before activation. Keep the current ledger, decisions and source archives throughout the rollback.

Run `node scripts/prepare-finance-refresh-rollback.mjs <verified-2.30.4-dist> <2.30.4-manifest> <verified-2.30.5-dist> <2.30.5-manifest> <new-offline-directory>` on isolated code copies. Compare both input manifests with the independently approved release digests first. The script validates every module and retains the older entry, capability set and writer. It carries forward just the receipt validator and the contribution projections. The new owner must stop before a POST when the capability is absent. Normal decisions on the previous revision remain revision-protected. Keep the receipt-aware web client available during a native rollback.

A contribution goal can be incomplete for the intersecting source account and period while a differently scoped goal stays complete. Missing account evidence keeps the affected assessment unknown. Before reopening the service, check the candidate, rollback and return path on fixtures with a partial write, a later decision made during rollback and a reread by the new worker. A stored backup supports investigation and disaster recovery. A routine code rollback preserves all subsequent legitimate writes.

## Plaid label and identity review

FH-FIN-038 uses the existing paired worker import queue. Its only ledger effects are the display label and an additional source identity on an existing transaction. The original internal ID, source record, transaction facts and classification decisions retain their prior meanings.

1. Start from the owner’s original Plaid Transactions response and the committed source evidence. Request the bank description on every page with `options.include_original_description: true`. Verify returned account scope, Item, dates, offsets, provider total and uniqueness. Use `original_description` for display and use `name` only when that field is unavailable.
2. Verify each account using independent bank evidence. Where a stable cross-provider ID is unavailable, check that a complete mask is unique in the source selection and the bank’s historical account list, and verify institution, type, subtype, currency and the already-committed canonical identity. Prepare a private account attestation for these exact mappings and this capture. The trusted local operator writes the digest-only attestation to `finances/plaid-label-account-proof.json` in the approved environment. Where a bank statement corroborates a row, supply the previously verified original CSV at `finances/plaid-label-statement-sources/<sha256>.csv`. The worker checks the pinned digest and original record. The HTTP caller cannot create or modify the attestation or choose a statement path.
3. Require the worker capability `finance-plaid-corroborated-labels-v1`. Preview using `plaidLabelCollection` and `apply: false`. A label review requires one posted row on each side on the same account, booked date, currency and signed amount. Require an independently corroborated bank reference or sufficiently specific equivalent original bank description. Omit pending rows, non-unique groups, conflicting aliases and weak descriptions. Keep financial amounts and raw identifiers in the private worker. Review the counts of changed labels, new aliases, already-known aliases and excluded rows.
4. On a separately authorised release, the writer rechecks the preview token and current revision, verifies an exact backup and commits its private review receipt with the label changes. Each accepted Plaid transaction ID is compared case-sensitively and remains attached to the same internal transaction. A repeated receipt produces no additional alias or label mutation. An uncertain response calls for readback before another request.

The source response and the bank evidence must remain private. A capture describes the transactions returned for its selected dates and accounts. Confirmed transactions missing from the register remain outside this label review.
