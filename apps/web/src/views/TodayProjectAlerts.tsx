import { useEffect, useRef, useState } from "react";
import type { NotificationSnapshot } from "../../../worker/src/notification-library";
import { notificationNeedsAttention } from "../../../worker/src/notification-model";
import type { WorkerConfig } from "../types";
import { fetchNotifications, updateNotifications } from "../worker";
import { notificationTargetHref } from "../notifications";
import { Sheet } from "../ui/primitives";

export function TodayProjectAlerts({worker, refresh, onMortgage, onOpen}: {
  worker: WorkerConfig; refresh: number; onMortgage: (active: boolean) => void; onOpen: (url: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<NotificationSnapshot | null>(null);
  const [selected, select] = useState("");
  const [undoId, setUndoId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const writing = useRef(false);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    let alive = true;
    async function read() {
      if (writing.current) return;
      const request = ++version.current;
      try {
        const data = await fetchNotifications(worker);
        if (alive && request === version.current) { setSnapshot(data); setError(""); setClock(Date.now()); }
      } catch { if (alive && request === version.current) { setSnapshot(null); setError("Project alerts could not be read."); } }
    }
    void read();
    const timer = window.setInterval(() => { setClock(Date.now()); if (!document.hidden) void read(); }, 60_000);
    window.addEventListener("focus", read);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("focus", read); };
  }, [worker.Endpoint, worker.ApiKey, refresh]);
  useEffect(() => () => { version.current++; }, []);
  const alerts = snapshot?.projectAlertReadSupported ? snapshot.events.filter(e => e.projectAlert &&
    (e.projectAlert === "mortgage" ? snapshot.preferences.mortgage : snapshot.projectPricePushEnabled) &&
    notificationNeedsAttention(e, clock) && !!e.expiresAt && Date.parse(e.expiresAt) > clock) : [];
  const mortgage = alerts.some(e => e.projectAlert === "mortgage");
  useEffect(() => { onMortgage(mortgage); return () => onMortgage(false); }, [mortgage, onMortgage]);
  const current = alerts.find(e => e.id === selected && !e.readAt);
  async function change(id: string, action: "read" | "undo-read") {
    if (!snapshot || writing.current) return;
    writing.current = true; setBusy(true); setError("");
    const request = ++version.current;
    try {
      const updated = await updateNotifications(worker, {id, action, expectedRevision:snapshot.revision});
      if (request !== version.current) return;
      setSnapshot(updated); setUndoId(action === "read" ? id : ""); select("");
    } catch { if (request === version.current) setError("The alert could not be updated. Refresh priorities and try again."); }
    finally { writing.current = false; if (request === version.current) setBusy(false); }
  }
  const unread = alerts.filter(e => !e.readAt).reverse();
  if (!unread.length && !undoId && !error) return null;
  return <section className="today-project-alerts" aria-label="Project alerts">
    <h2>Project alerts</h2>
    {unread.map(e => <button key={e.id} type="button" className="opportunity-card" aria-haspopup="dialog" onClick={() => select(e.id)}>
      <small>{e.projectAlert === "mortgage" ? "Mortgage" : "Property Search"}</small><strong>{e.title}</strong>
    </button>)}
    {error && <p role="status">{error}</p>}
    {undoId && <p role="status">Marked as read. <button type="button" disabled={busy} onClick={() => void change(undoId,"undo-read")}>Undo</button></p>}
    <Sheet open={!!current} title={current?.title ?? "Project alert"} onClose={() => select("")}>
      {current && <><p>{current.detail}</p>{current.sourceDate && <p>Source checked {new Date(current.sourceDate).toLocaleDateString("en-CA", {timeZone:"America/Vancouver"})}</p>}
        <button className="button" type="button" onClick={() => onOpen(notificationTargetHref(current.target))}>{current.projectAlert === "mortgage" ? "Open Mortgage Outlook" : "Open property"}</button>
        <button className="button secondary" type="button" disabled={busy} onClick={() => void change(current.id,"read")}>Mark as read</button>
      </>}
    </Sheet>
  </section>;
}
