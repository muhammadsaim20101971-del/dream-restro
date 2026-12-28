import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs, timeAgo } from "./shared.js";

/* Admin: the Customers tab (loyalty members, collected from the phone numbers on orders) */
export default function Customers({ token, onAuthError }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");

  const load = async () => {
    try {
      setData(await api("/customers", { token }));
      setError("");
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message || "Could not load customers.");
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);

  if (!data) return <p className="hint">{error || "Loading..."}</p>;

  const list = data.customers.filter((c) => c.phone.includes(q.replace(/\D/g, "")));
  const totalPoints = data.customers.reduce((s, c) => s + c.points, 0);

  return (
    <div>
      <div className="stats">
        <div className="stat"><span>{data.customers.length}</span>Members</div>
        <div className="stat"><span>{data.customers.filter((c) => c.visits > 1).length}</span>Returning</div>
        <div className="stat"><span>{totalPoints}</span>Points outstanding</div>
        <div className="stat"><span>{rs(totalPoints * data.pointValue)}</span>Value of points</div>
      </div>
      <p className="hint">
        Customers earn 1 point for every {rs(data.earnPer)} they pay. 1 point = {rs(data.pointValue)} off a later bill (up to half of it).
        To use points, open the customer's bill in the Orders tab and press "Use points" after confirming their phone number.
      </p>
      <input className="input" placeholder="Search by phone number" value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <div className="error">{error}</div>}
      {list.length === 0 ? (
        <p className="hint">{data.customers.length === 0 ? "No members yet. Customers join by entering their phone number when they order." : "No customer matches."}</p>
      ) : (
        <div className="cust-list">
          <div className="cust-row head">
            <span>Phone</span><span>Visits</span><span>Spent</span><span>Points</span><span>Last visit</span>
          </div>
          {list.map((c) => (
            <div className="cust-row" key={c.phone}>
              <strong>{c.phone}</strong>
              <span>{c.visits}</span>
              <span>{rs(c.totalSpent)}</span>
              <span><b>{c.points}</b></span>
              <span className="muted">{c.lastVisit ? timeAgo(c.lastVisit) : "never paid"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
