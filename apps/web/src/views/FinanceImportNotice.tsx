import { useId, useState } from "react";
import type { FinanceImportGap } from "../../../worker/src/finance-model";

const reasonLabels: Record<FinanceImportGap["reasons"][number], string> = {
    "missing-rows": "Source transfer: some reported rows were not received.",
    pagination: "Pagination: the full sequence of source pages could not be verified.",
    coverage: "Source coverage: the source did not confirm the full requested period.",
    "invalid-rows": "Validation: some rows could not be verified.",
    "ambiguous-identity": "Matching: some account or transaction identities need review.",
};

export default function FinanceImportNotice({ gaps }: { gaps: FinanceImportGap[] }) {
    const [expanded, setExpanded] = useState(false);
    const detailsId = useId();
    if (!gaps.length) return null;
    return <section className="notice finance-import-notice" aria-label="Partial transaction import">
        <div className="compact-heading">
            <strong>Partial transaction import</strong>
            <button className="button secondary" type="button" aria-expanded={expanded}
                aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>Details</button>
        </div>
        <p>Totals use the transactions recorded so far.</p>
        <div id={detailsId} hidden={!expanded}>
            {gaps.map((gap, index) => <section key={index}>
                <h3><time dateTime={gap.from}>{gap.from}</time> to <time dateTime={gap.through}>{gap.through}</time></h3>
                <ul>{gap.reasons.map(reason => <li key={reason}>{reasonLabels[reason]}</li>)}</ul>
                <dl className="finance-import-counts">
                    <div><dt>Expected</dt><dd>{gap.expected ?? "Unknown"}</dd></div>
                    <div><dt>Received</dt><dd>{gap.received}</dd></div>
                    <div><dt>Newly recorded</dt><dd>{gap.added}</dd></div>
                    <div><dt>Already recorded</dt><dd>{gap.alreadyRecorded}</dd></div>
                    <div><dt>Pending</dt><dd>{gap.pending}</dd></div>
                    <div><dt>Excluded</dt><dd>{gap.excluded}</dd></div>
                </dl>
            </section>)}
        </div>
    </section>;
}
