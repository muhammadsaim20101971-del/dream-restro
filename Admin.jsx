import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs, timeAgo, usePolling, useNotifications, useSound } from "./shared.js";
import Tables from "./Tables.jsx";
import TableControl from "./TableControl.jsx";
import Insights from "./Insights.jsx";

import Reports from "./Reports.jsx";
import Feedback from "./Feedback.jsx";
import Customers from "./Customers.jsx";
import Deals from "./Deals.jsx";
import Reservations from "./Reservations.jsx";
import StaffTab from "./StaffTab.jsx";
import SettingsTab from "./SettingsTab.jsx";
import { BillCard, Receipt, groupByTable } from "./Billing.jsx";
import {

  Login,
  AskModal,
  OrderCard,
  NotificationPanel,
  MenuManager,
} from "./components.jsx";

const LEVEL_LABEL = { owner: "Owner", manager: "Manager", cashier: "Cashier", waiter: "Waiter" };

// One "Reports" tab: the daily report, or the trends and forecast
function ReportsTab({ token, onAuthError, canTrends = true }) {
  const [view, setView] = useState("daily");
  return (
    <>
      {canTrends && (
        <div className="chips">
          <button className={`chip ${view === "daily" ? "on" : ""}`} onClick={() => setView("daily")}>Daily report</button>
          <button className={`chip ${view === "trends" ? "on" : ""}`} onClick={() => setView("trends")}>Trends &amp; forecast</button>
        </div>
      )}
      {view === "daily" ? <Reports token={token} onAuthError={onAuthError} /> : <Insights token={token} onAuthError={onAuthError} />}
    </>
  );
}


export default function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem("token_admin"));

  const logout = () => {
    sessionStorage.removeItem("token_admin");
    setToken(null);
  };

  if (!token) {
    return (
      <Login
        role="admin"
        title="Admin Login"
        onLogin={(t) => {
          sessionStorage.setItem("token_admin", t);
          setToken(t);
        }}
      />
    );
  }
  return <AdminBoard token={token} onLogout={logout} />;
}

