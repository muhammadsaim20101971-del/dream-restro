import React, { useState } from "react";
import { api } from "./api.js";
import { timeAgo, usePolling } from "./shared.js";

const ROLES = { waiter: "Waiter", cashier: "Cashier", manager: "Manager", kitchen: "Kitchen" };
const ROLE_HELP = {
  waiter: "Sees orders, sends them to the kitchen, serves, answers table calls, opens tables and manages bookings.",
  cashier: "Everything a waiter does, plus taking payments, split bills, reward points and the daily report.",
  manager: "Everything except changing other managers. Can add staff and change settings.",
  kitchen: "Logs in on the Kitchen page with their own PIN.",
};
const randomPin = () => String(Math.floor(1000 + Math.random() * 9000));

// Staff logins (one PIN per person) and a log of who did what
export default function StaffTab({ token, level, onAuthError }) {
  const [list, setList] = useState([]);
  const [log, setLog] = useState([]);
  const [who, setWho] = useState("");
  const [form, setForm] = useState({ name: "", level: "waiter", pin: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [s, a] = await Promise.all([api("/staff", { token }), api(`/activity?limit=150${who ? `&who=${encodeURIComponent(who)}` : ""}`, { token })]);
      setList(s);
      setLog(a);
    } catch (e) {
      if (e.status === 401) onAuthError();
      else setError(e.message);
    }
  };
  usePolling(load, 6000);

  async function call(path, method, body) {
    setError("");
    try {
      await api(path, { method, token, body });
      await load();
      return true;
    } catch (e) {
      if (e.status === 401) onAuthError();
      else setError(e.message);
      return false;
    }
  }

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    if (await call("/staff", "POST", form)) setForm({ name: "", level: "waiter", pin: "" });
    setBusy(false);
  }

  const canTouch = (s) => s.level !== "manager" || level === "owner";
  const names = [...new Set([...list.map((s) => s.name), "Owner", ...log.map((a) => a.who)])];

  return (
    <div className="staff-tab">
      <div className="card plain set-card">
        <h3>Add a staff member</h3>
        <p className="hint">Each person gets their own PIN. They log in on the normal Admin page (or the Kitchen page for kitchen staff) and only see what their role allows.</p>
        <form className="staff-form" onSubmit={add}>
          <input className="input" placeholder="Name" maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select className="input" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
            {Object.entries(ROLES)
              .filter(([k]) => k !== "manager" || level === "owner")
              .map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
          </select>
          <input className="input" inputMode="numeric" placeholder="PIN (4 to 8 digits)" maxLength={8} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, "") })} />
          <button type="button" className="btn ghost" onClick={() => setForm({ ...form, pin: randomPin() })}>Random PIN</button>
          <button className="btn primary" disabled={busy || !form.name.trim() || form.pin.length < 4}>Add</button>
        </form>
        <p className="hint">{ROLE_HELP[form.level]}</p>
      </div>

      {error && <div className="error">{error}</div>}

      <h3>Team</h3>
      {list.length === 0 && <p className="hint">No staff yet. The owner PINs from the server settings always work.</p>}
      <div className="staff-list">
        {list.map((s) => (
          <div className={`card plain staff-row ${s.active ? "" : "off"}`} key={s.id}>
            <div>
              <strong>{s.name}</strong> <span className={`role-chip r-${s.level}`}>{ROLES[s.level]}</span>
              {!s.active && <span className="role-chip r-off">Switched off</span>}
              <div className="muted">{s.lastLoginAt ? `Last login ${timeAgo(s.lastLoginAt)}` : "Has not logged in yet"}</div>
            </div>
            {canTouch(s) && (
              <div className="actions">
                <button
                  className="btn ghost"
                  onClick={() => {
                    const pin = window.prompt(`New PIN for ${s.name} (4 to 8 digits):`, randomPin());
                    if (pin) call(`/staff/${s.id}`, "PATCH", { pin: pin.trim() });
                  }}
                >
                  Change PIN
                </button>
                <button className="btn ghost" onClick={() => call(`/staff/${s.id}`, "PATCH", { active: !s.active })}>
                  {s.active ? "Switch off" : "Switch on"}
                </button>
                <button
                  className="btn danger"
                  onClick={() => window.confirm(`Remove ${s.name}? They will be logged out right away.`) && call(`/staff/${s.id}`, "DELETE")}
                >
                  Remove
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="row act-head">
        <h3>Who did what</h3>
        <select className="input narrow" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Everyone</option>
          {names.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
      </div>
      {log.length === 0 && <p className="hint">Nothing yet.</p>}
      <div className="act-list">
        {log.map((a) => (
          <div className="act-row" key={a.id}>
            <span className="act-time" title={new Date(a.at).toLocaleString()}>
              {new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} • {timeAgo(a.at)}
            </span>
            <span>
              <strong>{a.who}</strong> <span className={`role-chip r-${a.level}`}>{ROLES[a.level] || "Owner"}</span>
            </span>
            <span>{a.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
