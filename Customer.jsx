import React, { useMemo, useState } from "react";
import { api } from "./api.js";
import { rs, usePolling, timeAgo, CUSTOMER_STATUS, STEPS } from "./shared.js";

const TABLE_RE = /^[A-Za-z0-9-]{1,10}$/;

export default function Customer() {
  const table = new URLSearchParams(window.location.search).get("table");

  const [menu, setMenu] = useState([]);
  const [cart, setCart] = useState({}); // { itemId: qty }
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [active, setActive] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("activeOrder"));
    } catch {
      return null;
    }
  });

  usePolling(() => api("/menu").then(setMenu).catch(() => {}), 10000);

  const categories = useMemo(() => [...new Set(menu.map((m) => m.category))], [menu]);
  const cartItems = menu.filter((m) => cart[m.id] > 0);
  const total = cartItems.reduce((s, m) => s + m.price * cart[m.id], 0);
  const blocked = cartItems.some((m) => !m.available);

  const change = (id, d) =>
    setCart((c) => ({ ...c, [id]: Math.max(0, Math.min(20, (c[id] || 0) + d)) }));

  async function placeOrder() {
    setSending(true);
    setError("");
    try {
      const order = await api("/orders", {
        method: "POST",
        body: {
          table,
          note,
          items: cartItems.map((m) => ({ id: m.id, qty: cart[m.id] })),
        },
      });
      const saved = { id: order.id, key: order.key };
      localStorage.setItem("activeOrder", JSON.stringify(saved));
      setActive(saved);
      setCart({});
      setNote("");
    } catch (e) {
      setError(e.message || "Could not place the order, please try again.");
    }
    setSending(false);
  }

  function startNew() {
    localStorage.removeItem("activeOrder");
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

  if (active) return <OrderStatus active={active} onNew={startNew} />;

  return (
    <div className="page">
      <header>
        <h1>Menu</h1>
        <span className="badge">Table {table}</span>
      </header>

      {categories.map((cat) => (
        <section key={cat}>
          <h2>{cat}</h2>
          {menu
            .filter((m) => m.category === cat)
            .map((m) => (
              <div className={`row ${m.available ? "" : "soldout"}`} key={m.id}>
                <div>
                  <div className="name">{m.name}</div>
                  <div className="price">{m.available ? rs(m.price) : "Sold out"}</div>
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

      {cartItems.length > 0 && (
        <div className="cart">
          <textarea
            placeholder="Any special instructions? (e.g. less spicy)"
            value={note}
            maxLength={300}
            spellCheck={false}
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            onChange={(e) => setNote(e.target.value)}
          />
          {blocked && (
            <div className="error">Some items in your cart are sold out. Please remove them.</div>
          )}
          {error && <div className="error">{error}</div>}
          <button
            className="btn primary block"
            disabled={sending || blocked}
            onClick={placeOrder}
          >
            {sending ? "Sending..." : `Place order • ${rs(total)}`}
          </button>
        </div>
      )}
    </div>
  );
}

function OrderStatus({ active, onNew }) {
  const [order, setOrder] = useState(null);

  usePolling(async () => {
    try {
      setOrder(await api(`/orders/${active.id}?key=${active.key}`));
    } catch (e) {
      if (e.status === 404) onNew();
    }
  }, 3000);

  if (!order) {
    return (
      <div className="page">
        <p>Loading...</p>
      </div>
    );
  }

  const finished = order.status === "served" || order.status === "cancelled";
  const idx = STEPS.findIndex((s) => s.key === order.status);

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

      <h2>Your order</h2>
      {order.items.map((i) => (
        <div className="row" key={i.id}>
          <span>{i.qty} × {i.name}</span>
          <span>{rs(i.price * i.qty)}</span>
        </div>
      ))}
      <div className="row total">
        <strong>Total</strong>
        <strong>{rs(order.total)}</strong>
      </div>
      {order.note && <div className="note">Your note: {order.note}</div>}

      <h2>Updates</h2>
      {[...order.updates].reverse().map((u, i) => (
        <div className="update" key={i}>
          <span className="muted">{timeAgo(u.at)}</span>
          <span>{u.text}</span>
        </div>
      ))}

      <p className="hint">Payment is made at the table by cash or card.</p>
      {finished && (
        <button className="btn primary block" onClick={onNew}>Order more</button>
      )}
    </div>
  );
}