function AdminBoard({ token, onLogout }) {
  const [orders, setOrders] = useState([]);
  const [calls, setCalls] = useState([]);
  const [tab, setTab] = useState("orders");
  const [modal, setModal] = useState(null); // { kind, order }
  const [showNotifs, setShowNotifs] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState("");
  const [soundOn, toggleSound] = useSound();
  const notifs = useNotifications(token, onLogout, soundOn);
  const [me, setMe] = useState(null); // who is logged in and what they may do
  useEffect(() => {
    api("/me", { token })
      .then(setMe)
      .catch((e) => e.status === 401 && onLogout());
  }, [token]);
  const level = me ? me.level : null;
  const isBoss = level === "owner" || level === "manager";
  const canPay = isBoss || level === "cashier";

  const load = async () => {
    try {
      const [o, c] = await Promise.all([api("/orders", { token }), api("/calls", { token }).catch(() => [])]);
      setOrders(o);
      setCalls(c);
    } catch (e) {
      if (e.status === 401) onLogout();
    }
  };
  usePolling(load, 3000);

  // Small counters for the tabs (things that need attention)
  const [tabInfo, setTabInfo] = useState({ reservations: 0, feedback: 0 });
  usePolling(async () => {
    try {
      const [r, f] = await Promise.all([
        api("/reservations", { token }).catch(() => null),
        api("/feedback", { token }).catch(() => null),
      ]);
      setTabInfo({
        reservations: r ? r.reservations.filter((x) => x.status === "pending").length : 0,
        feedback: f && f.summary ? f.summary.openComplaints || 0 : 0,
      });
    } catch {}
  }, 8000);

  async function pay(group, method) {
    const total = group.orders.reduce((s, o) => s + o.bill.total, 0);
    if (!window.confirm(`Take ${rs(total)} by ${method} from Table ${group.table}?`)) return;
    const r = await act(`/tables/${encodeURIComponent(group.table)}/pay`, { method });
    if (r) setModal({ kind: "receipt", orderIds: group.orders.map((o) => o.id) });
  }

  const askSoldOut = (o) => {
    if (window.confirm(`Ask the customer of Table ${o.table} what to do about the sold-out item(s)? They will see two choices on their phone.`))
      act(`/orders/${o.id}/ask-soldout`, {});
  };
  const removeSoldOut = (o) => {
    if (window.confirm(`Remove the sold-out item(s) from order #${o.id} right now, without asking? The customer will be told and the total will drop.`))
      act(`/orders/${o.id}/remove-soldout`, {});
  };

  // Split a table's bill between several people, each paying their own share
  async function splitStart(group) {
    const v = window.prompt(`How many people share the bill of Table ${group.table}?`, "2");
    if (v === null) return;
    await act(`/tables/${encodeURIComponent(group.table)}/split`, { people: Number(v) });
  }
  const splitCancel = (group) => act(`/tables/${encodeURIComponent(group.table)}/split`, undefined, "DELETE");
  async function splitPay(group, method, amount) {
    if (!window.confirm(`Take ${rs(amount)} by ${method} from Table ${group.table}?`)) return;
    const r = await act(`/tables/${encodeURIComponent(group.table)}/split/pay`, { method });
    if (r && r.settled) setModal({ kind: "receipt", orderIds: group.orders.map((o) => o.id) });
  }

  // Use some of the customer's reward points as a discount on this bill
  async function redeem(o) {
    const per = o.customer.pointValue;
    const maxPts = Math.min(o.customer.points, Math.floor(Math.floor(o.bill.gross / 2) / per));
    const current = o.bill.discount ? Math.ceil(o.bill.discount / per) : 0;
    if (maxPts <= 0 && !current) return setError("This customer has no points to use on this bill yet.");
    const v = window.prompt(
      `${o.customer.phone} has ${o.customer.points} points (1 point = ${rs(per)}).\nHow many points to use on this bill? Up to ${maxPts}. Enter 0 to remove the discount.`,
      String(current || maxPts)
    );
    if (v === null) return;
    await act(`/orders/${o.id}/redeem`, { points: Number(v) });
  }

  // The orders that belong on one receipt: the ones paid together share a paymentId
  const receiptOrders = (m) => {
    if (m.orderIds) return orders.filter((o) => m.orderIds.includes(o.id));
    const o = orders.find((x) => x.id === m.orderId);
    if (!o) return [];
    return o.paymentId ? orders.filter((x) => !x.parentId && x.paymentId === o.paymentId) : [o];
  };

  async function act(path, body, method = "POST") {
    setError("");
    let result = null;
    try {
      result = await api(path, { method, token, body });
    } catch (e) {
      if (e.status === 401) return onLogout();
      setError(e.message);
    }
    await load();
    return result;
  }

  const asc = (a, b) => a.createdAt - b.createdAt;
  const pending = orders.filter((o) => o.status === "pending").sort(asc);
  const inKitchen = orders
    .filter((o) => o.status === "in_kitchen" || o.status === "preparing")
    .sort(asc);
  const ready = orders.filter((o) => o.status === "ready").sort(asc);
  // Main orders that are finished but not paid yet: these are bills the admin still has to collect
  const needsPayment = (o) =>
    !o.parentId && !o.paid && o.bill?.total > 0 && (o.status === "served" || o.status === "cancelled");
  const bills = groupByTable(orders.filter(needsPayment)).sort(
    (a, b) =>
      (b.orders.some((o) => o.billRequestedAt) ? 1 : 0) - (a.orders.some((o) => o.billRequestedAt) ? 1 : 0) ||
      asc(a.orders[0], b.orders[0])
  );
  const done = orders
    .filter((o) => (o.status === "served" || o.status === "cancelled") && !needsPayment(o))
    .slice(0, 30);

  const startOfDay = new Date().setHours(0, 0, 0, 0);
  const today = orders.filter((o) => o.createdAt >= startOfDay && o.status !== "cancelled");
  const revenue = today.reduce((s, o) => s + o.total, 0);
  const collected = orders
    .filter((o) => o.paid && o.paidAt >= startOfDay)
    .reduce((s, o) => s + (o.paidTotal || 0), 0);
  const ordersToday = today.filter((o) => !o.parentId).length; // add-ons are not separate orders
  const what = (o) => (o.parentId ? `add-on #${o.id}` : `order #${o.id}`);

  return (
    <div className="page wide staff admin">
      <div className="topbar">
        <h1>Admin</h1>
        <div className="topbar-actions">
          {me && <span className="who-chip">{me.name === LEVEL_LABEL[me.level] ? me.name : `${me.name} · ${LEVEL_LABEL[me.level] || me.level}`}</span>}
          <button className="btn ghost" onClick={toggleSound}>
            Sound: {soundOn ? "On" : "Off"}
          </button>
          <button className="btn ghost bell" onClick={() => setShowNotifs(true)}>
            Notifications
            {notifs.unread > 0 && <span className="count">{notifs.unread}</span>}
          </button>
          <button className="btn ghost" onClick={onLogout}>Log out</button>
        </div>
      </div>

      {calls.length > 0 && (
        <div className="calls">
          {calls.map((c) => (
            <div className={`call${c.sentAt ? " sent" : ""}`} key={c.id}>
              <div>
                <strong>Table {c.table}</strong> needs: {c.label}
                {c.note && <span className="muted"> ({c.note})</span>}
                <span className="muted"> • asked {timeAgo(c.createdAt)}</span>
                {c.sentAt && <div className="call-status">Waiter sent {timeAgo(c.sentAt)} • on the way</div>}
              </div>
              {c.sentAt ? (
                <button className="btn primary" onClick={() => act(`/calls/${c.id}/done`)}>Done</button>
              ) : (
                <button className="btn primary" onClick={() => act(`/calls/${c.id}/send`)}>Send waiter</button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="stats">
        <div className="stat"><span>{pending.length}</span>Needs review</div>
        <div className="stat"><span>{inKitchen.length}</span>In kitchen</div>
        <div className="stat"><span>{ready.length}</span>Ready to serve</div>
        <div className="stat"><span>{ordersToday}</span>Orders today</div>
        <div className="stat"><span>{rs(revenue)}</span>Sales today</div>
        <div className="stat"><span>{rs(collected)}</span>Collected today</div>
      </div>

      <div className="tabs">
        {[
          ["orders", "Orders", pending.length + ready.length + (canPay ? bills.filter((g) => g.orders.some((o) => o.billRequestedAt)).length : 0) + calls.filter((c) => !c.sentAt).length, true],
          ["menu", "Menu", 0, isBoss],
          ["tables", "Tables & QR", 0, isBoss],
          ["control", "Open tables", 0, !!level],
          ["reports", "Reports", 0, canPay],
          ["feedback", "Feedback", tabInfo.feedback, isBoss],
          ["reservations", "Reservations", tabInfo.reservations, !!level],
          ["deals", "Deals", 0, isBoss],
          ["customers", "Customers", 0, isBoss],
          ["staff", "Staff", 0, isBoss],
          ["settings", "Settings", 0, isBoss],
        ]
          .filter((t) => t[3])
          .map(([key, label, n]) => (
            <button key={key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
              {label}
              {n > 0 && <span className="tab-badge" aria-label={`${n} need attention`}>{n > 99 ? "99+" : n}</span>}
            </button>
          ))}
      </div>

      {error && <div className="error">{error}</div>}

      {!me ? (
        <p className="hint">Loading...</p>
      ) : tab === "menu" && isBoss ? (
        <MenuManager token={token} onAuthError={onLogout} />
      ) : tab === "tables" && isBoss ? (
        <Tables />
      ) : tab === "staff" && isBoss ? (
        <StaffTab token={token} level={level} onAuthError={onLogout} />
      ) : tab === "settings" && isBoss ? (
        <SettingsTab token={token} onAuthError={onLogout} />
      ) : tab === "control" ? (
        <TableControl token={token} onAuthError={onLogout} />
      ) : tab === "reports" ? (
        <ReportsTab token={token} onAuthError={onLogout} canTrends={isBoss} />
      ) : tab === "feedback" && isBoss ? (
        <Feedback token={token} onAuthError={onLogout} />
      ) : tab === "reservations" ? (
        <Reservations token={token} onAuthError={onLogout} />
      ) : tab === "deals" && isBoss ? (
        <Deals token={token} onAuthError={onLogout} />
      ) : tab === "customers" && isBoss ? (
        <Customers token={token} onAuthError={onLogout} />
      ) : (
        <>
          <div className="board">
            <Column kind="pending" title="Needs review" count={pending.length}>
              {pending.map((o) => (
                <OrderCard key={o.id} order={o} onAskSoldOut={() => askSoldOut(o)} onRemoveSoldOut={() => removeSoldOut(o)}>
                  <button className="btn primary" onClick={() => setModal({ kind: "send", order: o })}>
                    Send to kitchen
                  </button>
                  <button className="btn danger" onClick={() => setModal({ kind: "reject", order: o })}>
                    Reject
                  </button>
                </OrderCard>
              ))}
            </Column>

            <Column kind="kitchen" title="In kitchen" count={inKitchen.length}>
              {inKitchen.map((o) => (
                <OrderCard key={o.id} order={o} onAskSoldOut={() => askSoldOut(o)} onRemoveSoldOut={() => removeSoldOut(o)}>
                  <button className="btn danger" onClick={() => setModal({ kind: "reject", order: o })}>
                    Cancel order
                  </button>
                </OrderCard>
              ))}
            </Column>

            <Column kind="ready" title="Ready to serve" count={ready.length}>
              {ready.map((o) => (
                <OrderCard key={o.id} order={o} onAskSoldOut={() => askSoldOut(o)} onRemoveSoldOut={() => removeSoldOut(o)}>
                  <button className="btn primary" onClick={() => act(`/orders/${o.id}/serve`)}>
                    Mark served
                  </button>
                </OrderCard>
              ))}
            </Column>

            {canPay && (
            <Column kind="bills" title="Bills to collect" count={bills.length}>
              {bills.map((g) => (
                <BillCard
                  key={g.table}
                  group={g}
                  onPay={(method) => pay(g, method)}
                  onRedeem={redeem}
                  onSplitStart={() => splitStart(g)}
                  onSplitCancel={() => splitCancel(g)}
                  onSplitPay={(method, amount) => splitPay(g, method, amount)}
                  onReceipt={() => setModal({ kind: "receipt", orderIds: g.orders.map((o) => o.id) })}
                />
              ))}
            </Column>
            )}
          </div>

          <label className="hint check">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />{" "}
            Show completed and cancelled orders
          </label>
          {showDone && (
            <div className="board">
              {done.length === 0 && <p>No completed orders yet.</p>}
              {done.map((o) => (
                <OrderCard key={o.id} order={o} onAskSoldOut={() => askSoldOut(o)} onRemoveSoldOut={() => removeSoldOut(o)}>
                  {o.paid && (
                    <button className="btn ghost" onClick={() => setModal({ kind: "receipt", orderId: o.id })}>
                      Receipt
                    </button>
                  )}
                </OrderCard>
              ))}
            </div>
          )}
        </>
      )}

      {modal?.kind === "send" && (
        <AskModal
          title={`Send Table ${modal.order.table} ${modal.order.parentId ? "add-on" : "order"} to the kitchen`}
          label="Note for the kitchen (optional)"
          presets={["Rush order", "Serve all items together", "Customer has an allergy"]}
          required={false}
          confirmText="Send to kitchen"
          onClose={() => setModal(null)}
          onSubmit={(text) => {
            act(`/orders/${modal.order.id}/send-to-kitchen`, { note: text });
            setModal(null);
          }}
        />
      )}
      {modal?.kind === "reject" && (
        <AskModal
          title={`Cancel ${what(modal.order)} (Table ${modal.order.table})`}
          label="Reason (shown to the customer)"
          presets={["Item unavailable", "Customer request", "Duplicate order", "Kitchen is closed"]}
          confirmText={modal.order.parentId ? "Cancel add-on" : "Cancel order"}
          danger
          onClose={() => setModal(null)}
          onSubmit={(text) => {
            act(`/orders/${modal.order.id}/reject`, { reason: text });
            setModal(null);
          }}
        />
      )}

      {modal?.kind === "receipt" && receiptOrders(modal).length > 0 && (
        <Receipt orders={receiptOrders(modal)} onClose={() => setModal(null)} />
      )}

      {showNotifs && (
        <NotificationPanel
          items={notifs.items}
          onMarkRead={notifs.markAllRead}
          onClose={() => setShowNotifs(false)}
        />
      )}
    </div>
  );
}

function Column({ kind, title, count, children }) {
  return (
    <div className={`col c-${kind}`}>
      <h2>
        {title} <span className="count">{count}</span>
      </h2>
      {count === 0 && <p className="hint">Nothing here.</p>}
      {children}
    </div>
  );
}
