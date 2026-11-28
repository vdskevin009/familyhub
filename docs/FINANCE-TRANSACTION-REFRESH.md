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

   The historical adapter also accepts the archived query receipt with `from`, `to`, `include_transfers`, and `limit`, plus individually identified original exports. Missing request/cursor or cycle evidence keeps this path partial. Leave unavailable fields absent.

5. The server resolves identities from verified register archives, validates each row and isolates conflicting, ambiguous, invalid and pending entries. Check `transactionRun.status`, counts, reasons, `sourceKey`, `revision`, and `possibleDuplicates`. Confirm `{collection,expectedRevision:preview.revision,apply:true}` once through the same paired route. A partial preview can contain valid additions. A run that changes only coverage can store a dated status without adding a transaction or advancing the last financial import date.
6. Read `GET /finances` and confirm the receipt, expected identities exactly once and protected financial facts. On conflict, get the current revision and preview again. If a response is lost, read back before any retry. A superseded capture leaves the current newer proof in effect. Report only dates, status, stage names and counts. Continue the next ordinary full-scope refresh when partial.

## Storage and interpretation

The worker writes the native collection to its private `finances/transaction-evidence/<sha256>.json` directory before the atomic ledger update. A receipt carries that hash, the stable digest of the collection, the account-scope hashes, and counts. New transactions also use the existing content-addressed finance preparation archive. Other registers, balance observations, decisions, investments, Contribution configuration and previous financial facts are outside this mutation.

An older partial status is resolved only by a later complete collection that covers its full date range and account universe. Unknown expected counts remain unknown. A source-declared and verified empty result can establish coverage without erasing historical entries. A newly received debit can appear in the register without establishing a credit to a registered plan.
