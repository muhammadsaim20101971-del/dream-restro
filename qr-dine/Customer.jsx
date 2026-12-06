import React, { useMemo, useState } from "react";
import { api } from "./api.js";
import { rs, usePolling, timeAgo, CUSTOMER_STATUS, STEPS } from "./shared.js";
import { menuImage } from "./menuImage.js";
import { Stars } from "./Feedback.jsx";

const TABLE_RE = /^[A-Za-z0-9-]{1,10}$/;
// While an order is in one of these states the customer can still add items to it
const ADDABLE = ["pending", "in_kitchen", "preparing", "ready"];
const DONE = ["served", "cancelled"];

// Each table remembers its own order, so several tables can be open at once in different tabs
const storeKey = (table) => `activeOrder:${table}`;
const readActive = (table) => {
  try {
    return JSON.parse(localStorage.getItem(storeKey(table)));
  } catch {
    return null;
  }
};

/* ---------- Pieces used by both "new order" and "add more items" ---------- */

function useMenu() {
  const [menu, setMenu] = useState([]);
  // "loading" -> "ok" once the menu arrives; "error" only if it has never loaded
  const [menuState, setMenuState] = useState("loading");
  usePolling(
    () =>
      api("/menu")
        .then((m) => {
          setMenu(m);
          setMenuState("ok");
        })
        .catch(() => setMenuState((s) => (s === "ok" ? "ok" : "error"))),
    10000
  );
  return { menu, menuState };
}

function useCart(menu) {
  const [cart, setCart] = useState({}); // { itemId: qty }
  const [note, setNote] = useState("");
  const items = menu.filter((m) => cart[m.id] > 0);
  const total = items.reduce((s, m) => s + m.price * cart[m.id], 0);
  const blocked = items.some((m) => !m.available);
  const change = (id, d) =>
    setCart((c) => ({ ...c, [id]: Math.max(0, Math.min(20, (c[id] || 0) + d)) }));
  const clear = () => {
    setCart({});
    setNote("");
  };
  return { cart, note, setNote, items, total, blocked, change, clear };
}

function MenuList({ menu, menuState, cart, change }) {
  const categories = useMemo(() => [...new Set(menu.map((m) => m.category))], [menu]);
  return (
    <>
      {menuState === "loading" && <p className="hint">Loading the menu...</p>}
      {menuState === "error" && (
        <div className="banner danger">
          We could not load the menu. Please try again in a moment, or ask a member of staff.
        </div>
      )}
      {menuState === "ok" && menu.length === 0 && (
        <p className="hint">The menu is empty right now. Please ask a member of staff.</p>
      )}

      {categories.map((cat) => (
        <section key={cat}>
          <h2>{cat}</h2>
          {menu
            .filter((m) => m.category === cat)
            .map((m) => (
              <div className={`row ${m.available ? "" : "soldout"}`} key={m.id}>
                <div className="item">
                  {menuImage(m) && <img className="thumb" loading="lazy" src={menuImage(m)} alt="" />}
                  <div>
                    <div className="name">{m.name}</div>
                    {m.description && <div className="desc">{m.description}</div>}
                    <div className="price">{m.available ? rs(m.price) : "Sold out"}</div>
                  </div>
                </div>
                <div className="qty">
                  {cart[m.id] > 0 && (
                    <>
                      <button onClick={() => change(m.id, -1)}>−</button>
                      <span>{cart[m.id]}</span>
                    </>
                  )}
                  {m.available && <button onClick={() => change(m.id, 1)}>+</button>}
                </div>
              </div>
            ))}
        </section>
      ))}
    </>
  );
}

function CartBar({ c, sending, error, placeholder, label, onSubmit }) {
  if (c.items.length === 0) return null;
  return (
    <div className="cart">
      <textarea
        placeholder={placeholder}
        value={c.note}
        maxLength={300}
        spellCheck={false}
        data-gramm="false"
        data-gramm_editor="false"
        data-enable-grammarly="false"
        onChange={(e) => c.setNote(e.target.value)}
      />
      {c.blocked && <div className="error">Some items in your cart are sold out. Please remove them.</div>}
      {error && <div className="error">{error}</div>}
      <button className="btn primary block" disabled={sending || c.blocked} onClick={onSubmit}>
        {sending ? "Sending..." : `${label} • ${rs(c.total)}`}
      </button>
    </div>
  );
}

/* ---------- Call a waiter ---------- */

const CALL_OPTIONS = [
  ["water", "Water"],
  ["cleaning", "Clean the table"],
  ["help", "I need help"],
  ["other", "Something else"],
];

