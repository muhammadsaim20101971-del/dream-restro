import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs } from "./shared.js";

const DAY = 24 * 3600 * 1000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const toInput = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fromInput = (v) => {
  const [y, m, d] = v.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
};
const hourLabel = (h) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? "am" : "pm"}`;

function presetRange(key) {
  const today = startOfDay(new Date());
  if (key === "yesterday") return { from: today - DAY, to: today };
  if (key === "week") return { from: today - 6 * DAY, to: today + DAY };
  return { from: today, to: today + DAY };
}

export default function Reports({ token, onAuthError }) {
  const [preset, setPreset] = useState("today");
  const [range, setRange] = useState(presetRange("today"));
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const q = new URLSearchParams({
          from: String(range.from),
          to: String(range.to),
          tz: String(new Date().getTimezoneOffset()),
        });
        const d = await api(`/reports?${q}`, { token });
        if (live) {
          setData(d);
          setError("");
        }
      } catch (e) {
        if (e.status === 401) return onAuthError();
        if (live) setError(e.message || "Could not load the report.");
      }
    };
    load();
    const t = setInterval(load, 15000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [range, token]);

  const pick = (key) => {
    setPreset(key);
    setRange(presetRange(key));
  };
  const pickDate = (v) => {
    if (!v) return;
    setPreset("date");
    const from = fromInput(v);
    setRange({ from, to: from + DAY });
  };

  function downloadCsv() {
    const rows = [["Time", "Table", "Orders", "Method", "Amount"]];
    data.payments.forEach((p) =>
      rows.push([new Date(p.at).toLocaleString(), p.table, p.orderIds.map((i) => "#" + i).join(" "), p.method, p.amount])
    );
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `payments-${toInput(range.from)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const maxHour = data ? Math.max(1, ...data.byHour) : 1;
  const maxQty = data && data.topItems.length ? data.topItems[0].qty : 1;
  const firstHour = data ? Math.max(0, data.byHour.findIndex((n) => n > 0)) : 0;
  const lastHour = data ? Math.max(firstHour, 23 - [...data.byHour].reverse().findIndex((n) => n > 0)) : 23;
  // Show at least 8 hours so a single busy hour does not become one giant bar
  const startHour = Math.max(0, Math.min(firstHour, 24 - Math.max(8, lastHour - firstHour + 1)));
  const endHour = Math.min(23, Math.max(lastHour, startHour + 7));
  const hours = data && data.byHour.some((n) => n > 0) ? data.byHour.map((n, h) => ({ n, h })).slice(startHour, endHour + 1) : [];

  return (
    <div className="reports">
      <div className="rep-filters">
        {[["today", "Today"], ["yesterday", "Yesterday"], ["week", "Last 7 days"]].map(([k, label]) => (
          <button key={k} className={`chip ${preset === k ? "on" : ""}`} onClick={() => pick(k)}>{label}</button>
        ))}
        <input
          type="date"
          className={preset === "date" ? "on" : ""}
          value={toInput(range.from)}
          max={toInput(Date.now())}
          onChange={(e) => pickDate(e.target.value)}
        />
      </div>

      {error && <div className="error">{error}</div>}
      {!data && !error && <p className="hint">Loading report...</p>}

      {data && (
        <>
          <div className="stats">
            <div className="stat"><span>{rs(data.sales)}</span>Total sales</div>
            <div className="stat"><span>{rs(data.collected.total)}</span>Collected ({data.collected.bills} bills)</div>
            <div className="stat"><span>{rs(data.unpaid)}</span>Not paid yet</div>
            <div className="stat"><span>{data.orders}</span>Orders{data.addons > 0 ? ` (+${data.addons} add-ons)` : ""}</div>
            <div className="stat"><span>{data.cancelled}</span>Cancelled</div>
            <div className="stat"><span>{rs(data.avgBill)}</span>Average bill</div>
            <div className="stat">
              <span>{data.rating.average === null ? "–" : `${data.rating.average} ★`}</span>Avg rating ({data.rating.count})
            </div>
            <div className="stat">
              <span>{data.avgKitchenMinutes === null ? "–" : `${data.avgKitchenMinutes} min`}</span>Avg kitchen time
            </div>
          </div>

          <div className="rep-grid">
            <section className="rep-box">
              <h3>Cash and card</h3>
              {data.collected.total === 0 ? (
                <p className="hint">No payments yet.</p>
              ) : (
                <>
                  <div className="split">
                    <div style={{ width: `${(data.collected.cash / data.collected.total) * 100}%` }} className="cash" />
                    <div style={{ width: `${(data.collected.card / data.collected.total) * 100}%` }} className="card-pay" />
                  </div>
                  <div className="bill-line"><span><i className="swatch cash" /> Cash</span><strong>{rs(data.collected.cash)}</strong></div>
                  <div className="bill-line"><span><i className="swatch card-pay" /> Card</span><strong>{rs(data.collected.card)}</strong></div>
                </>
              )}
            </section>

            <section className="rep-box">
              <h3>Busy hours (orders)</h3>
              {hours.length === 0 ? (
                <p className="hint">No orders in this period.</p>
              ) : (
                <div className="hours">
                  {hours.map(({ n, h }) => (
                    <div className="hour" key={h} title={`${hourLabel(h)}: ${n} orders`}>
                      <span className="hn">{n || ""}</span>
                      <div className="hbar" style={{ height: `${(n / maxHour) * 100}%` }} />
                      <span className="hl">{hourLabel(h)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <section className="rep-box">
            <h3>Best sellers</h3>
            {data.topItems.length === 0 && <p className="hint">Nothing sold in this period.</p>}
            {data.topItems.map((i) => (
              <div className="top-row" key={i.name}>
                <div className="top-name">{i.name}</div>
                <div className="top-bar"><div style={{ width: `${(i.qty / maxQty) * 100}%` }} /></div>
                <div className="top-qty">{i.qty} sold</div>
                <div className="top-rev">{rs(i.revenue)}</div>
              </div>
            ))}
          </section>

          <section className="rep-box">
            <div className="row flat">
              <h3>Payments</h3>
              {data.payments.length > 0 && <button className="btn ghost" onClick={downloadCsv}>Download CSV</button>}
            </div>
            {data.payments.length === 0 && <p className="hint">No payments in this period.</p>}
            {data.payments.map((p, i) => (
              <div className="pay-row" key={i}>
                <span className="muted">{new Date(p.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                <span>Table {p.table} <span className="muted">{p.orderIds.length > 1 ? "Orders" : "Order"} {p.orderIds.map((id) => `#${id}`).join(", ")}</span></span>
                <span className={`method pay-${p.method}`}>{p.method === "split" ? "split bill" : p.method}</span>
                <strong>{rs(p.amount)}</strong>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
