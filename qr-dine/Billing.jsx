import React from "react";
import { rs, timeAgo } from "./shared.js";

const restaurantName = () => {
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
          {g.items.map((i) => (
            <div className="bill-line" key={i.id}>
              <span>{i.qty} × {i.name}</span>
              <span>{rs(i.price * i.qty)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  ));
}

/* One card per table in the "Bills to collect" column */
export function BillCard({ group, onPay, onReceipt }) {
  const { table, orders } = group;
  const total = sum(orders, (o) => o.bill.total);
  const open = sum(orders, (o) => o.bill.open);
  const asked = orders.map((o) => o.billRequestedAt).filter(Boolean).sort()[0];
  return (
    <div className={`card bill-card${asked ? " requested" : ""}`}>
      <div className="row">
        <strong>Table {table}</strong>
        <span className="muted">{orders.map((o) => `#${o.id}`).join(", ")}</span>
      </div>
      {asked && <div className="bill-req">Bill requested {timeAgo(asked)}</div>}
      <Lines orders={orders} multi={orders.length > 1} />
      <div className="row total">
        <strong>Total</strong>
        <strong>{rs(total)}</strong>
      </div>
      {open > 0 && (
        <div className="note">
          {open} order{open > 1 ? "s are" : " is"} still in progress. Payment opens once everything is served.
        </div>
      )}
      <div className="actions">
        <button className="btn primary" disabled={open > 0} onClick={() => onPay("cash")}>Paid: Cash</button>
        <button className="btn primary" disabled={open > 0} onClick={() => onPay("card")}>Paid: Card</button>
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
  const name = restaurantName();
  const total = sum(orders, (o) => o.bill.total);

  function print() {
    document.body.classList.add("print-receipt");
    window.print();
    document.body.classList.remove("print-receipt");
  }

  return (
    <div className="receipt-back" onClick={onClose}>
      <div className="receipt-wrap" onClick={(e) => e.stopPropagation()}>
        <div className="receipt">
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
          <div className="bill-line receipt-total">
            <span>Total</span>
            <span>{rs(total)}</span>
          </div>
          <div className="receipt-center">{paid ? `Paid by ${first.paymentMethod}` : "Not paid yet"}</div>
          <div className="receipt-center muted">Thank you for dining with us!</div>
        </div>
        <div className="receipt-actions">
          <button className="btn primary" onClick={print}>Print</button>
          <button className="btn ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
