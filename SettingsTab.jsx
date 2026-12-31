import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { loadPublicSettings } from "./settings.js";
import { printHtml } from "./print.js";

// Restaurant name, receipt printing and the "only order from inside the restaurant" rule
export default function SettingsTab({ token, onAuthError }) {
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    api("/settings", { token })
      .then(setF)
      .catch((e) => (e.status === 401 ? onAuthError() : setError(e.message)));
  }, []);

  if (!f) return <p className="hint">{error || "Loading..."}</p>;
  const set = (k, v) => {
    setF({ ...f, [k]: v });
    setMsg("");
  };

  function useMyLocation() {
    setError("");
    if (!navigator.geolocation) return setError("This device cannot share its location.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setF((x) => ({ ...x, geoLat: Number(p.coords.latitude.toFixed(6)), geoLng: Number(p.coords.longitude.toFixed(6)), acc: Math.round(p.coords.accuracy) }));
        setMsg("");
        setLocating(false);
      },
      () => {
        setError("Could not get the location. Please allow location access in your browser.");
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }

  async function save() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const body = { restaurantName: f.restaurantName, receiptFooter: f.receiptFooter, paperWidth: Number(f.paperWidth), geoRadius: Number(f.geoRadius) };
      if (f.geoLat !== null && f.geoLng !== null) {
        body.geoLat = f.geoLat;
        body.geoLng = f.geoLng;
      }
      body.geoEnabled = !!f.geoEnabled;
      await api("/settings", { method: "POST", token, body });
      await loadPublicSettings(true);
      setMsg("Saved.");
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message);
    }
    setBusy(false);
  }

  function testPrint() {
    const w = Number(f.paperWidth);
    printHtml(
      `<div class="big">${f.restaurantName || "Your restaurant"}</div>
       <div class="c">Test receipt - ${w} mm paper</div><hr/>
       <div class="row"><span>1 x Sample dish</span><span>Rs. 500</span></div>
       <div class="row"><span>2 x Sample drink</span><span>Rs. 300</span></div><hr/>
       <div class="row tot"><span>Total</span><span>Rs. 800</span></div><hr/>
       <div class="c">${f.receiptFooter || ""}</div>`,
      w
    );
  }

  const hasLoc = f.geoLat !== null && f.geoLng !== null;
  return (
    <div className="settings-tab">
      <div className="card plain set-card">
        <h3>Restaurant</h3>
        <label className="fld">
          <span>Restaurant name</span>
          <input className="input" value={f.restaurantName} maxLength={60} placeholder="Shown on the menu header and receipts" onChange={(e) => set("restaurantName", e.target.value)} />
        </label>
        <label className="fld">
          <span>Message at the bottom of the receipt</span>
          <input className="input" value={f.receiptFooter} maxLength={120} onChange={(e) => set("receiptFooter", e.target.value)} />
        </label>
      </div>

      <div className="card plain set-card">
        <h3>Printing</h3>
        <div className="fld">
          <span>Receipt printer paper</span>
          <div className="chips">
            {[58, 80].map((w) => (
              <button key={w} className={`chip ${Number(f.paperWidth) === w ? "on" : ""}`} onClick={() => set("paperWidth", w)}>
                {w} mm
              </button>
            ))}
            <button className="btn ghost" onClick={testPrint}>Print a test receipt</button>
          </div>
          <p className="hint">Used for kitchen tickets and customer bills. Most small thermal printers are 80 mm; the narrow ones are 58 mm.</p>
        </div>
      </div>

      <div className="card plain set-card">
        <h3>Order only from inside the restaurant</h3>
        <p className="hint">
          When this is on, a customer's phone must be near the restaurant to place an order. This stops people from ordering with a
          saved QR code from home. Open this page on a phone or computer <b>inside the restaurant</b> and press the button below.
        </p>
        <div className="chips">
          <button className="btn ghost" onClick={useMyLocation} disabled={locating}>
            {locating ? "Finding location..." : "Use my current location"}
          </button>
          {hasLoc && (
            <span className="muted">
              Saved spot: {f.geoLat}, {f.geoLng}
              {f.acc ? ` (accuracy about ${f.acc} m)` : ""}
            </span>
          )}
        </div>
        <label className="fld">
          <span>Allowed distance (metres)</span>
          <input className="input narrow" type="number" min="20" max="5000" value={f.geoRadius} onChange={(e) => set("geoRadius", e.target.value)} />
          <p className="hint">150 m is a good start. Phones indoors can be off by 20 to 50 m, so very small values may turn real customers away.</p>
        </label>
        <label className="check">
          <input type="checkbox" checked={!!f.geoEnabled} onChange={(e) => set("geoEnabled", e.target.checked)} /> Turn this rule on
        </label>
      </div>

      {error && <div className="error">{error}</div>}
      {msg && <div className="banner ok">{msg}</div>}
      <button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving..." : "Save settings"}</button>
    </div>
  );
}
