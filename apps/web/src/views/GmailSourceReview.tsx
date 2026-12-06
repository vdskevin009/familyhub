import { useEffect, useRef, useState } from "react";
import type { HubState } from "../state";
import { collectInvoices, fetchInvoices, reviewHeldMessage, type HeldMessageReview, type InvoiceSnapshot } from "../worker";

export function gmailReviewCount(snapshot: InvoiceSnapshot) {
  const held = snapshot.coverage?.heldMessages;
  if (typeof held !== "number") return undefined;
  return Math.max(0, held - (snapshot.heldReview || []).filter(message => message.dismissed).length);
}

function requiresSignIn(snapshot: InvoiceSnapshot) {
  return Object.values(snapshot.progress || {}).some(p => /invalid_grant|authorization expired|reconnect this account/i.test(p.error || ""));
}
export function gmailSourceCaption(snapshot: InvoiceSnapshot) {
  const count = gmailReviewCount(snapshot), parts: string[] = [];
  if (count) parts.push(count + (count === 1 ? " message to review" : " messages to review"));
  if (snapshot.busy) parts.push("Sync in progress");
  else if (requiresSignIn(snapshot)) parts.push("Gmail sign-in required on the PC");
  else if (snapshot.failure?.code === "unsupported_attachment") parts.push("Sync interrupted · Unsupported attachment");
  else if (snapshot.failure || snapshot.error || Object.values(snapshot.progress).some(p => p.error)) parts.push("Sync interrupted");
  return parts.join(" · ") || "Source details";
}

export function gmailSyncStatus(snapshot: InvoiceSnapshot) {
  if (snapshot.busy) return "Gmail sync in progress.";
  if (requiresSignIn(snapshot))
    return "Reconnect Gmail on the PC, then retry sync.";
  if (snapshot.setupRequired) return "Check the Gmail source setup on the PC.";
  if (snapshot.failure?.code === "unsupported_attachment") return "Sync interrupted. The Gmail source could not read an attachment.";
  if (snapshot.failure?.code === "metadata_unavailable") return "Sync interrupted. Check the Gmail source connection on the PC, then retry.";
  if (snapshot.error || snapshot.failure || Object.values(snapshot.progress || {}).some(p => p.error)) return "Sync interrupted. Check the Gmail source on the PC.";
  if (snapshot.coverage?.complete === undefined) return "Collection coverage is unverified.";
  if (!snapshot.coverage.complete) return "Collection is partial. Saved claims remain available.";
  return snapshot.lastSuccess ? "Last complete sync: " + new Date(snapshot.lastSuccess).toLocaleString("en-CA") : "No completed sync verified.";
}

type Props = { worker: HubState["worker"]; snapshot: InvoiceSnapshot; selected: string; select: (key: string) => void;
  updated: (value: InvoiceSnapshot) => void; refreshClaims: () => Promise<void>; blocked: boolean };

