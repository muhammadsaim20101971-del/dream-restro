import React, { useState } from "react";
import { api } from "./api.js";
import { usePolling } from "./shared.js";

// The first and last table come from the QR settings, so this list always matches the printed codes
function tableList() {
  let from = 1;
  let to = 10;
  try {
    const s = JSON.parse(localStorage.getItem("qrSettings"));
    from = Math.max(1, Math.min(999, parseInt(s?.from, 10) || 1));
    to = Math.max(from, Math.min(from + 99, parseInt(s?.to, 10) || (s ? from : 10)));
  } catch {
    /* defaults */
  }
  return Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
}

export default function TableControl({ token, onAuthError }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const tables = tableList();

  const load = () =>
    api("/table-control", { token })
      .then((d) => {
        setData(d);
        setError("");
      })
      .catch((e) => (e.status === 401 ? onAuthError() : setError(e.message)));
  usePolling(load, 8000);

  async function run(path, body) {
    setBusy(true);
    setError("");
    try {
      await api(path, { method: "POST", token, body });
    } catch (e) {
      if (e.status === 401) return onAuthError();
      const unpaid = e.status === 409 && path.endsWith("/close");
      if (unpaid && window.confirm(e.message)) {
        try {
          await api(path, { method: "POST", token, body: { force: true } });
        } catch (e2) {
          setError(e2.message);
        }
      } else if (!unpaid) {
        setError(e.message);
      }
    }
    await load();
    setBusy(false);
  }

  if (!data) return <p className="hint">{error || "Loading..."}</p>;
  const openSet = new Set(data.open.map((t) => t.table));

  return (
    <div>
      <div className="card plain tc-switch">
        <label className="tc-check">
          <input
            type="checkbox"
            checked={data.required}
            disabled={busy}
            onChange={(e) => run("/table-control/required", { required: e.target.checked })}
          />
          <span>
            <strong>Staff must open a table before customers can order</strong>
            <span className="muted">
              Stops people from ordering with a photo of a QR code from home. A table closes by itself once its bill is paid.
              Seating a reservation opens its table automatically.
            </span>
          </span>
        </label>
      </div>
      {error && <div className="error">{error}</div>}
      {data.required ? (
        <div className="tc-grid">
          {tables.map((t) => {
            const isOpen = openSet.has(t);
            return (
              <div className={`card tc-table ${isOpen ? "open" : ""}`} key={t}>
                <strong>Table {t}</strong>
                <span className={`status ${isOpen ? "ready" : "cancelled"}`}>{isOpen ? "Open" : "Closed"}</span>
                {isOpen ? (
                  <button className="btn ghost" disabled={busy} onClick={() => run(`/tables/${t}/close`, {})}>Close</button>
                ) : (
                  <button className="btn primary" disabled={busy} onClick={() => run(`/tables/${t}/open`, {})}>Open table</button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="hint">Tables are always open right now, so anyone who scans a QR code can order. Turn the switch on to control this.</p>
      )}
    </div>
  );
}
