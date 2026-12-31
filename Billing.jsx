import React from "react";
import { rs, timeAgo } from "./shared.js";
import { ItemName } from "./ItemLine.jsx";

import { usePublicSettings } from "./settings.js";

const restaurantNameFallback = () => {
  try {
    return JSON.parse(localStorage.getItem("qrSettings"))?.name || "";
  } catch {
    return "";
  }
};

// What one main order bills: the order and its add-ons (cancelled ones are left out)
const billedLines = (order) => [
  ...(order.status === "cancelled" ? [] : [{ label: null, items: order.items }]),
  ...(order.addons || [])
    .filter((a) => a.status !== "cancelled")
    .map((a) => ({ label: `Add-on #${a.id}`, items: a.items })),
];

const sum = (orders, f) => orders.reduce((s, o) => s + f(o), 0);

// All unpaid main orders of a table share one bill, so group them by table
export function groupByTable(bills) {
  const map = new Map();
  bills.forEach((o) => {
    if (!map.has(o.table)) map.set(o.table, []);
    map.get(o.table).push(o);
  });
  return [...map.entries()].map(([table, orders]) => ({
    table,
    orders: orders.sort((a, b) => a.createdAt - b.createdAt),
  }));
}

function Lines({ orders, multi }) {
  return orders.map((o) => (
    <div key={o.id}>
      {multi && <div className="bill-order">Order #{o.id}</div>}
      {billedLines(o).map((g, gi) => (
        <div key={gi}>
          {g.label && <div className="muted bill-label">{g.label}</div>}
          {g.items.map((i, idx) => (
            <div className="bill-line" key={idx}>
              <ItemName i={i} />
              <span>{rs(i.price * i.qty)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  ));
}

/* One card per table in the "Bills to collect" column */
export function BillCard({ group, onPay, onReceipt, onRedeem, onSplitStart, onSplitCancel, onSplitPay }) {
  const { table, orders } = group;
  const total = sum(orders, (o) => o.bill.total);
  const open = sum(orders, (o) => o.bill.open);
  const asked = orders.map((o) => o.billRequestedAt).filter(Boolean).sort()[0];
  const split = orders.map((o) => o.split).find(Boolean) || null;
  const collected = split ? split.parts.reduce((s, p) => s + p.amount, 0) : 0;
  const remaining = Math.max(0, total - collected);
  const isLast = split ? split.parts.length >= split.people - 1 : false;
  const nextShare = split ? (isLast ? remaining : Math.min(remaining, Math.ceil(total / split.people))) : 0;
  const inSplit = split && split.parts.length > 0;
  return (
    <div className={`card bill-card${asked ? " requested" : ""}`}>
      <div className="row">
        <strong>Table {table}</strong>
        <span className="muted">{orders.map((o) => `#${o.id}`).join(", ")}</span>
      </div>
      {asked && <div className="bill-req">Bill requested {timeAgo(asked)}</div>}
      <Lines orders={orders} multi={orders.length > 1} />
      {orders.map((o) => (
        <div key={o.id}>
          {o.customer && (
            <div className="reward-row">
              <span>
                Rewards: {o.customer.phone} • <b>{o.customer.points}</b> pts
              </span>
              <button className="btn ghost" onClick={() => onRedeem(o)}>{o.bill.discount ? "Change points" : "Use points"}</button>
            </div>
          )}
          {o.bill.discount > 0 && (
            <div className="bill-line discount">
              <span>Reward discount{orders.length > 1 ? ` (#${o.id})` : ""}</span>
              <span>− {rs(o.bill.discount)}</span>
            </div>
          )}
        </div>
      ))}
      <div className="row total">
        <strong>Total</strong>
        <strong>{rs(total)}</strong>
      </div>
      {open > 0 && (
        <div className="note">
          {open} order{open > 1 ? "s are" : " is"} still in progress. Payment opens once everything is served.
        </div>
      )}
      {split && (
        <div className="split-box">
          <div className="split-head">
            <strong>Split between {split.people} people</strong>
            <span className="muted">{split.parts.length} of {split.people} paid</span>
          </div>
          {split.parts.map((p, i) => (
            <div className="bill-line" key={i}>
              <span>Share {i + 1} • {p.method}</span>
              <span>{rs(p.amount)}</span>
            </div>
          ))}
          <div className="bill-line split-left">
            <span>Still to collect</span>
            <strong>{rs(remaining)}</strong>
          </div>
          <div className="muted">Next share: {rs(nextShare)}{isLast ? " (the rest of the bill)" : ""}</div>
          <div className="actions">
            <button className="btn primary" disabled={open > 0 || nextShare <= 0} onClick={() => onSplitPay("cash", nextShare)}>Share paid: Cash</button>
            <button className="btn primary" disabled={open > 0 || nextShare <= 0} onClick={() => onSplitPay("card", nextShare)}>Share paid: Card</button>
          </div>
          {!inSplit && <button className="btn ghost" onClick={onSplitCancel}>Cancel split</button>}
        </div>
      )}
      <div className="actions">
        {!inSplit && (
          <>
            <button className="btn primary" disabled={open > 0} onClick={() => onPay("cash")}>Paid: Cash</button>
            <button className="btn primary" disabled={open > 0} onClick={() => onPay("card")}>Paid: Card</button>
          </>
        )}
        {!split && <button className="btn ghost" disabled={open > 0 || total <= 0} onClick={onSplitStart}>Split bill</button>}
        <button className="btn ghost" onClick={onReceipt}>Receipt</button>
      </div>
    </div>
  );
}

/* Printable receipt for one table's bill (opens over the admin page) */
export function Receipt({ orders, onClose }) {
  const first = orders[0];
  const paid = orders.every((o) => o.paid);
  const when = new Date((paid && first.paidAt) || Date.now());
  const st = usePublicSettings();
  const name = st.name || restaurantNameFallback();
  const mm = Number(st.paperWidth) === 58 ? 48 : 72;
  const total = sum(orders, (o) => o.bill.total);
  const discount = sum(orders, (o) => o.bill.discount || 0);

  function print() {
    document.body.classList.add("print-receipt");
    window.print();
    document.body.classList.remove("print-receipt");
  }

  return (
    <div className="receipt-back" onClick={onClose}>
      <div className="receipt-wrap" onClick={(e) => e.stopPropagation()}>
        <div className="receipt" style={{ "--paper": `${mm}mm`, "--screen-w": mm === 48 ? "230px" : "300px" }}>
          {name && <div className="receipt-name">{name}</div>}
          <div className="receipt-center">
            Table {first.table} • {orders.map((o) => `#${o.id}`).join(", ")}
          </div>
          <div className="receipt-center muted">
            {when.toLocaleDateString()} {when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </div>
          <hr />
          <Lines orders={orders} multi={orders.length > 1} />
          <hr />
          {discount > 0 && (
            <>
              <div className="bill-line"><span>Subtotal</span><span>{rs(total + discount)}</span></div>
              <div className="bill-line"><span>Reward discount</span><span>− {rs(discount)}</span></div>
            </>
          )}
          <div className="bill-line receipt-total">
            <span>Total</span>
            <span>{rs(total)}</span>
          </div>
          {paid && first.paymentMethod === "split" && first.split && (
            <>
              <div className="receipt-center">Split between {first.split.people} people</div>
              {first.split.parts.map((p, i) => (
                <div className="bill-line" key={i}>
                  <span>Share {i + 1} ({p.method})</span>
                  <span>{rs(p.amount)}</span>
                </div>
              ))}
            </>
          )}
          <div className="receipt-center">
            {paid ? (first.paymentMethod === "split" ? "Paid in shares" : `Paid by ${first.paymentMethod}`) : "Not paid yet"}
          </div>
          <div className="receipt-center muted">{st.receiptFooter}</div>
        </div>
        <div className="receipt-actions">
          <button className="btn primary" onClick={print}>Print</button>
          <button className="btn ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