export default function GmailSourceReview({ worker, snapshot, selected, select, updated, refreshClaims, blocked }: Props) {
  const [feedback, setFeedback] = useState("");
  const [working, setWorking] = useState(false);
  const locked = useRef(false), mounted = useRef(false);
  const summaryFocus = useRef<HTMLHeadingElement>(null);
  const previousSelection = useRef("");
  const group = useRef<HTMLElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (selected) summaryFocus.current?.focus();
    else if (previousSelection.current) group.current?.querySelector<HTMLButtonElement>('[data-review-key="' + previousSelection.current + '"]')?.focus();
    previousSelection.current = selected;
  }, [selected]);
  const current = snapshot.heldReview?.find(item => item.key === selected);
  async function decide(message: HeldMessageReview) {
    if (locked.current || snapshot.busy || blocked) return;
    locked.current = true; setWorking(true); setFeedback("");
    try {
      const result = await reviewHeldMessage(worker, message.key, !message.dismissed);
      if (!result.saved) throw new Error();
      const next = await fetchInvoices(worker);
      if (!mounted.current) return;
      updated(next);
      setFeedback(message.dismissed ? "Restored to review." : "Removed from the FamilyHub review queue.");
    } catch { if (mounted.current) setFeedback("Decision could not be verified. Refresh saved claims before trying again."); }
    finally { locked.current = false; if (mounted.current) setWorking(false); }
  }
  async function retry() {
    if (locked.current || snapshot.sourceMode !== "plugin" || snapshot.busy || blocked || snapshot.setupRequired) return;
    locked.current = true; setWorking(true); setFeedback("Requesting Gmail sync…");
    try {
      const before = await fetchInvoices(worker);
      if (!mounted.current) return;
      updated(before);
      if (before.sourceMode !== "plugin" || before.setupRequired) { setFeedback("Verify the configured Gmail source on the PC."); return; }
      if (before.busy) { setFeedback("A sync is already running."); return; }
      await collectInvoices(worker);
      if (!mounted.current) return;
      setFeedback("Sync requested. Waiting for the PC result…");
      for (let i = 0; i < 40; i++) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (!mounted.current) return;
        const next = await fetchInvoices(worker);
        if (!mounted.current) return;
        updated(next);
        if (next.busy) { setFeedback("Gmail sync in progress."); continue; }
        if (next.lastAttempt && next.lastAttempt !== before.lastAttempt) {
          const confirmed = next.coverage?.complete && !next.error && !next.failure && !Object.values(next.progress).some(p => p.error) && next.lastSuccess &&
            next.lastSuccess !== before.lastSuccess && Date.parse(next.lastSuccess) >= Date.parse(next.lastAttempt);
          setFeedback(confirmed ? "Gmail sync completed." : next.coverage?.complete && !next.failure && !next.error ? "Latest completion is unverified. Refresh saved claims." : gmailSyncStatus(next));
          await refreshClaims();
          return;
        }
      }
      setFeedback("The result is unverified. Refresh saved claims to check the PC.");
    } catch { if (mounted.current) setFeedback("Sync request or readback could not be verified. Refresh saved claims before retrying."); }
    finally { locked.current = false; if (mounted.current) setWorking(false); }
  }
  const count = gmailReviewCount(snapshot);
  const messageButton = (message: HeldMessageReview, index: number) => <button type="button" key={message.key} data-review-key={message.key}
    className="gmail-review-item" onClick={() => { setFeedback(""); select(message.key); }}>
    {message.preview?.subject || "Message " + (index + 1)} <small>{message.dismissed ? "Undo available" : "Message summary"}</small></button>;
  return <section className="gmail-source-review" ref={group} aria-label="Gmail source">
    {selected ? <>
      <button type="button" className="text-action" onClick={() => { select(""); setFeedback(""); }}>Back to Sources</button>
      <h3 ref={summaryFocus} tabIndex={-1}>{current?.preview?.subject || "Message details"}</h3>
      {current?.preview ? <dl><dt>From</dt><dd>{current.preview.sender}</dd><dt>Received</dt><dd>{new Date(current.preview.receivedAt).toLocaleString("en-CA")}</dd></dl> : null}
      {current?.preview?.excerpt?.length ? <blockquote className="gmail-excerpt" aria-label="Message excerpt">
        {current.preview.excerpt.slice(0, 2).map((line, index) => <span key={index}>{line}</span>)}
      </blockquote> : <p>Preview unavailable</p>}
      {current ? <>
        <p>{current.attachmentCount} unsupported {current.attachmentCount === 1 ? "attachment" : "attachments"} recorded by the source.</p>
        <p>{current.attachmentTypes.join(" · ")}</p>
        <p className="privacy-note">Add document unavailable. A verified original is required. Claims has no manual document upload.</p>
        <button type="button" className="button secondary" disabled={working || blocked || snapshot.busy} onClick={() => void decide(current)}>{current.dismissed ? "Undo" : "Not a claim"}</button>
      </> : <p>Refresh saved claims to check the current queue.</p>}
    </> : <>
      {snapshot.heldReview?.some(message => !message.dismissed) && <h3>Messages to review</h3>}
      {snapshot.heldReview?.filter(m => !m.dismissed).map(messageButton)}
      {snapshot.heldReview?.some(m => m.dismissed) && <details><summary>Excluded messages</summary>{snapshot.heldReview.filter(m => m.dismissed).map(messageButton)}</details>}
      {(!snapshot.heldReview || (count ?? 0) > snapshot.heldReview.filter(m => !m.dismissed).length) && count !== 0 && <p>Preview unavailable</p>}
      <h3>Gmail sync</h3><p>{gmailSyncStatus(snapshot)}</p>
      <button type="button" className="button secondary" disabled={working || blocked || snapshot.sourceMode !== "plugin" || snapshot.setupRequired || snapshot.busy} onClick={() => void retry()}>Retry Gmail sync</button>
    </>}
    <p role="status">{feedback}</p>
  </section>;
}
