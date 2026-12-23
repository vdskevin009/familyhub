# FH-GROCERY-015: Purchase-only Courses and monthly PC Express history

Status: Testing. Source implementation and synthetic validation are separate from deployment and complete Gmail history acceptance. Tracks #155.

Draft follow-up, 2026-11-26: excluded-source cases are visible before the amounts, including when every usable amount is withheld. The disclosure qualifies its count as global across recorded years/currencies; it never presents the count as distinct orders or a monthly omission. Empty-source and unusable-source states differ. Existing archive/purchase/source review stays available; no calculations or collection behavior change. See [evidence and acceptance](../COMMITTEE-2026-11-26.md). No deployment in this committee cycle.

Courses now opens only Achats. Catalogue and Moins cher navigation are removed; old tab bookmarks converge on Achats. Existing shared planning data, source records, review controls, and per-purchase comparisons remain unchanged.

The monthly chart aggregates all available saved PC Express records, including archives. Reviewed final receipts contribute to verified paid amounts. Confirmation totals form a separate estimated series, never added to the paid series or called bank spending. Receipt/confirmation source date assigns the month, rather than ingestion or delivery date. Currency/year selectors never mix units; no-data months mean unknown, not zero spend.

Deduplicate an explicit PC Express order reference across accounts, preferring a reviewed final receipt over its confirmation. Contradictory same-kind amounts/dates/currencies are excluded visibly rather than selecting one. Unknown source type, unreviewed final receipt, missing amount/date/currency and marked duplicates cannot inflate totals. Equal prices/dates/names alone never establish identity.

Data coverage is explicit: earliest/latest usable source dates are not full-mailbox completeness. Current records cannot certify exhaustive history across both accounts, cancellations or refunds. Card authorizations, inferred charges and fabricated refunds are never summed. The view is read-only and preserves all source records.

Implementation: grocery-monthly-spending.ts, GroceryMonthlySpending.tsx, CoursesView.tsx. Validation: tests/grocery-monthly-spending.test.ts and apps/web/tests/grocery-monthly-spending-browser.mjs. Deployment, real imported-history completeness and phone acceptance remain separate gates.

The active grocery browser suite replaces retired Catalogue/Needs/Moins cher navigation journeys with the purchase-only monthly-history and legacy-bookmark checks. Older catalogue/planning browser files are historical scenarios, not active product acceptance; their pure model regression tests remain active. The purchase dialog still verifies Escape, source-review return, native Back focus recovery, cache preservation and cross-feature navigation. Theme acceptance now expects the standard Achats canvas/title rather than the retired catalogue workspace.
