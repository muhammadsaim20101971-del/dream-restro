import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs, STAFF_STATUS, timeAgo } from "./shared.js";

/* ---------- Login ---------- */

export function Login({ role, title, onLogin }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { token } = await api("/login", { method: "POST", body: { role, pin } });
      onLogin(token);
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  return (
    <div className="page login">
      <h1>{title}</h1>
      <p className="hint">Enter your PIN to continue.</p>
      <form onSubmit={submit}>
        <input
          className="input"
          type="password"
          inputMode="numeric"
          autoFocus
          placeholder="PIN"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
        />
        {error && <div className="error">{error}</div>}
        <button className="btn primary block" disabled={busy || !pin}>
          {busy ? "Checking..." : "Log in"}
        </button>
      </form>
    </div>
  );
}

/* ---------- Modals ---------- */

export function AskModal({
  title,
  label,
  presets = [],
  required = true,
  confirmText = "Confirm",
  danger = false,
  onSubmit,
  onClose,
}) {
  const [text, setText] = useState("");
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {presets.length > 0 && (
          <div className="chips">
            {presets.map((p) => (
              <button key={p} className="chip" onClick={() => setText(p)}>
                {p}
              </button>
            ))}
          </div>
        )}
        <label className="hint">{label}</label>
        <textarea
          autoFocus
          value={text}
          spellCheck={false}
          data-gramm="false"
          data-gramm_editor="false"
          data-enable-grammarly="false"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button
            className={`btn ${danger ? "danger" : "primary"}`}
            disabled={required && !text.trim()}
            onClick={() => onSubmit(text.trim())}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

export function EtaModal({
  title,
  confirmText,
  presets,
  askReason = false,
  reasonPresets = [],
  onSubmit,
  onClose,
}) {
  const [minutes, setMinutes] = useState(presets[0]);
  const [custom, setCustom] = useState("");
  const [reason, setReason] = useState("");
  const value = custom !== "" ? Number(custom) : minutes;
  const valid = Number.isInteger(value) && value >= 1 && value <= 120;

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <label className="hint">Minutes</label>
        <div className="chips">
          {presets.map((p) => (
            <button
              key={p}
              className={`chip ${custom === "" && minutes === p ? "on" : ""}`}
              onClick={() => {
                setMinutes(p);
                setCustom("");
              }}
            >
              {p} min
            </button>
          ))}
          <input
            className="input small"
            type="number"
            min="1"
            max="120"
            placeholder="Custom"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
        </div>
        {askReason && (
          <>
            <label className="hint">Reason (shown to the customer)</label>
            <div className="chips">
              {reasonPresets.map((p) => (
                <button key={p} className="chip" onClick={() => setReason(p)}>
                  {p}
                </button>
              ))}
            </div>
            <textarea
              value={reason}
              spellCheck={false}
              data-gramm="false"
              data-gramm_editor="false"
              data-enable-grammarly="false"
              onChange={(e) => setReason(e.target.value)}
            />
          </>
        )}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn primary"
            disabled={!valid}
            onClick={() => onSubmit({ minutes: value, reason: reason.trim() })}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Order card ---------- */

export function StatusPill({ status }) {
  return <span className={`status ${status}`}>{STAFF_STATUS[status]}</span>;
}

export function OrderCard({ order, showTotal = true, children }) {
  const log = order.timeline.filter((t) => t.by !== "customer").slice(-2);
  return (
    <div className={`card ${order.status}${order.overdue ? " overdue" : ""}`}>
      <div className="row">
        <strong>Table {order.table}</strong>
        <span className="muted">#{order.id} • {timeAgo(order.createdAt)}</span>
      </div>
      <div>
        <StatusPill status={order.status} />
        {order.status === "in_kitchen" && order.sentToKitchenAt && (
          <span className="muted"> waiting {timeAgo(order.sentToKitchenAt)}</span>
        )}
      </div>
      {order.status === "preparing" && order.minutesLeft !== null && (
        <div className={`eta ${order.overdue ? "late" : ""}`}>
          {order.overdue ? "Overdue" : `Ready in about ${order.minutesLeft} min`}
        </div>
      )}
      <ul className="items">
        {order.items.map((i) => (
          <li key={i.id}>{i.qty} × {i.name}</li>
        ))}
      </ul>
      {order.note && <div className="note">Customer note: {order.note}</div>}
      {order.adminNote && <div className="note admin">Admin note: {order.adminNote}</div>}
      {order.cancelReason && <div className="note danger">Cancelled: {order.cancelReason}</div>}
      {log.length > 0 && (
        <div className="log">
          {log.map((t, i) => (
            <div key={i}>
              <strong>{t.by}:</strong> {t.text}
            </div>
          ))}
        </div>
      )}
      {showTotal && (
        <div className="row total">
          <strong>Total</strong>
          <strong>{rs(order.total)}</strong>
        </div>
      )}
      {children && <div className="actions">{children}</div>}
    </div>
  );
}

/* ---------- Notifications ---------- */

const TYPE_LABEL = {
  new_order: "New order",
  new_ticket: "New ticket",
  kitchen_accepted: "Accepted",
  delay: "Delay",
  issue: "Issue",
  ready: "Ready",
  cancelled: "Cancelled",
  stock: "Stock",
};

export function NotificationPanel({ items, onMarkRead, onClose }) {
  return (
    <div className="drawer-back" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row flat">
          <h3>Notifications</h3>
          <div>
            <button className="btn ghost" onClick={onMarkRead}>Mark all read</button>
            <button className="btn ghost" onClick={onClose}>Close</button>
          </div>
        </div>
        {items.length === 0 && <p className="hint">Nothing here yet.</p>}
        {items.map((n) => (
          <div key={n.id} className={`notif ${n.type} ${n.read ? "read" : ""}`}>
            <div className="row flat">
              <span className="tag">{TYPE_LABEL[n.type] || n.type}</span>
              <span className="muted">{timeAgo(n.createdAt)}</span>
            </div>
            <div>{n.message}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- Menu availability ---------- */

export function MenuAvailability({ token, onAuthError }) {
  const [menu, setMenu] = useState([]);
  const [error, setError] = useState("");

  const load = () => api("/menu").then(setMenu).catch(() => {});
  useEffect(() => {
    load();
  }, []);

  async function toggle(m) {
    setError("");
    try {
      await api(`/menu/${m.id}`, {
        method: "PATCH",
        token,
        body: { available: !m.available },
      });
      await load();
    } catch (e) {
      if (e.status === 401) onAuthError();
      else setError(e.message);
    }
  }

  const categories = [...new Set(menu.map((m) => m.category))];
  return (
    <div className="menu-admin">
      <p className="hint">Mark an item as sold out and customers will no longer be able to order it.</p>
      {error && <div className="error">{error}</div>}
      {categories.map((cat) => (
        <section key={cat}>
          <h2>{cat}</h2>
          {menu
            .filter((m) => m.category === cat)
            .map((m) => (
              <div className="row" key={m.id}>
                <div>
                  <div className="name">{m.name}</div>
                  <div className="price">{rs(m.price)}</div>
                </div>
                <button
                  className={`btn ${m.available ? "ghost" : "danger"}`}
                  onClick={() => toggle(m)}
                >
                  {m.available ? "Available" : "Sold out"}
                </button>
              </div>
            ))}
        </section>
      ))}
    </div>
  );
}