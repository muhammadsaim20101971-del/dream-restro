import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { timeAgo } from "./shared.js";

export const Stars = ({ value, size = 18 }) => (
  <span className="stars" style={{ fontSize: size }} aria-label={`${value} out of 5`}>
    {[1, 2, 3, 4, 5].map((n) => (
      <span key={n} className={n <= value ? "on" : ""}>★</span>
    ))}
  </span>
);

/* Admin: the Feedback tab */
export default function Feedback({ token, onAuthError }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [replyFor, setReplyFor] = useState(null); // complaint being resolved
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setData(await api("/feedback", { token }));
      setError("");
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message || "Could not load feedback.");
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, []);

  async function resolve(id) {
    setBusy(true);
    try {
      await api(`/feedback/${id}/resolve`, { method: "POST", token, body: { note } });
      setReplyFor(null);
      setNote("");
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
    load();
  }

  if (!data) return <p className="hint">{error || "Loading feedback..."}</p>;
  const { summary, items } = data;
  const maxBar = Math.max(1, ...summary.distribution);
  const open = items.filter((f) => f.kind === "complaint" && !f.resolvedAt);
  const rest = items.filter((f) => !(f.kind === "complaint" && !f.resolvedAt));

  return (
    <div className="feedback-tab">
      {error && <div className="error">{error}</div>}
      <div className="stats">
        <div className="stat">
          <span>{summary.average === null ? "–" : `${summary.average} / 5`}</span>Average rating ({summary.count})
        </div>
        <div className="stat"><span>{summary.openComplaints}</span>Open complaints</div>
      </div>

      <section className="rep-box">
        <h3>Ratings</h3>
        {summary.count === 0 && <p className="hint">No ratings yet. Customers can rate their meal once it is served.</p>}
        {[5, 4, 3, 2, 1].map((n) => (
          <div className="dist-row" key={n}>
            <span>{n} ★</span>
            <div className="top-bar"><div style={{ width: `${(summary.distribution[n - 1] / maxBar) * 100}%` }} /></div>
            <span className="muted">{summary.distribution[n - 1]}</span>
          </div>
        ))}
      </section>

      {open.length > 0 && <h2>Open complaints</h2>}
      {open.map((f) => (
        <div className="card fb-card complaint" key={f.id}>
          <div className="row">
            <strong>Table {f.table} • Order #{f.orderId}</strong>
            <span className="muted">{timeAgo(f.createdAt)}</span>
          </div>
          <div>{f.comment}</div>
          {replyFor === f.id ? (
            <>
              <input
                className="input"
                placeholder="Note for the customer (optional), e.g. We are replacing it"
                maxLength={200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <div className="actions">
                <button className="btn primary" disabled={busy} onClick={() => resolve(f.id)}>Mark resolved</button>
                <button className="btn ghost" onClick={() => setReplyFor(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <div className="actions">
              <button className="btn primary" onClick={() => { setReplyFor(f.id); setNote(""); }}>Resolve</button>
            </div>
          )}
        </div>
      ))}

      <h2>All feedback</h2>
      {rest.length === 0 && <p className="hint">Nothing here yet.</p>}
      {rest.map((f) => (
        <div className={`card fb-card ${f.kind === "complaint" ? "resolved" : f.rating <= 2 ? "low" : ""}`} key={f.id}>
          <div className="row">
            <strong>Table {f.table} • Order #{f.orderId}</strong>
            <span className="muted">{timeAgo(f.createdAt)}</span>
          </div>
          {f.kind === "feedback" ? <Stars value={f.rating} /> : <span className="paid-tag">Complaint resolved</span>}
          {f.comment && <div>{f.comment}</div>}
          {f.staffNote && <div className="note admin">Your note: {f.staffNote}</div>}
        </div>
      ))}
    </div>
  );
}
