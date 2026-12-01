import { useEffect, useRef, useState } from "react";
import "../finance-monthly-accounts.css";
import type { WorkerConfig } from "../types";
import { changePlaidConnection, fetchPlaidConnections, fetchPlaidCaptures, type PlaidConnectionStatus } from "../worker";

export default function FinancePlaidConnections({ config, onViewAccounts }: {
  config: WorkerConfig;
  onViewAccounts: () => void;
}) {
  const [requested, setRequested] = useState(false);
  const [status, setStatus] = useState<PlaidConnectionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [product, setProduct] = useState<"transactions" | "investments">("transactions");
  const generation = useRef(0);

  useEffect(() => {
    if (!requested) return;
    setStatus(null);
    setBusy(false);
    setMessage("");
    const request = ++generation.current;
    void fetchPlaidConnections(config).then(value => {
      if (generation.current === request) {
        setStatus(value);
        if (!value) setMessage("Plaid is unavailable on this FamilyHub worker.");
      }
    }, () => {
      if (generation.current === request) setMessage("Could not check Plaid connections.");
    });
    return () => { generation.current++; };
  }, [config.Endpoint, config.ApiKey, requested]);

  async function showCapture(id: string | null | undefined, request: number, openAccounts = false) {
    const capture = id ? (await fetchPlaidCaptures(config)).find(version => version.id === id) : undefined;
    if (generation.current !== request) return;
    if (!capture) throw new Error("The saved Plaid version could not be read back.");

    setMessage(`${capture.snapshot.accounts.length} account(s) available in the verified Plaid version.`);
    if (openAccounts) onViewAccounts();
  }

  async function run(action: "start" | "check" | "import", id?: string) {
    if (busy) return;
    const request = ++generation.current;
    setBusy(true);
    setMessage("");
    try {
      let result = await changePlaidConnection(config, action, action === "start" ? { product } : { id });
      if (generation.current !== request) return;
      setStatus(result);
      if (action === "start") return;
      if (action === "check" && !result.connections.some(connection => connection.id === id)) {
        setMessage(result.pending ? "Finish authorization in Plaid, then check again." : "The Plaid session ended without a verified connection.");
        return;
      }
      if (action === "check") result = await changePlaidConnection(config, "import", { id });
      if (generation.current !== request) return;
      setStatus(result);
      await showCapture(result.connections.find(connection => connection.id === id)?.lastCaptureId, request);
    } catch (error) {
      if (generation.current !== request) return;
      const recovered = await fetchPlaidConnections(config).catch(() => undefined);
      if (generation.current !== request) return;
      if (recovered !== undefined) setStatus(recovered);
      setMessage(error instanceof Error ? error.message : "The Plaid action could not be verified.");
    } finally {
      if (generation.current === request) setBusy(false);
    }
  }

  return <details className="accounts-legacy-disclosure" onToggle={event => { if (event.currentTarget.open) setRequested(true); }}>
    <summary className="accounts-history-link">Bank connections with Plaid</summary>
    {requested && !status && <p role="status">{message || "Checking Plaid."}</p>}
    {status && <div className="accounts-filter-content" aria-busy={busy}>
      {!status.configured && <p>Set up Plaid Production on your FamilyHub PC to connect a bank.</p>}
      {status.configured && status.pending && <>
        {status.pending.url && <a className="button" href={status.pending.url} target="_blank" rel="noopener noreferrer">Continue to Plaid</a>}
        {status.pending.exchanging ? <p>Connection could not be confirmed. Check the Plaid Dashboard before starting another link.</p>
          : <button type="button" className="button secondary" disabled={busy} onClick={() => void run("check", status.pending?.id)}>Check connection and import</button>}
      </>}
      {status.configured && !status.pending && <>
        <label>Connection type<select value={product} disabled={busy} onChange={event => setProduct(event.target.value === "investments" ? "investments" : "transactions")}>
          <option value="transactions">Bank accounts and cards</option>
          <option value="investments">Investment accounts</option>
        </select></label>
        <button type="button" className="button secondary" disabled={busy} onClick={() => void run("start")}>Connect an institution</button>
      </>}
      {status.connections.map(connection => <div key={connection.id} className="accounts-filter-content">
        <strong>{connection.institution}</strong>
        <button type="button" className="button secondary" disabled={busy || !status.configured} onClick={() => void run("import", connection.id)}>
          {connection.lastCaptureId ? "Import latest available balances" : "Import accounts"}
        </button>
        {connection.lastCaptureId && <button type="button" className="button secondary" disabled={busy} onClick={() => {
          const request = generation.current;
          void showCapture(connection.lastCaptureId, request, true).catch(() => {
            if (generation.current === request) setMessage("Saved Plaid version unavailable.");
          });
        }}>View imported accounts</button>}
      </div>)}
      {(busy || message) && <p role="status">{busy ? "Checking Plaid…" : message}</p>}
    </div>}
  </details>;
}
