import React, { useState } from "react";
import { api } from "./api.js";
import { rs, usePolling, useNotifications, useSound } from "./shared.js";
import {
  Login,
  AskModal,
  OrderCard,
  NotificationPanel,
  MenuAvailability,
} from "./components.jsx";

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
  const [tab, setTab] = useState("orders");
  const [modal, setModal] = useState(null); // { kind, order }
  const [showNotifs, setShowNotifs] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState("");
  const [soundOn, toggleSound] = useSound();
  const notifs = useNotifications(token, onLogout, soundOn);

  const load = async () => {
    try {
      setOrders(await api("/orders", { token }));
    } catch (e) {
      if (e.status === 401) onLogout();
    }
  };
  usePolling(load, 3000);

  async function act(path, body) {
    setError("");
    try {
      await api(path, { method: "POST", token, body });
    } catch (e) {
      if (e.status === 401) return onLogout();
      setError(e.message);
    }
    await load();
  }

  const asc = (a, b) => a.createdAt - b.createdAt;
  const pending = orders.filter((o) => o.status === "pending").sort(asc);
  const inKitchen = orders
    .filter((o) => o.status === "in_kitchen" || o.status === "preparing")
    .sort(asc);
  const ready = orders.filter((o) => o.status === "ready").sort(asc);
  const done = orders.filter((o) => o.status === "served" || o.status === "cancelled").slice(0, 30);

  const startOfDay = new Date().setHours(0, 0, 0, 0);
  const today = orders.filter((o) => o.createdAt >= startOfDay && o.status !== "cancelled");
  const revenue = today.reduce((s, o) => s + o.total, 0);

  return (
    <div className="page wide">
      <div className="topbar">
        <h1>Admin</h1>
        <div className="topbar-actions">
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

      <div className="stats">
        <div className="stat"><span>{pending.length}</span>Needs review</div>
        <div className="stat"><span>{inKitchen.length}</span>In kitchen</div>
        <div className="stat"><span>{ready.length}</span>Ready to serve</div>
        <div className="stat"><span>{today.length}</span>Orders today</div>
        <div className="stat"><span>{rs(revenue)}</span>Sales today</div>
      </div>

      <div className="tabs">
        <button className={tab === "orders" ? "on" : ""} onClick={() => setTab("orders")}>Orders</button>
        <button className={tab === "menu" ? "on" : ""} onClick={() => setTab("menu")}>Menu availability</button>
      </div>

      {error && <div className="error">{error}</div>}

      {tab === "menu" ? (
        <MenuAvailability token={token} onAuthError={onLogout} />
      ) : (
        <>
          <div className="board">
            <Column title="Needs review" count={pending.length}>
              {pending.map((o) => (
                <OrderCard key={o.id} order={o}>
                  <button className="btn primary" onClick={() => setModal({ kind: "send", order: o })}>
                    Send to kitchen
                  </button>
                  <button className="btn danger" onClick={() => setModal({ kind: "reject", order: o })}>
                    Reject
                  </button>
                </OrderCard>
              ))}
            </Column>

            <Column title="In kitchen" count={inKitchen.length}>
              {inKitchen.map((o) => (
                <OrderCard key={o.id} order={o}>
                  <button className="btn danger" onClick={() => setModal({ kind: "reject", order: o })}>
                    Cancel order
                  </button>
                </OrderCard>
              ))}
            </Column>

            <Column title="Ready to serve" count={ready.length}>
              {ready.map((o) => (
                <OrderCard key={o.id} order={o}>
                  <button className="btn primary" onClick={() => act(`/orders/${o.id}/serve`)}>
                    Mark served
                  </button>
                </OrderCard>
              ))}
            </Column>
          </div>

          <label className="hint check">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />{" "}
            Show completed and cancelled orders
          </label>
          {showDone && (
            <div className="board">
              {done.length === 0 && <p>No completed orders yet.</p>}
              {done.map((o) => (
                <OrderCard key={o.id} order={o} />
              ))}
            </div>
          )}
        </>
      )}

      {modal?.kind === "send" && (
        <AskModal
          title={`Send Table ${modal.order.table} order to the kitchen`}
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
          title={`Cancel order #${modal.order.id} (Table ${modal.order.table})`}
          label="Reason (shown to the customer)"
          presets={["Item unavailable", "Customer request", "Duplicate order", "Kitchen is closed"]}
          confirmText="Cancel order"
          danger
          onClose={() => setModal(null)}
          onSubmit={(text) => {
            act(`/orders/${modal.order.id}/reject`, { reason: text });
            setModal(null);
          }}
        />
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

function Column({ title, count, children }) {
  return (
    <div className="col">
      <h2>
        {title} <span className="count">{count}</span>
      </h2>
      {count === 0 && <p className="hint">Nothing here.</p>}
      {children}
    </div>
  );
}