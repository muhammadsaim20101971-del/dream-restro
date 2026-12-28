import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { usePolling } from "./shared.js";

const KEY = "tableBooking";
const readSaved = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY));
  } catch {
    return null;
  }
};
const save = (v) => {
  try {
    if (v) localStorage.setItem(KEY, JSON.stringify(v));
    else localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
};

const pad = (n) => String(n).padStart(2, "0");
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const prettyDate = (s) =>
  new Date(`${s}T12:00:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
const prettyTime = (t) => {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
};

const STATUS = {
  pending: { label: "Waiting for confirmation", cls: "pending" },
  confirmed: { label: "Confirmed", cls: "ready" },
  declined: { label: "Not available", cls: "cancelled" },
  cancelled: { label: "Cancelled", cls: "cancelled" },
  seated: { label: "Seated. Enjoy your meal!", cls: "served" },
  noshow: { label: "Booking missed", cls: "cancelled" },
};

/* Customer: book a table (open /reserve) */
export default function Reserve() {
  const [saved, setSaved] = useState(readSaved);
  if (saved) return <Status saved={saved} onNew={() => { save(null); setSaved(null); }} />;
  return <Form onDone={(b) => { save(b); setSaved(b); }} />;
}

function Form({ onDone }) {
  const today = new Date();
  const max = new Date(Date.now() + 60 * 86400000);
  const [f, setF] = useState({ name: "", phone: "", partySize: 2, date: isoDate(today), time: "19:30", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api("/reservations", { method: "POST", body: f });
      onDone({ id: r.id, key: r.key });
    } catch (err) {
      setError(err.message || "Could not send your booking. Please try again.");
    }
    setBusy(false);
  }

  return (
    <div className="page cust">
      <div className="hero">
        <h1>Book a table</h1>
        <p>Tell us when you would like to come. We will confirm your booking shortly.</p>
      </div>
      <form className="reserve-form" onSubmit={submit}>
        <label>Your name
          <input className="input" required maxLength={40} value={f.name} onChange={(e) => set("name", e.target.value)} />
        </label>
        <label>Phone number
          <input className="input" required type="tel" inputMode="numeric" maxLength={20} placeholder="03XX XXXXXXX" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
        </label>
        <div className="reserve-row">
          <label>Date
            <input className="input" required type="date" min={isoDate(today)} max={isoDate(max)} value={f.date} onChange={(e) => set("date", e.target.value)} />
          </label>
          <label>Time
            <input className="input" required type="time" value={f.time} onChange={(e) => set("time", e.target.value)} />
          </label>
        </div>
        <label>How many people?
          <div className="qty big">
            <button type="button" onClick={() => set("partySize", Math.max(1, f.partySize - 1))}>−</button>
            <span>{f.partySize}</span>
            <button type="button" onClick={() => set("partySize", Math.min(20, f.partySize + 1))}>+</button>
          </div>
        </label>
        <label>Anything we should know? (optional)
          <input className="input" maxLength={150} placeholder="Birthday, window seat, high chair..." value={f.note} onChange={(e) => set("note", e.target.value)} />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary block" disabled={busy || !f.name.trim() || !f.phone.trim()}>
          {busy ? "Sending..." : "Request this table"}
        </button>
      </form>
    </div>
  );
}

function Status({ saved, onNew }) {
  const [r, setR] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    api(`/reservations/${saved.id}?key=${saved.key}`)
      .then(setR)
      .catch((e) => {
        if (e.status === 404) onNew();
        else setError("Could not refresh. Retrying...");
      });
  usePolling(load, 8000);

  async function cancel() {
    if (!window.confirm("Cancel this booking?")) return;
    setBusy(true);
    try {
      setR(await api(`/reservations/${saved.id}/cancel`, { method: "POST", body: { key: saved.key } }));
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }

  if (!r) return <div className="page cust"><p className="hint">{error || "Loading..."}</p></div>;
  const st = STATUS[r.status] || STATUS.pending;
  const open = r.status === "pending" || r.status === "confirmed";
  return (
    <div className="page cust">
      <div className="hero">
        <h1>Your booking</h1>
      </div>
      <span className={`status big ${st.cls}`}>{st.label}</span>
      <div className="card plain reserve-card">
        <div><strong>{prettyDate(r.date)}</strong></div>
        <div>{prettyTime(r.time)} • {r.partySize} {r.partySize === 1 ? "person" : "people"}</div>
        <div className="muted">Name: {r.name}</div>
        {r.table && (r.status === "confirmed" || r.status === "seated") && <div>Table <strong>{r.table}</strong> is reserved for you.</div>}
        {r.note && <div className="muted">Your note: {r.note}</div>}
        {r.adminNote && <div className="note">{r.adminNote}</div>}
      </div>
      {r.status === "pending" && <p className="hint">We will confirm shortly. This page updates by itself.</p>}
      {r.status === "confirmed" && <p className="hint">We look forward to seeing you. Please arrive on time, we hold the table for a short while.</p>}
      {error && <div className="error">{error}</div>}
      {open && <button className="btn block" disabled={busy} onClick={cancel}>Cancel this booking</button>}
      {!open && <button className="btn primary block" onClick={onNew}>Book another table</button>}
    </div>
  );
}
