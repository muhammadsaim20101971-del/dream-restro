import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { QrSvg } from "./Tables.jsx";

const pad = (n) => String(n).padStart(2, "0");
const prettyTime = (t) => {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
};
const prettyDate = (s) =>
  new Date(`${s}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

const LABEL = {
  pending: "Needs a reply",
  confirmed: "Confirmed",
  declined: "Declined",
  cancelled: "Cancelled",
  seated: "Seated",
  noshow: "No-show",
};
const PILL = { pending: "pending", confirmed: "ready", declined: "cancelled", cancelled: "cancelled", seated: "served", noshow: "cancelled" };

/* Admin: the Reservations tab */
export default function Reservations({ token, onAuthError }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    try {
      setData(await api("/reservations", { token }));
      setError("");
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message || "Could not load bookings.");
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, []);

  async function change(r, status, extra = {}) {
    setBusy(true);
    setError("");
    try {
      await api(`/reservations/${r.id}/status`, { method: "POST", token, body: { status, ...extra } });
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message);
    }
    await load();
    setBusy(false);
  }

  // Ask for a table number until it is a valid number (or the admin cancels the prompt)
  const askTable = (text, initial = "", optional = false) => {
    let value = initial;
    for (;;) {
      const t = window.prompt(text, value);
      if (t === null) return null;
      value = t.trim();
      if (value === "" && optional) return "";
      if (/^[0-9]{1,3}$/.test(value)) return value;
      text = "Please enter the table as a number only (for example 7).";
    }
  };
  const confirm = (r) => {
    const table = askTable(`Confirm ${r.name}'s booking for ${r.partySize} at ${prettyTime(r.time)}.\nWhich table number should be kept for them? (optional)`, r.table || "", true);
    if (table !== null) change(r, "confirmed", { table });
  };
  const seat = (r) => {
    const table = r.table || askTable(`Which table number is ${r.name} being seated at?`);
    if (table) change(r, "seated", { table });
  };
  const noShow = (r) => {
    const why = window.prompt("Reason shown to the customer (optional):", "You did not arrive within 15 minutes of your booking time.");
    if (why !== null) change(r, "noshow", { note: why.trim() });
  };
  const decline = (r) => {
    const why = window.prompt("Reason for declining (shown to the customer):", "Sorry, we are fully booked at that time.");
    if (why !== null) change(r, "declined", { note: why.trim() });
  };
  const cancel = (r) => {
    const why = window.prompt(`Cancel the booking of ${r.name}?\nReason shown to the customer:`, "Sorry, we had to cancel this booking.");
    if (why !== null) change(r, "cancelled", { note: why.trim() });
  };

  if (!data) return <p className="hint">{error || "Loading..."}</p>;

  const today = new Date(Date.now() + data.tzMinutes * 60000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + data.tzMinutes * 60000 + 86400000).toISOString().slice(0, 10);
  const dayLabel = (d) => (d === today ? "Today" : d === tomorrow ? "Tomorrow" : prettyDate(d));
  const upcoming = data.reservations.filter((r) => r.date >= today);
  const earlier = data.reservations.filter((r) => r.date < today).reverse();
  const days = [...new Set(upcoming.map((r) => r.date))];
  const pending = data.reservations.filter((r) => r.status === "pending").length;
  const link = `${window.location.origin}/reserve`;

  const Row = (r) => (
    <div className={`card reserve-admin ${r.status}`} key={r.id}>
      <div className="row">
        <strong>{prettyTime(r.time)} • {r.partySize} {r.partySize === 1 ? "person" : "people"}</strong>
        <span className={`status ${PILL[r.status]}`}>{LABEL[r.status]}</span>
      </div>
      <div>
        {r.name} • <a href={`tel:${r.phone}`}>{r.phone}</a>
        {r.table && <span> • Table <b>{r.table}</b></span>}
      </div>
      {r.note && <div className="muted">Note: {r.note}</div>}
      {r.adminNote && <div className="muted">{r.adminNote}</div>}
      <div className="actions">
        {r.status === "pending" && (
          <>
            <button className="btn primary" disabled={busy} onClick={() => confirm(r)}>Confirm</button>
            <button className="btn ghost" disabled={busy} onClick={() => decline(r)}>Decline</button>
          </>
        )}
        {r.status === "confirmed" && (
          <>
            <button className="btn primary" disabled={busy} onClick={() => seat(r)}>Seated</button>
            <button className="btn ghost" disabled={busy} onClick={() => noShow(r)}>No-show</button>
            <button className="btn ghost" disabled={busy} onClick={() => cancel(r)}>Cancel</button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div>
      <div className="stats">
        <div className="stat"><span>{pending}</span>Need a reply</div>
        <div className="stat"><span>{upcoming.filter((r) => r.date === today && (r.status === "pending" || r.status === "confirmed")).length}</span>Today</div>
        <div className="stat"><span>{upcoming.filter((r) => r.status === "confirmed").length}</span>Confirmed ahead</div>
        <div className="stat"><span>{data.reservations.filter((r) => r.date === today && r.status === "seated").length}</span>Seated today</div>
      </div>
      <div className="reserve-link">
        <span>Booking page for customers: <strong>{link}</strong></span>
        <button
          className="btn ghost"
          onClick={() => {
            navigator.clipboard?.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      <div className="reserve-qr">
        <div id="reserve-qr-svg"><QrSvg text={link} size={140} /></div>
        <div>
          <strong>Booking QR code</strong>
          <div className="muted">Print it for the entrance or the counter. Customers scan it to book a table.</div>
          <button
            className="btn ghost"
            onClick={() => {
              const svg = document.getElementById("reserve-qr-svg")?.querySelector("svg");
              if (!svg) return;
              const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = "booking-qr.svg";
              a.click();
              URL.revokeObjectURL(a.href);
            }}
          >
            Download QR
          </button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      {upcoming.length === 0 && <p className="hint">No bookings yet. Share the booking page link so customers can reserve a table.</p>}
      {days.map((d) => (
        <section key={d}>
          <h2>{dayLabel(d)}</h2>
          {upcoming.filter((r) => r.date === d).map(Row)}
        </section>
      ))}
      {earlier.length > 0 && (
        <section>
          <h2>Earlier this week</h2>
          {earlier.map(Row)}
        </section>
      )}
    </div>
  );
}