function CallWaiter({ table }) {
  const [call, setCall] = useState(null); // the open request for this table, if any
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  usePolling(() => api(`/tables/${encodeURIComponent(table)}/call`).then((c) => setCall(c && c.id ? c : null)).catch(() => {}), 5000);

  async function send() {
    setSending(true);
    setError("");
    try {
      setCall(await api(`/tables/${encodeURIComponent(table)}/call`, { method: "POST", body: { reason, note } }));
      setOpen(false);
      setReason("");
      setNote("");
    } catch (e) {
      setError(e.message || "Could not call the waiter, please try again.");
    }
    setSending(false);
  }

  return (
    <>
      {call ? (
        <div className="banner info callbar">
          A member of staff has been called ({call.label}). They will be with you shortly.
        </div>
      ) : (
        <div className="callbar">
          <button className="btn ghost" onClick={() => setOpen(true)}>Call waiter</button>
        </div>
      )}
      {open && (
        <div className="drawer-back" onClick={() => setOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3>How can we help?</h3>
            <div className="reasons">
              {CALL_OPTIONS.map(([k, label]) => (
                <button key={k} className={`chip ${reason === k ? "on" : ""}`} onClick={() => setReason(k)}>
                  {label}
                </button>
              ))}
            </div>
            {reason === "other" && (
              <input
                className="call-note"
                placeholder="Tell us what you need (optional)"
                maxLength={100}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
            {error && <div className="error">{error}</div>}
            <button className="btn primary block" disabled={!reason || sending} onClick={send}>
              {sending ? "Sending..." : "Call waiter"}
            </button>
            <button className="btn ghost block" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- New order ---------- */

export default function Customer() {
  const table = new URLSearchParams(window.location.search).get("table");

  const { menu, menuState } = useMenu();
  const c = useCart(menu);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [active, setActive] = useState(() => readActive(table));

  async function placeOrder() {
    setSending(true);
    setError("");
    try {
      const order = await api("/orders", {
        method: "POST",
        body: {
          table,
          note: c.note,
          items: c.items.map((m) => ({ id: m.id, qty: c.cart[m.id] })),
        },
      });
      const saved = { id: order.id, key: order.key };
      try {
        localStorage.setItem(storeKey(table), JSON.stringify(saved));
      } catch {
        /* storage blocked: the order still works until the page is closed */
      }
      setActive(saved);
      c.clear();
    } catch (e) {
      setError(e.message || "Could not place the order, please try again.");
    }
    setSending(false);
  }

  function startNew() {
    try {
      localStorage.removeItem(storeKey(table));
    } catch {
      /* ignore */
    }
    setActive(null);
  }

  if (!table || !TABLE_RE.test(table)) {
    return (
      <div className="page">
        <h1>QR Dine</h1>
        <p>Please scan the QR code on your table.</p>
        <p className="hint">To test, open <code>/?table=5</code>.</p>
      </div>
    );
  }

  if (active) return <OrderStatus key={active.id} table={table} active={active} onNew={startNew} />;

  return (
    <div className="page">
      <header>
        <h1>Menu</h1>
        <span className="badge">Table {table}</span>
      </header>
      <CallWaiter table={table} />

      <MenuList menu={menu} menuState={menuState} cart={c.cart} change={c.change} />

      <CartBar
        c={c}
        sending={sending}
        error={error}
        placeholder="Any special instructions? (e.g. less spicy)"
        label="Place order"
        onSubmit={placeOrder}
      />
    </div>
  );
}

/* ---------- Add more items to an order that is already placed ---------- */

function AddMore({ order, orderKey, onDone, onBack }) {
  const { menu, menuState } = useMenu();
  const c = useCart(menu);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setSending(true);
    setError("");
    try {
      await api(`/orders/${order.id}/addons`, {
        method: "POST",
        body: {
          key: orderKey,
          note: c.note,
          items: c.items.map((m) => ({ id: m.id, qty: c.cart[m.id] })),
        },
      });
      onDone();
      return;
    } catch (e) {
      setError(e.message || "Could not send your request, please try again.");
    }
    setSending(false);
  }

  return (
    <div className="page">
      <header>
        <h1>Add more items</h1>
        <span className="badge">Table {order.table}</span>
      </header>
      <CallWaiter table={order.table} />
      <button className="btn ghost" onClick={onBack}>← Back to order #{order.id}</button>
      <p className="hint">
        These items are sent to the kitchen as a separate add-on to order #{order.id}. To change or remove
        something you already ordered, please ask a member of staff.
      </p>

      <MenuList menu={menu} menuState={menuState} cart={c.cart} change={c.change} />

      <CartBar
        c={c}
        sending={sending}
        error={error}
        placeholder="Anything we should know? (e.g. extra sauce on the side)"
        label="Send add-on"
        onSubmit={send}
      />
    </div>
  );
}

/* ---------- Order page (status, add-ons, bill) ---------- */

function AddonCard({ addon }) {
  return (
    <div className={`addon-card ${addon.status}`}>
      <div className="row flat">
        <strong>Add-on #{addon.id}</strong>
        <span className={`status ${addon.status}`}>{CUSTOMER_STATUS[addon.status]}</span>
      </div>
      {addon.items.map((i) => (
        <div className="addon-line" key={i.id}>
          <span>{i.qty} × {i.name}</span>
          <span>{rs(i.price * i.qty)}</span>
        </div>
      ))}
      {addon.note && <div className="muted">Your note: {addon.note}</div>}
      {addon.status === "preparing" && (
        <div className={addon.overdue ? "late-text" : "muted"}>
          {addon.overdue ? "Taking a little longer than expected." : `Ready in about ${addon.minutesLeft} min.`}
        </div>
      )}
      {addon.status === "cancelled" && <div className="late-text">{addon.cancelReason || "Cancelled"}</div>}
    </div>
  );
}

/* ---------- Rating and reporting a problem ---------- */

function RateMeal({ order, orderKey, onDone }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setSending(true);
    setError("");
    try {
      await api(`/orders/${order.id}/feedback`, { method: "POST", body: { key: orderKey, rating, comment } });
      onDone();
    } catch (e) {
      setError(e.message || "Could not send your feedback, please try again.");
    }
    setSending(false);
  }

  if (order.feedback) {
    return (
      <div className="banner ok">
        <strong>Thank you for your feedback!</strong>
        <div><Stars value={order.feedback.rating} size={22} /></div>
      </div>
    );
  }
  return (
    <div className="rate-box">
      <strong>How was your meal?</strong>
      <div className="rate-stars">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} className={n <= rating ? "on" : ""} aria-label={`${n} star${n > 1 ? "s" : ""}`} onClick={() => setRating(n)}>★</button>
        ))}
      </div>
      {rating > 0 && (
        <>
          <textarea
            placeholder={rating <= 2 ? "We are sorry. What went wrong?" : "Anything you would like to tell us? (optional)"}
            value={comment}
            maxLength={500}
            spellCheck={false}
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            onChange={(e) => setComment(e.target.value)}
          />
          {error && <div className="error">{error}</div>}
          <button className="btn primary block" disabled={sending} onClick={send}>
            {sending ? "Sending..." : "Send feedback"}
          </button>
        </>
      )}
    </div>
  );
}

const PROBLEMS = ["The food is cold", "Wrong item", "Missing item", "Waiting too long"];

function ReportProblem({ order, orderKey, onDone }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setSending(true);
    setError("");
    try {
      await api(`/orders/${order.id}/complaints`, { method: "POST", body: { key: orderKey, text } });
      setOpen(false);
      setText("");
      onDone();
    } catch (e) {
      setError(e.message || "Could not send your report, please try again.");
    }
    setSending(false);
  }

  return (
    <div className="problem-box">
      {order.complaints.map((c) => (
        <div className={`complaint-line ${c.resolved ? "done" : ""}`} key={c.id}>
          <div><strong>{c.resolved ? "Resolved" : "We are looking into it"}:</strong> {c.text}</div>
          {c.reply && <div className="muted">Staff: {c.reply}</div>}
        </div>
      ))}
      {!open ? (
        <button className="btn ghost block" onClick={() => setOpen(true)}>Something wrong? Report a problem</button>
      ) : (
        <div className="problem-form">
          <div className="reasons">
            {PROBLEMS.map((p) => (
              <button key={p} className="chip" onClick={() => setText(p)}>{p}</button>
            ))}
          </div>
          <textarea
            placeholder="Tell us what went wrong"
            value={text}
            maxLength={300}
            spellCheck={false}
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            onChange={(e) => setText(e.target.value)}
          />
          {error && <div className="error">{error}</div>}
          <button className="btn primary block" disabled={sending || !text.trim()} onClick={send}>
            {sending ? "Sending..." : "Send to staff"}
          </button>
          <button className="btn ghost block" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

function OrderStatus({ table, active, onNew }) {
  const [order, setOrder] = useState(null);
  const [adding, setAdding] = useState(false);
  const [billBusy, setBillBusy] = useState(false);
  const [billError, setBillError] = useState("");

  const load = async () => {
    try {
      const o = await api(`/orders/${active.id}?key=${active.key}`);
      // Safety net: never show an order that belongs to a different table
      if (String(o.table) !== String(table)) return onNew();
      setOrder(o);
    } catch (e) {
      if (e.status === 404) onNew();
    }
  };
  usePolling(load, 3000);

  async function requestBill() {
    setBillBusy(true);
    setBillError("");
    try {
      await api(`/orders/${active.id}/request-bill`, { method: "POST", body: { key: active.key } });
      await load();
    } catch (e) {
      setBillError(e.message || "Could not send your request, please try again.");
    }
    setBillBusy(false);
  }

  if (!order) {
    return (
      <div className="page">
        <p>Loading...</p>
      </div>
    );
  }

  if (adding) {
    return (
      <AddMore
        order={order}
        orderKey={active.key}
        onBack={() => setAdding(false)}
        onDone={() => {
          setAdding(false);
          load();
        }}
      />
    );
  }

  const addons = order.addons || [];
  const addonsOpen = addons.some((a) => !DONE.includes(a.status));
  const finished = DONE.includes(order.status) && !addonsOpen;
  const idx = STEPS.findIndex((s) => s.key === order.status);
  const addonsTotal = order.grandTotal - (order.status === "cancelled" ? 0 : order.total);

  let headline = CUSTOMER_STATUS[order.status];
  let sub = "";
  if (order.status === "pending") sub = "Waiting for the restaurant to confirm your order.";
  if (order.status === "in_kitchen") sub = "The kitchen has your order and will start shortly.";
  if (order.status === "preparing") {
    sub = order.overdue
      ? "Taking a little longer than expected. We are on it."
      : `Estimated ready in about ${order.minutesLeft} min.`;
  }
  if (order.status === "ready") sub = "Your order is ready and will be at your table shortly.";
  if (order.status === "served") sub = "Enjoy your meal!";

  return (
    <div className="page">
      <header>
        <h1>Order #{order.id}</h1>
        <span className="badge">Table {order.table}</span>
      </header>
      <CallWaiter table={order.table} />

      {order.status === "cancelled" ? (
        <div className="banner danger">
          <strong>Order cancelled</strong>
          <div>{order.cancelReason || "Please speak to a member of staff."}</div>
        </div>
      ) : (
        <>
          <div className="stepper">
            {STEPS.map((s, i) => (
              <div
                key={s.key}
                className={`step ${i < idx ? "done" : ""} ${i === idx ? "current" : ""}`}
              >
                <span className="dot">{i < idx ? "✓" : i + 1}</span>
                <span className="lbl">{s.label}</span>
              </div>
            ))}
          </div>
          <div className={`status big ${order.status}`}>{headline}</div>
          <p className={order.overdue ? "late-text" : ""}>{sub}</p>
        </>
      )}

      {ADDABLE.includes(order.status) && (
        <div className="addmore-box">
          <div>
            <strong>Forgot something?</strong>
            <div className="muted">Add a sauce, a cold drink or anything else.</div>
          </div>
          <button className="btn primary" onClick={() => setAdding(true)}>+ Add more items</button>
        </div>
      )}

      <h2>Your order</h2>
      {order.items.map((i) => (
        <div className="row" key={i.id}>
          <span>{i.qty} × {i.name}</span>
          <span>{rs(i.price * i.qty)}</span>
        </div>
      ))}
      {order.note && <div className="note">Your note: {order.note}</div>}

      {addons.length > 0 && (
        <>
          <h2>Add-ons</h2>
          {addons.map((a) => (
            <AddonCard key={a.id} addon={a} />
          ))}
        </>
      )}

      <div className="bill">
        {addons.length > 0 && (
          <>
            <div className="row flat"><span>Order #{order.id}</span><span>{rs(order.status === "cancelled" ? 0 : order.total)}</span></div>
            <div className="row flat"><span>Add-ons</span><span>{rs(addonsTotal)}</span></div>
          </>
        )}
        <div className="row total flat">
          <strong>Total to pay</strong>
          <strong>{rs(order.grandTotal)}</strong>
        </div>
      </div>

      {order.paid ? (
        <div className="banner ok">
          <strong>Paid by {order.paymentMethod}.</strong> Thank you for dining with us!
        </div>
      ) : (
        order.grandTotal > 0 &&
        (order.billRequested ? (
          <div className="banner info">Bill requested. A member of staff will bring it to your table shortly.</div>
        ) : (
          <>
            {billError && <div className="error">{billError}</div>}
            <button className="btn block" disabled={billBusy} onClick={requestBill}>
              {billBusy ? "Sending..." : "Request bill"}
            </button>
          </>
        ))
      )}

      {order.status === "served" && <RateMeal order={order} orderKey={active.key} onDone={load} />}
      {order.status !== "cancelled" && <ReportProblem order={order} orderKey={active.key} onDone={load} />}

      <h2>Updates</h2>
      {[...order.updates].reverse().map((u, i) => (
        <div className="update" key={i}>
          <span className="muted">{timeAgo(u.at)}</span>
          <span>{u.text}</span>
        </div>
      ))}

      {!order.paid && <p className="hint">Payment is made at the table by cash or card.</p>}
      {finished && (
        <button className="btn primary block" onClick={onNew}>Order more</button>
      )}
    </div>
  );
}
