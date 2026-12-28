import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs } from "./shared.js";

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourLabel = (h) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? "am" : "pm"}`;

// "+12%" / "-8%" against the period before; null when there is nothing to compare with
function Change({ now, before }) {
  if (!before) return <span className="ins-change flat">No earlier data</span>;
  const pct = Math.round(((now - before) / before) * 100);
  const cls = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  return <span className={`ins-change ${cls}`}>{pct > 0 ? "▲" : pct < 0 ? "▼" : "•"} {Math.abs(pct)}% vs. before</span>;
}

export default function Insights({ token, onAuthError }) {
  const [period, setPeriod] = useState(30);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setData(null);
    api(`/insights?period=${period}&tz=${new Date().getTimezoneOffset()}`, { token })
      .then((d) => live && (setData(d), setError("")))
      .catch((e) => (e.status === 401 ? onAuthError() : live && setError(e.message || "Could not load insights.")));
    return () => {
      live = false;
    };
  }, [period, token]);

  if (error) return <div className="error">{error}</div>;
  if (!data) return <p className="hint">Loading...</p>;

  const { now, before, weekdays, top, slow, neverSold, forecast } = data;
  const maxSales = Math.max(1, ...weekdays.map((w) => w.sales));
  const best = weekdays.reduce((a, b) => (b.sales > a.sales ? b : a), weekdays[0]);
  const quiet = weekdays.filter((w) => w.days > 0).reduce((a, b) => (b.sales < a.sales ? b : a), weekdays[0]);
  const hasData = now.orders > 0;

  return (
    <div className="insights">
      <div className="ins-head">
        <h2>Insights</h2>
        <div className="chips ins-chips">
          <button className={`chip ${period === 7 ? "on" : ""}`} onClick={() => setPeriod(7)}>Last 7 days</button>
          <button className={`chip ${period === 30 ? "on" : ""}`} onClick={() => setPeriod(30)}>Last 30 days</button>
        </div>
      </div>

      <div className="ins-cards">
        <div className="card plain ins-card">
          <span className="ins-label">Sales</span>
          <strong>{rs(now.sales)}</strong>
          <Change now={now.sales} before={before.sales} />
        </div>
        <div className="card plain ins-card">
          <span className="ins-label">Orders (tables served)</span>
          <strong>{now.orders}</strong>
          <Change now={now.orders} before={before.orders} />
        </div>
        <div className="card plain ins-card">
          <span className="ins-label">Average bill</span>
          <strong>{rs(now.avgBill)}</strong>
          <Change now={now.avgBill} before={before.avgBill} />
        </div>
        <div className="card plain ins-card">
          <span className="ins-label">Customers with a phone number</span>
          <strong>{data.knownCustomers}</strong>
          <span className="ins-change flat">Joined rewards by phone</span>
        </div>
      </div>

      {!hasData && <p className="hint">No orders in this period yet. Insights fill in as orders come in.</p>}

      {forecast && (
        <div className="card plain ins-forecast">
          <h3>Tomorrow ({WEEKDAY[forecast.weekday]}) — expected</h3>
          <p>
            About <strong>{rs(forecast.sales)}</strong> in sales and <strong>{forecast.orders}</strong> orders
            {forecast.peakHour !== null && <>, busiest around <strong>{hourLabel(forecast.peakHour)}</strong></>}.
          </p>
          {forecast.items.length > 0 && (
            <>
              <p className="muted">Get ready for roughly (a guide for preparing stock):</p>
              <div className="ins-prep">
                {forecast.items.map((i) => (
                  <span key={i.name}>{i.qty} × {i.name}</span>
                ))}
              </div>
            </>
          )}
          <p className="muted">
            Based on the last {forecast.basedOnDays} {WEEKDAY[forecast.weekday]}{forecast.basedOnDays > 1 ? "s" : ""}.
            {forecast.basedOnDays < 3 && " Only a little history so far, so treat this as a rough guess."}
          </p>
        </div>
      )}

      <div className="card plain">
        <h3>Which days are busy? (average per day)</h3>
        {weekdays.map((w) => (
          <div className="ins-bar" key={w.day}>
            <span className="ins-day">{WEEKDAY[w.day].slice(0, 3)}</span>
            <div className="ins-track">
              <div className={`ins-fill ${hasData && w.day === best.day ? "best" : ""}`} style={{ width: `${(w.sales / maxSales) * 100}%` }} />
            </div>
            <span className="ins-val">{rs(w.sales)} • {w.orders} {w.orders === 1 ? "order" : "orders"}</span>
          </div>
        ))}
        {hasData && best.sales > 0 && (
          <p className="muted">
            Busiest: <strong>{WEEKDAY[best.day]}</strong>. Quietest: <strong>{WEEKDAY[quiet.day]}</strong>.
          </p>
        )}
      </div>

      <div className="ins-two">
        <div className="card plain">
          <h3>Top sellers</h3>
          {top.length === 0 ? <p className="hint">Nothing sold yet.</p> : top.map((i) => (
            <div className="ins-row" key={i.name}><span>{i.name}</span><strong>{i.qty} sold</strong></div>
          ))}
        </div>
        <div className="card plain">
          <h3>Slow items</h3>
          {slow.length === 0 ? <p className="hint">Nothing to show yet.</p> : slow.map((i) => (
            <div className="ins-row" key={i.name}><span>{i.name}</span><strong>{i.qty} sold</strong></div>
          ))}
          <p className="muted">The lowest sellers that still sold at least once.</p>
        </div>
      </div>

      <div className="card plain">
        <h3>Never sold in this period ({neverSold.length})</h3>
        {neverSold.length === 0 ? (
          <p className="hint">Every item on your menu has sold at least once. 👍</p>
        ) : (
          <>
            <div className="ins-prep">
              {neverSold.map((i) => (
                <span key={i.name}>{i.name}{i.available ? "" : " (sold out)"}</span>
              ))}
            </div>
            <p className="muted">Think about a deal, a better photo, or removing these from the menu.</p>
          </>
        )}
      </div>
    </div>
  );
}
