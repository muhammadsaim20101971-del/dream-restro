import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { usePolling, useNotifications, useSound } from "./shared.js";
import {
  Login,
  AskModal,
  EtaModal,
  OrderCard,
  NotificationPanel,
  MenuAvailability,
} from "./components.jsx";

export default function Kitchen() {
  const [token, setToken] = useState(() => sessionStorage.getItem("token_kitchen"));

  const logout = () => {
    sessionStorage.removeItem("token_kitchen");
    setToken(null);
  };

  if (!token) {
    return (
      <Login
        role="kitchen"
        title="Kitchen Login"
        onLogin={(t) => {
          sessionStorage.setItem("token_kitchen", t);
          setToken(t);
        }}
      />
    );
  }
  return <KitchenBoard token={token} onLogout={logout} />;
}

function KitchenBoard({ token, onLogout }) {
  const [orders, setOrders] = useState([]);
  const [me, setMe] = useState(null);
  useEffect(() => {
    api("/me", { token }).then(setMe).catch((e) => e.status === 401 && onLogout());
  }, [token]);
  const [tab, setTab] = useState("tickets");
  const [modal, setModal] = useState(null); // { kind, order }
  const [showNotifs, setShowNotifs] = useState(false);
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

  const askSoldOut = (o) => {
    if (window.confirm(`Ask the customer of Table ${o.table} what to do about the sold-out item(s)? They will see two choices on their phone.`))
      act(`/orders/${o.id}/ask-soldout`, {});
  };
  const removeSoldOut = (o) => {
    if (window.confirm(`Remove the sold-out item(s) from order #${o.id} right now, without asking? The customer will be told and the total will drop.`))
      act(`/orders/${o.id}/remove-soldout`, {});
  };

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

  const queue = orders
    .filter((o) => o.status === "in_kitchen")
    .sort((a, b) => a.sentToKitchenAt - b.sentToKitchenAt);
  const preparing = orders
    .filter((o) => o.status === "preparing")
    .sort((a, b) => a.etaAt - b.etaAt);
  const ready = orders.filter((o) => o.status === "ready");

  const issueButton = (o) => (
    <button className="btn ghost" onClick={() => setModal({ kind: "issue", order: o })}>
      Report issue
    </button>
  );

  return (
    <div className="page wide staff kitchen">
      <div className="topbar">
        <h1>Kitchen</h1>
        <div className="topbar-actions">
          {me && me.name !== "Kitchen" && <span className="who-chip">{me.name}</span>}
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

      <div className="tabs">
        <button className={tab === "tickets" ? "on" : ""} onClick={() => setTab("tickets")}>Tickets</button>
        <button className={tab === "menu" ? "on" : ""} onClick={() => setTab("menu")}>Menu availability</button>
      </div>

      {error && <div className="error">{error}</div>}

      {tab === "menu" ? (
        <MenuAvailability token={token} onAuthError={onLogout} />
      ) : (
        <div className="board">
          <Column kind="pending" title="New tickets" count={queue.length}>
            {queue.map((o) => (
              <OrderCard key={o.id} order={o} showTotal={false} onAskSoldOut={() => askSoldOut(o)} onRemoveSoldOut={() => removeSoldOut(o)}>
                <button className="btn primary" onClick={() => setModal({ kind: "accept", order: o })}>
                  Accept and set time
                </button>
                {issueButton(o)}
              </OrderCard>
            ))}
          </Column>

          <Column kind="kitchen" title="Preparing" count={preparing.length}>
            {preparing.map((o) => (
              <OrderCard key={o.id} order={o} showTotal={false} onAskSoldOut={() => askSoldOut(o)} onRemoveSoldOut={() => removeSoldOut(o)}>
                <button className="btn primary" onClick={() => act(`/orders/${o.id}/ready`)}>
                  Mark ready
                </button>
                <button className="btn ghost" onClick={() => setModal({ kind: "delay", order: o })}>
                  Add delay
                </button>
                {issueButton(o)}
              </OrderCard>
            ))}
          </Column>

          <Column kind="ready" title="Ready for service" count={ready.length}>
            {ready.map((o) => (
              <OrderCard key={o.id} order={o} showTotal={false} />
            ))}
          </Column>
        </div>
      )}

      {modal?.kind === "accept" && (
        <EtaModal
          title={`Table ${modal.order.table}: how long will it take?`}
          confirmText="Accept order"
          presets={modal.order.parentId ? [5, 10, 15, 20] : [10, 15, 20, 30, 45]}
          onClose={() => setModal(null)}
          onSubmit={({ minutes }) => {
            act(`/orders/${modal.order.id}/accept`, { minutes });
            setModal(null);
          }}
        />
      )}
      {modal?.kind === "delay" && (
        <EtaModal
          title={`Table ${modal.order.table}: add extra time`}
          confirmText="Add delay"
          presets={[5, 10, 15]}
          askReason
          reasonPresets={["Kitchen is busy", "Waiting on an ingredient", "Item being remade"]}
          onClose={() => setModal(null)}
          onSubmit={({ minutes, reason }) => {
            act(`/orders/${modal.order.id}/delay`, { extraMinutes: minutes, reason });
            setModal(null);
          }}
        />
      )}
      {modal?.kind === "issue" && (
        <AskModal
          title={`Report an issue: Table ${modal.order.table}`}
          label="Message to the admin"
          presets={["Item is out of stock", "Equipment problem", "Need clarification on the order"]}
          confirmText="Send to admin"
          onClose={() => setModal(null)}
          onSubmit={(text) => {
            act(`/orders/${modal.order.id}/issue`, { message: text });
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
