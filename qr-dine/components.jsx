import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs, STAFF_STATUS, timeAgo } from "./shared.js";
import { menuImage, resizePhoto } from "./menuImage.js";
import OptionsEditor, { toEditable, toPayload } from "./OptionsEditor.jsx";
import { ItemName } from "./ItemLine.jsx";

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

export function OrderCard({ order, showTotal = true, onRemoveSoldOut, children }) {
  const soldOutNames = [...new Set(order.items.filter((i) => i.soldOut).map((i) => i.name))];
  const log = order.timeline.filter((t) => t.by !== "customer").slice(-2);
  return (
    <div className={`card ${order.status}${order.overdue ? " overdue" : ""}`}>
      <div className="row">
        <strong>Table {order.table}</strong>
        <span className="muted">#{order.id} • {timeAgo(order.createdAt)}</span>
      </div>
      {order.parentId && (
        <div className="addon-tag">
          <strong>ADD-ON</strong> to order #{order.parentId}
          {order.parentItems && <span className="muted"> • Main order: {order.parentItems}</span>}
        </div>
      )}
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
        {order.items.map((i, idx) => (
          <li key={idx}><ItemName i={i} /></li>
        ))}
      </ul>
      {soldOutNames.length > 0 && onRemoveSoldOut && (
        <div className="note danger">
          Sold out: {soldOutNames.join(", ")}. This order cannot move on until {soldOutNames.length > 1 ? "they are" : "it is"} removed or the order is cancelled.
          <div>
            <button className="btn danger" onClick={onRemoveSoldOut}>Remove sold-out {soldOutNames.length > 1 ? "items" : "item"}</button>
          </div>
        </div>
      )}
      {order.paid && <div className="paid-tag">Paid {order.paymentMethod === "split" ? "in shares" : `by ${order.paymentMethod}`}</div>}
      {order.billRequestedAt && !order.paid && <div className="bill-req">Bill requested {timeAgo(order.billRequestedAt)}</div>}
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
  new_addon: "Add-on",
  bill_request: "Bill",
  call_waiter: "Call",
  complaint: "Complaint",
  low_rating: "Low rating",
  sold_out_order: "Sold out",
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

/* ---------- Menu manager (admin only: add, edit, delete, sold out) ---------- */

function MenuForm({ initial, categories, busy, submitText, onSubmit, onCancel }) {
  const [name, setName] = useState(initial?.name || "");
  const [category, setCategory] = useState(initial?.category || "");
  const [price, setPrice] = useState(initial ? String(initial.price) : "");
  const [description, setDescription] = useState(initial?.description || "");
  const [groups, setGroups] = useState(() => toEditable(initial?.optionGroups));
  // undefined = leave the photo alone, a string = new photo, null = remove it
  const [photo, setPhoto] = useState(undefined);
  const [photoError, setPhotoError] = useState("");
  const preview = photo === undefined ? (initial ? menuImage(initial) : null) : photo;
  const valid = name.trim() && category.trim() && Number.isInteger(Number(price)) && Number(price) >= 1;

  function submit(e) {
    e.preventDefault();
    if (valid && !busy) {
      onSubmit({ name: name.trim(), category: category.trim(), price: Number(price), description: description.trim(), optionGroups: toPayload(groups), photo });
    }
  }

  async function choose(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoError("");
    try {
      setPhoto(await resizePhoto(file));
    } catch (err) {
      setPhotoError(err.message);
    }
  }

  return (
    <form className="menu-form" onSubmit={submit}>
      <input
        className="input"
        placeholder="Item name"
        maxLength={60}
        value={name}
        spellCheck={false}
        data-gramm="false"
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="input"
        placeholder="Category (e.g. Burgers)"
        maxLength={30}
        list="menu-categories"
        value={category}
        spellCheck={false}
        data-gramm="false"
        onChange={(e) => setCategory(e.target.value)}
      />
      <datalist id="menu-categories">
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <input
        className="input"
        type="number"
        min="1"
        max="100000"
        step="1"
        placeholder="Price (Rs.)"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <input
        className="input wide"
        placeholder="Short description (optional)"
        maxLength={150}
        value={description}
        spellCheck={false}
        data-gramm="false"
        onChange={(e) => setDescription(e.target.value)}
      />
      <OptionsEditor groups={groups} onChange={setGroups} />
      <div className="photo-pick">
        {preview ? <img className="thumb" src={preview} alt="" /> : <div className="thumb empty" />}
        <label className="btn ghost">
          {preview ? "Change photo" : "Add photo"}
          <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={choose} />
        </label>
        {preview && (
          <button type="button" className="btn ghost" onClick={() => setPhoto(null)}>
            Remove photo
          </button>
        )}
      </div>
      {photoError && <div className="error">{photoError}</div>}
      <div className="menu-form-actions">
        <button className="btn primary" disabled={!valid || busy}>
          {busy ? "Saving..." : submitText}
        </button>
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

export function MenuManager({ token, onAuthError }) {
  const [menu, setMenu] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formKey, setFormKey] = useState(0); // changing this empties the "add" form

  const load = () =>
    api("/menu")
      .then((m) => {
        setMenu(m);
        setLoaded(true);
      })
      .catch(() => setError("Could not load the menu."));
  useEffect(() => {
    load();
  }, []);

  async function run(path, method, body) {
    setBusy(true);
    setError("");
    try {
      const list = await api(path, { method, token, body });
      setMenu(list);
      setLoaded(true);
      return list;
    } catch (e) {
      if (e.status === 401) onAuthError();
      else setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const categories = [...new Set(menu.map((m) => m.category))];

  return (
    <div className="menu-admin">
      <h2>Add a new item</h2>
      <div className="card plain">
        <MenuForm
          key={formKey}
          categories={categories}
          busy={busy}
          submitText="Add item"
          onSubmit={async ({ photo, ...fields }) => {
            const list = await run("/menu", "POST", fields);
            if (!list) return;
            if (photo) {
              const id = Math.max(...list.map((m) => m.id));
              await run(`/menu/${id}/image`, "PUT", { data: photo });
            }
            setFormKey((k) => k + 1);
          }}
        />
      </div>

      {error && <div className="error">{error}</div>}
      {loaded && menu.length === 0 && <p className="hint">The menu is empty. Add your first item above.</p>}

      {categories.map((cat) => (
        <section key={cat}>
          <h2>{cat}</h2>
          {menu
            .filter((m) => m.category === cat)
            .map((m) =>
              editingId === m.id ? (
                <div className="card plain" key={m.id}>
                  <MenuForm
                    initial={m}
                    categories={categories}
                    busy={busy}
                    submitText="Save changes"
                    onCancel={() => setEditingId(null)}
                    onSubmit={async ({ photo, ...fields }) => {
                      if (!(await run(`/menu/${m.id}`, "PUT", fields))) return;
                      if (typeof photo === "string") await run(`/menu/${m.id}/image`, "PUT", { data: photo });
                      else if (photo === null && m.image) await run(`/menu/${m.id}/image`, "DELETE");
                      setEditingId(null);
                    }}
                  />
                </div>
              ) : (
                <div className={`row ${m.available ? "" : "soldout"}`} key={m.id}>
                  <div className="item">
                    {menuImage(m) ? <img className="thumb" src={menuImage(m)} alt="" /> : <div className="thumb empty" />}
                    <div>
                      <div className="name">{m.name}</div>
                      {m.description && <div className="desc">{m.description}</div>}
                      {m.optionGroups?.length > 0 && (
                        <div className="desc">Options: {m.optionGroups.map((g) => g.name).join(", ")}</div>
                      )}
                      <div className="price">{rs(m.price)}</div>
                    </div>
                  </div>
                  <div className="row-actions">
                    <button
                      className={`btn ${m.available ? "ghost" : "danger"}`}
                      disabled={busy}
                      onClick={() => run(`/menu/${m.id}`, "PATCH", { available: !m.available })}
                    >
                      {m.available ? "Available" : "Sold out"}
                    </button>
                    <button className="btn ghost" disabled={busy} onClick={() => setEditingId(m.id)}>
                      Edit
                    </button>
                    <button
                      className="btn ghost"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete "${m.name}" from the menu?`)) run(`/menu/${m.id}`, "DELETE");
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )
            )}
        </section>
      ))}
    </div>
  );
}
