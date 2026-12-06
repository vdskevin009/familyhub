# Plaid transaction recovery (#373)

The paired worker exposes `POST /finance/plaid/transactions` for one connection at a time. The existing account import continues to collect balances. The retired Finances transaction source has no role in recovery. This candidate includes no scheduler, connection setup or release action.

## Private preflight

Use the existing connection's selection. The worker verifies the Item, institution, pre-existing Transactions entitlement and complete current account set before accepting any transaction page. Keep authentication, account crosswalk, pages and captured request metadata in the owner's normal private storage. Never put those values in a URL, ticket, screen capture or console transcript.

The worker reads `finances/plaid-sync-scope.json` under its existing data root. A reviewed scope binds the Item and each selected provider account to its known register identity, type and currency, including accounts with zero rows. The label-proof mode rechecks the old reviewed crosswalk. The operator-reviewed mode requires independently verified source and mapping evidence. A balance record cannot establish this crosswalk. On first use, also supply the original dated Transactions GET request metadata and original page bytes matching the already sealed account and contribution evidence. The private history directory is `finances/plaid-sync-history/`. Confirm that the metadata came from the previous authenticated run. Avoid regenerating request records from an inferred date. If those originals or the complete baseline are unavailable, leave the checkpoint uninitialised.

## Review and apply

Use the existing pairing header and the configured private worker origin. A trusted caller sends the following JSON bodies to the same endpoint. Fields other than those listed are rejected.

1. `{"action":"status"}` returns the register revision and an opaque head digest, or `bootstrap-required`.
2. `{"action":"preview","id":"<existing connection handle>"}` returns aggregate counts, a short-lived review token and the exact base revision. Review does not write the register. Initial recovery covers the last proven complete day through the current UTC day, at most 31 dates inclusive. Two matching complete reads and an empty change feed across those reads are required. A missing previously observed posted row in this overlap requires review. History earlier than the overlap and the bank's update time are not re-attested.
3. Only an authorised owner or separately arranged single scheduled owner may send `{"action":"apply","review":"<review token>","expectedRevision":"<preview revision>"}`. Apply uses the staged provider result. A changed register or scope invalidates the preview. A five-minute expiry or worker restart requires a new preview. A later run uses the private opaque sync cursor.
4. Read status again and compare its head with the reviewed digest. If apply returned an uncertain result, read status before any retry. A matching head identifies the published batch. Replaying the same review cannot insert its rows again. Verify aggregate counts and the applicable period through Finances → Spending → Filters → Transaction register. Contribution attribution continues to use the existing private evidence and rules.

The pre-change register is retained under the finance data directory and verified byte for byte. The encrypted manifest and its DPAPI-protected key are required to read or restore a post-migration head. For an authorised rollback, coordinate the exclusive writer and restore the exact pre-change snapshot using the existing offline recovery procedure. A newer write requires reconciling its effects before restoring an older revision.

## Failure and activation

Missing evidence, pagination changes, conflicting account mappings, a removal with a household decision or a failed proof check leaves the previous register and cursor in place. Status reasons contain no provider response, account identifier, bank label, cursor or amount. An unchanged cursor with an empty verified batch reports `up-to-date`. A successful balances request does not establish transaction freshness. The Windows worker, reviewed crosswalk and bounded catch-up require separate production validation before assigning a recurring caller. Existing contribution coverage dates continue to describe their original verified interval.

Provider references: [Plaid sync migration](https://plaid.com/docs/transactions/sync-migration/) and [Transactions API](https://plaid.com/docs/api/products/transactions/#transactionssync).

### If original provider pages cannot be recovered

An operator may explicitly use `{"action":"preview-bounded","id":"<existing connection handle>"}`
for an Item without an installed checkpoint. This is not a fallback on ordinary preview.
It requires the verified existing complete contribution capture, no legacy alias decisions and no non-native rows in the selected accounts within the window.
The worker reads at most 31 calendar dates, including available overlap from the last 14 sealed
dates. Every selected account must independently match at least one exact Item-scoped sealed
posted transaction, and every sealed posted row in the overlap must match its date, currency
and signed cents. A dormant account may be proven with a single older known booking date
(within 90 days of the sealed end, up to four such accounts), used only for identity and
never imported. An idle account without an anchor, a conflicting binding, or missing evidence
stops before requesting a cursor. Fresh provider inventory separates investment balances
from bank/card transaction scope without changing selections. The Item-wide cursor is
retained; an unexpected out-of-scope transaction stops rather than being silently ignored. No account masks, display labels, balances or inferred dates
can establish coverage. The verified account map is committed in the protected sync manifest.

Once the first real GET supplies matching evidence, the usual pair of stable complete GET reads
and empty cursor fence must also succeed. Existing matching rows remain untouched. Only
authenticated new posted rows within the bounded dates can be added; pending items stay
separate. Nothing earlier than the window is re-attested or removed by absence. A successful
preview remains read-only until the existing revision-checked apply and readback sequence.
Later previews use the ordinary `preview` action and the established opaque cursor.
