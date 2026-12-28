import React, { useMemo, useState } from "react";
import { qrMatrix } from "./qr.js";

const KEY = "qrSettings";
const isLocal = (url) => /^(https?:\/\/)?(localhost|127\.|0\.0\.0\.0)/i.test(url.trim());

function load() {
  const fallback = { name: "", base: window.location.origin, from: 1, to: 10 };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(KEY)) };
  } catch {
    return fallback;
  }
}

export function QrSvg({ text, size = 200 }) {
  const rows = useMemo(() => qrMatrix(text), [text]);
  const n = rows.length;
  const q = 4; // quiet zone, in modules
  const path = [];
  rows.forEach((row, y) =>
    row.forEach((dark, x) => dark && path.push(`M${x + q} ${y + q}h1v1h-1z`))
  );
  return (
    <svg
      viewBox={`0 0 ${n + q * 2} ${n + q * 2}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      role="img"
      aria-label={text}
    >
      <rect width="100%" height="100%" fill="#fff" />
      <path d={path.join("")} fill="#000" />
    </svg>
  );
}

export default function Tables() {
  const [s, setS] = useState(load);
  const update = (patch) => {
    const next = { ...s, ...patch };
    setS(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage can be blocked; the page still works */
    }
  };

  const base = s.base.trim().replace(/\/+$/, "");
  const from = Math.max(1, Math.min(999, parseInt(s.from, 10) || 1));
  const to = Math.max(from, Math.min(from + 99, parseInt(s.to, 10) || from));
  const tables = Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
  const linkFor = (t) => `${base}/?table=${encodeURIComponent(t)}`;

  function download(t) {
    const svgEl = document.getElementById(`qr-${t}`)?.querySelector("svg");
    if (!svgEl) return;
    const xml = new XMLSerializer().serializeToString(svgEl);
    const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `table-${t}-qr.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="tables-tab">
      <div className="qr-controls">
        <h2>Table QR codes</h2>
        <p className="hint">
          Print these and place one on each table. Customers scan the code with their phone camera and
          the menu opens for that table.
        </p>
        <div className="qr-form">
          <label>
            Restaurant name (printed on each card)
            <input value={s.name} maxLength={40} onChange={(e) => update({ name: e.target.value })} placeholder="e.g. Spice Garden" />
          </label>
          <label>
            Website address
            <input value={s.base} onChange={(e) => update({ base: e.target.value })} placeholder="https://your-restaurant.com" />
          </label>
          <label>
            First table
            <input type="number" min="1" max="999" value={s.from} onChange={(e) => update({ from: e.target.value })} />
          </label>
          <label>
            Last table
            <input type="number" min="1" max="999" value={s.to} onChange={(e) => update({ to: e.target.value })} />
          </label>
        </div>
        {isLocal(base) && (
          <div className="banner warn">
            This address only works on this computer. A customer's phone cannot open "localhost". Before
            printing, use your live website address. To test with your own phone now, use this computer's
            network address instead (for example http://192.168.1.5:5173) and keep the phone on the same Wi-Fi.
          </div>
        )}
        <div className="qr-actions">
          <button className="btn primary" onClick={() => window.print()}>Print all ({tables.length})</button>
          {tables.length === 100 && <span className="muted">Showing 100 tables at most at a time.</span>}
        </div>
      </div>

      <div className="qr-sheet">
        {tables.map((t) => (
          <div className="qr-card" key={t} id={`qr-${t}`}>
            {s.name && <div className="qr-name">{s.name}</div>}
            <QrSvg text={linkFor(t)} />
            <div className="qr-table">Table {t}</div>
            <div className="qr-scan">Scan to view the menu and order</div>
            <div className="qr-url">{linkFor(t)}</div>
            <button className="btn ghost qr-dl" onClick={() => download(t)}>Download</button>
          </div>
        ))}
      </div>
    </div>
  );
}
