import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import { rs, usePolling, timeAgo, CUSTOMER_STATUS, STEPS } from "./shared.js";
import { menuImage, dealImage } from "./menuImage.js";
import { Stars } from "./Feedback.jsx";
import { usePublicSettings, loadPublicSettings, getPosition } from "./settings.js";
import { useFavs } from "./favs.js";
import { ItemName } from "./ItemLine.jsx";

const TABLE_RE = /^[A-Za-z0-9-]{1,10}$/;
// Shown in the big header of the menu. Set VITE_RESTAURANT_NAME in the frontend .env to use your own name.
const RESTAURANT =
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_RESTAURANT_NAME) || "Welcome";

// The dark header at the top of every customer screen
function Hero({ title, table, sub, children }) {
  return (
    <div className="hero">
      <span className="hero-table">Table {table}</span>
      <h1>{title}</h1>
      {sub && <p>{sub}</p>}
      {children}
    </div>
  );
}
// When the restaurant only accepts orders from inside, the phone's position is sent with the order
async function locationIfNeeded() {
  const st = await loadPublicSettings(true);
  return st.geo && st.geo.enabled ? getPosition() : undefined;
}

// While an order is in one of these states the customer can still add items to it
const ADDABLE = ["pending", "in_kitchen", "preparing", "ready"];
const DONE = ["served", "cancelled"];

// Each table remembers its own order, so several tables can be open at once in different tabs
const storeKey = (table) => `activeOrder:${table}`;
const readActive = (table) => {
  try {
    return JSON.parse(localStorage.getItem(storeKey(table)));
  } catch {
    return null;
  }
};

/* ---------- Pieces used by both "new order" and "add more items" ---------- */

function useDeals() {
  const [deals, setDeals] = useState([]);
  const [ready, setReady] = useState(false);
  usePolling(
    () =>
      api("/deals")
        .then((d) => {
          setDeals(Array.isArray(d) ? d : []);
          setReady(true);
        })
        .catch(() => {}),
    10000
  );
  return { deals, dealsReady: ready };
}

const dealKey = (id) => `deal:${id}`;
const isDealKey = (k) => typeof k === "string" && k.startsWith("deal:");

function useMenu() {
  const [menu, setMenu] = useState([]);
  // "loading" -> "ok" once the menu arrives; "error" only if it has never loaded
  const [menuState, setMenuState] = useState("loading");
  usePolling(
    () =>
      api("/menu")
        .then((m) => {
          setMenu(m);
          setMenuState("ok");
        })
        .catch(() => setMenuState((s) => (s === "ok" ? "ok" : "error"))),
    10000
  );
  return { menu, menuState };
}

// Is this table open for ordering? (only matters when the restaurant makes staff open tables)
function useTableOpen(table) {
  const [open, setOpen] = useState(true);
  usePolling(() => api(`/tables/${encodeURIComponent(table)}/state`).then((s) => setOpen(!!s.open)).catch(() => {}), 6000);
  return open;
}

// A cart line is one item with one set of choices. The same burger with and without cheese are two lines.
const lineKey = (itemId, options, note) => `${itemId}|${[...options].sort().join(",")}|${note}`;

function useCart(menu, deals = []) {
  const [raw, setRaw] = useState([]); // [{ key, itemId, qty, options: [choiceId], note }]
  const [note, setNote] = useState("");

  // Work out names and prices from the live menu (so a price change never leaves a stale total)
  const lines = raw.map((l) => {
    if (isDealKey(l.itemId)) {
      const d = deals.find((x) => dealKey(x.id) === l.itemId);
      const item = d ? { id: l.itemId, name: d.name, price: d.price, available: d.available, optionGroups: [] } : null;
      return { ...l, item, unit: d ? d.price : 0, chosenNames: d ? d.items.map((x) => `${x.qty} × ${x.name}`) : [] };
    }
    const item = menu.find((m) => m.id === l.itemId) || null;
    const chosen = item
      ? (item.optionGroups || []).flatMap((g) => g.choices.filter((c) => l.options.includes(c.id)))
      : [];
    const unit = item ? item.price + chosen.reduce((s, c) => s + c.price, 0) : 0;
    return { ...l, item, unit, chosenNames: chosen.map((c) => c.name) };
  });
  const total = lines.reduce((s, l) => s + l.unit * l.qty, 0);
  const blocked = lines.some((l) => !l.item || !l.item.available);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const qtyOf = (itemId) => raw.filter((l) => l.itemId === itemId).reduce((s, l) => s + l.qty, 0);

  const add = (itemId, options = [], lineNote = "", qty = 1) =>
    setRaw((cur) => {
      const key = lineKey(itemId, options, lineNote);
      const found = cur.find((l) => l.key === key);
      if (found) return cur.map((l) => (l.key === key ? { ...l, qty: Math.min(20, l.qty + qty) } : l));
      return [...cur, { key, itemId, qty: Math.min(20, qty), options, note: lineNote }];
    });
  const changeLine = (key, d) =>
    setRaw((cur) => cur.map((l) => (l.key === key ? { ...l, qty: Math.min(20, l.qty + d) } : l)).filter((l) => l.qty > 0));
  const clear = () => {
    setRaw([]);
    setNote("");
  };
  const payload = raw.map((l) =>
    isDealKey(l.itemId)
      ? { dealId: Number(l.itemId.slice(5)), qty: l.qty, note: l.note }
      : { id: l.itemId, qty: l.qty, options: l.options, note: l.note }
  );
  return { lines, note, setNote, total, blocked, count, qtyOf, add, changeLine, clear, payload };
}

/* Combo offers: a row of cards the customer can swipe through */
function DealsSection({ deals, c, onOpen }) {
  const list = deals.filter((d) => d.active);
  if (list.length === 0) return null;
  return (
    <section id="cat-deals" data-cat="deals">
      <h2>Deals</h2>
      <div className="deal-rail">
        {list.map((d) => {
          const key = dealKey(d.id);
          const qty = c.qtyOf(key);
          const count = d.items.reduce((n, x) => n + x.qty, 0);
          return (
            <article
              className={`deal-card ${d.available ? "" : "soldout"}`}
              key={d.id}
              role="button"
              tabIndex={0}
              onClick={() => d.available && onOpen(d)}
              onKeyDown={(e) => e.key === "Enter" && d.available && onOpen(d)}
            >
              <div className="deal-photo">
                {dealImage(d) ? <img loading="lazy" src={dealImage(d)} alt="" /> : <div className="deal-ph"><strong>{count}</strong><span>items</span></div>}
                {d.available && d.saving > 0 && <span className="deal-badge">Save {rs(d.saving)}</span>}
              </div>
              <div className="deal-info">
                <div className="name">{d.name}</div>
                <div className="desc">{d.description || `${count} items included`}</div>
                <div className="deal-foot">
                  <div className="price">
                    {d.available ? rs(d.price) : "Unavailable"}
                    {d.available && d.saving > 0 && <s className="was">{rs(d.regular)}</s>}
                  </div>
                  {d.available && (
                    <div className="qty" onClick={(e) => e.stopPropagation()}>
                      {qty > 0 ? (
                        <>
                          <button aria-label="Remove one" onClick={() => c.changeLine(lineKey(key, [], ""), -1)}>−</button>
                          <span>{qty}</span>
                          <button aria-label="Add one more" onClick={() => c.add(key)}>+</button>
                        </>
                      ) : (
                        <button className="add-pill" onClick={() => c.add(key)}>Add</button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/* Details of a deal: what is inside and what the customer saves */
function DealSheet({ deal, onAdd, onClose }) {
  const [qty, setQty] = useState(1);
  return (
    <div className="drawer-back" onClick={onClose}>
      <div className="sheet tall" role="dialog" aria-label={deal.name} onClick={(e) => e.stopPropagation()}>
        <button className="sheet-close" aria-label="Close" onClick={onClose}>✕</button>
        {dealImage(deal) && <img className="sheet-photo" src={dealImage(deal)} alt="" />}
        <div className="sheet-body">
        <div>
          <h3>{deal.name}</h3>
          {deal.description && <p className="sheet-desc">{deal.description}</p>}
        </div>
        <div className="opt-block">
          <div className="opt-name">What is included</div>
          <ul className="inc-list">
            {deal.items.map((x) => (
              <li key={x.menuId}>
                <span className="inc-qty">{x.qty}×</span>
                <span>{x.name}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="sheet-price">
          <strong>{rs(deal.price)}</strong>
          {deal.saving > 0 && (
            <>
              <s>{rs(deal.regular)}</s>
              <span className="custom-tag save-tag">You save {rs(deal.saving)}</span>
            </>
          )}
        </div>
        <div className="sheet-actions">
          <div className="qty big">
            <button aria-label="Fewer" onClick={() => setQty((q) => Math.max(1, q - 1))}>−</button>
            <span>{qty}</span>
            <button aria-label="More" onClick={() => setQty((q) => Math.min(20, q + 1))}>+</button>
          </div>
          <button className="btn primary block" onClick={() => onAdd(qty)}>Add to order • {rs(deal.price * qty)}</button>
        </div>
        </div>
      </div>
    </div>
  );
}

function MenuList({ menu, menuState, c, onCustomize, deals = [] }) {
  const categories = useMemo(() => [...new Set(menu.map((m) => m.category))], [menu]);
  const hasDeals = deals.some((d) => d.active);
  const favs = useFavs();
  const favItems = menu.filter((m) => favs.has(m.id) && m.available);
  const [activeCat, setActiveCat] = useState("");
  const [dealOpen, setDealOpen] = useState(null); // the deal whose details are shown
  const navRef = useRef(null);
  const lockUntil = useRef(0); // after a tap on the bar, ignore scroll tracking until the scroll settles
  const catId = (cat) => `cat-${categories.indexOf(cat)}`;

  // Highlight the category that is on screen while the customer scrolls
  useEffect(() => {
    const els = [...document.querySelectorAll("[data-cat]")];
    if (!els.length || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (Date.now() < lockUntil.current) return;
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActiveCat(top.target.dataset.cat);
      },
      { rootMargin: "-80px 0px -70% 0px" }
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [categories.length, hasDeals, menuState, favItems.length]);

  // Keep the highlighted category button visible in the bar
  useEffect(() => {
    const nav = navRef.current;
    const btn = nav && nav.querySelector(".on");
    if (btn) nav.scrollTo({ left: btn.offsetLeft - nav.clientWidth / 2 + btn.clientWidth / 2, behavior: "smooth" });
  }, [activeCat]);

  const jump = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    setActiveCat(el.dataset.cat);
    lockUntil.current = Date.now() + 900;
    const calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  };

  const dish = (m) => {
              const custom = (m.optionGroups || []).length > 0;
              const qty = c.qtyOf(m.id);
              return (
                <div
                  className={`row dish ${m.available ? "" : "soldout"}`}
                  key={m.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => m.available && onCustomize(m)}
                  onKeyDown={(e) => e.key === "Enter" && m.available && onCustomize(m)}
                >
                  <button
                    className={`heart ${favs.has(m.id) ? "on" : ""}`}
                    aria-label={favs.has(m.id) ? `Remove ${m.name} from favourites` : `Add ${m.name} to favourites`}
                    aria-pressed={favs.has(m.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      favs.toggle(m.id);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    ♥
                  </button>
                  <div className="dish-body">
                    <div className="name">{m.name}</div>
                    {m.description && <div className="desc">{m.description}</div>}
                    <div className="price">
                      {m.available ? rs(m.price) : "Sold out"}
                      {m.available && custom && <span className="custom-tag">Customizable</span>}
                      {m.available && m.stock != null && m.stock <= 5 && (
                        <span className="custom-tag low-tag">Only {m.stock} left</span>
                      )}
                    </div>
                  </div>
                  <div className={`dish-media ${menuImage(m) ? "has-img" : ""}`} data-initial={(m.name || "?").trim().charAt(0).toUpperCase()}>
                    {menuImage(m) && <img loading="lazy" src={menuImage(m)} alt="" />}
                    {m.available && (
                      <div className="qty" onClick={(e) => e.stopPropagation()}>
                        {qty > 0 && !custom ? (
                          <>
                            <button aria-label="Remove one" onClick={() => c.changeLine(lineKey(m.id, [], ""), -1)}>−</button>
                            <span>{qty}</span>
                            <button aria-label="Add one more" disabled={m.stock != null && qty >= m.stock} onClick={() => c.add(m.id)}>+</button>
                          </>
                        ) : (
                          <>
                            {qty > 0 && <span className="in-cart">{qty} in cart</span>}
                            <button className="add-pill" disabled={m.stock != null && qty >= m.stock} onClick={() => (custom ? onCustomize(m) : c.add(m.id))}>Add</button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
};

  return (
    <>
      {menuState === "ok" && (categories.length > 1 || hasDeals || favItems.length > 0) && (
        <nav className="catnav" ref={navRef} aria-label="Menu categories">
          {favItems.length > 0 && (
            <button className={activeCat === "favs" ? "on" : ""} onClick={() => jump("cat-favs")}>♥ Favourites</button>
          )}
          {hasDeals && (
            <button className={activeCat === "deals" ? "on" : ""} onClick={() => jump("cat-deals")}>Deals</button>
          )}
          {categories.map((cat) => (
            <button key={cat} className={activeCat === String(categories.indexOf(cat)) ? "on" : ""} onClick={() => jump(catId(cat))}>
              {cat}
            </button>
          ))}
        </nav>
      )}
      {menuState === "ok" && favItems.length > 0 && (
        <section id="cat-favs" data-cat="favs">
          <h2>Your favourites</h2>
          {favItems.map((m) => dish(m))}
        </section>
      )}
      {menuState === "ok" && <DealsSection deals={deals} c={c} onOpen={setDealOpen} />}
      {menuState === "loading" && <p className="hint">Loading the menu...</p>}
      {menuState === "error" && (
        <div className="banner danger">
          We could not load the menu. Please try again in a moment, or ask a member of staff.
        </div>
      )}
      {menuState === "ok" && menu.length === 0 && (
        <p className="hint">The menu is empty right now. Please ask a member of staff.</p>
      )}

      {categories.map((cat) => (
        <section key={cat} id={catId(cat)} data-cat={String(categories.indexOf(cat))}>
          <h2>{cat}</h2>
          {menu.filter((m) => m.category === cat).map((m) => dish(m))}
        </section>
      ))}
      {dealOpen && (
        <DealSheet
          deal={dealOpen}
          onClose={() => setDealOpen(null)}
          onAdd={(qty) => {
            c.add(dealKey(dealOpen.id), [], "", qty);
            setDealOpen(null);
          }}
        />
      )}
    </>
  );
}

/* Item details: photo, description, options, a note and the quantity, then "Add to order" */
function CustomizeSheet({ item, onAdd, onClose }) {
  const groups = item.optionGroups || [];
  // Required "choose one" groups start with their first choice selected, so there is one tap less
  const [picked, setPicked] = useState(() =>
    Object.fromEntries(groups.map((g) => [g.id, g.required && !g.multi ? [g.choices[0].id] : []]))
  );
  const [note, setNote] = useState("");
  const [qty, setQty] = useState(1);
  const maxQty = item.stock != null ? Math.max(1, Math.min(20, item.stock)) : 20;

  const toggle = (g, cid) =>
    setPicked((p) => {
      const cur = p[g.id];
      if (!g.multi) return { ...p, [g.id]: cur.includes(cid) && !g.required ? [] : [cid] };
      return { ...p, [g.id]: cur.includes(cid) ? cur.filter((x) => x !== cid) : [...cur, cid] };
    });
  const missing = groups.filter((g) => g.required && picked[g.id].length === 0);
  const ids = groups.flatMap((g) => picked[g.id]);
  const unit =
    item.price + groups.flatMap((g) => g.choices.filter((c) => picked[g.id].includes(c.id))).reduce((s, c) => s + c.price, 0);

  return (
    <div className="drawer-back" onClick={onClose}>
      <div className="sheet tall" role="dialog" aria-label={item.name} onClick={(e) => e.stopPropagation()}>
        <button className="sheet-close" aria-label="Close" onClick={onClose}>✕</button>
        {menuImage(item) && <img className="sheet-photo" src={menuImage(item)} alt="" />}
        <div className="sheet-body">
        <div>
          <h3>{item.name}</h3>
          {item.description && <p className="sheet-desc">{item.description}</p>}
          <div className="sheet-price"><strong>{rs(item.price)}</strong></div>
        </div>
        {groups.map((g) => (
          <div className="opt-block" key={g.id}>
            <div className="opt-name">
              {g.name} <span className="muted">{g.required ? "Required" : "Optional"}{g.multi ? " • choose any" : " • choose one"}</span>
            </div>
            {g.choices.map((c) => (
              <label className="opt-pick" key={c.id}>
                <input
                  type={g.multi ? "checkbox" : "radio"}
                  name={g.id}
                  checked={picked[g.id].includes(c.id)}
                  onChange={() => toggle(g, c.id)}
                  onClick={() => !g.multi && picked[g.id].includes(c.id) && !g.required && toggle(g, c.id)}
                />
                <span>{c.name}</span>
                <span className="muted">{c.price > 0 ? `+${rs(c.price)}` : ""}</span>
              </label>
            ))}
          </div>
        ))}
        <input
          className="call-note"
          placeholder="Special request (e.g. no onions)"
          maxLength={80}
          value={note}
          spellCheck={false}
          data-gramm="false"
          onChange={(e) => setNote(e.target.value)}
        />
        {missing.length > 0 && <div className="error">Please choose {missing.map((g) => g.name).join(", ")}.</div>}
        <div className="sheet-actions">
          <div className="qty big">
            <button aria-label="Fewer" onClick={() => setQty((q) => Math.max(1, q - 1))}>−</button>
            <span>{qty}</span>
            <button aria-label="More" disabled={qty >= maxQty} onClick={() => setQty((q) => Math.min(maxQty, q + 1))}>+</button>
          </div>
          <button className="btn primary block" disabled={missing.length > 0} onClick={() => onAdd(ids, note.trim(), qty)}>
            Add to order • {rs(unit * qty)}
          </button>
        </div>
        </div>
      </div>
    </div>
  );
}

function CartBar({ c, sending, error, placeholder, label, onSubmit, phone, onPhone, closed }) {
  const [open, setOpen] = useState(false);
  if (c.lines.length === 0) {
    // phones show nothing; wide screens keep the cart panel in place
    return (
      <aside className="cart cart-empty">
        <div className="cart-empty-title">Your cart is empty</div>
        <p>Tap <strong>Add</strong> on any dish and it will show up here.</p>
      </aside>
    );
  }
  return (
    <div className="cart">
      <button className="cart-toggle" onClick={() => setOpen((o) => !o)}>
        <span>{c.count} item{c.count > 1 ? "s" : ""} • {rs(c.total)}</span>
        <span>{open ? "Hide order" : "View order"}</span>
      </button>
      {(
        <div className={`cart-lines ${open ? "open" : ""}`}>
          {c.lines.map((l) => (
            <div className="cart-line" key={l.key}>
              <div>
                <div>{l.item ? l.item.name : "Item no longer available"}</div>
                {(l.chosenNames.length > 0 || l.note) && (
                  <div className="opts">{[...l.chosenNames, ...(l.note ? [`Note: ${l.note}`] : [])].join(" • ")}</div>
                )}
              </div>
              <div className="qty">
                <button onClick={() => c.changeLine(l.key, -1)}>−</button>
                <span>{l.qty}</span>
                <button disabled={!l.item || !l.item.available} onClick={() => c.changeLine(l.key, 1)}>+</button>
              </div>
              <div className="cart-price">{rs(l.unit * l.qty)}</div>
            </div>
          ))}
        </div>
      )}
      <textarea
        placeholder={placeholder}
        value={c.note}
        maxLength={300}
        spellCheck={false}
        data-gramm="false"
        data-gramm_editor="false"
        data-enable-grammarly="false"
        onChange={(e) => c.setNote(e.target.value)}
      />
      {onPhone && (
        <input
          className="phone-input"
          type="tel"
          inputMode="numeric"
          placeholder="Phone for reward points (optional)"
          value={phone}
          maxLength={20}
          onChange={(e) => onPhone(e.target.value)}
        />
      )}
      {c.blocked && <div className="error">Some items in your cart are sold out or no longer available. Please remove them.</div>}
      {error && <div className="error">{error}</div>}
      {closed && <div className="error">This table is not open yet. Please ask a member of staff to open it, then you can order.</div>}
      <button className="btn primary block" disabled={sending || c.blocked || closed} onClick={onSubmit}>
        {sending ? "Sending..." : `${label} • ${rs(c.total)}`}
      </button>
    </div>
  );
}

/* ---------- Call a waiter ---------- */

const CALL_OPTIONS = [
  ["water", "Water"],
  ["cleaning", "Clean the table"],
  ["help", "I need help"],
  ["other", "Something else"],
];

function CallWaiter({ table }) {
  const [call, setCall] = useState(null); // the open request for this table, if any
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  usePolling(() => api(`/tables/${encodeURIComponent(table)}/call`).then((c) => setCall(c && c.id ? c : null)).catch(() => {}), 5000);

  async function send() {
    setSending(true);
    setError("");
    try {
      setCall(await api(`/tables/${encodeURIComponent(table)}/call`, { method: "POST", body: { reason, note } }));
      setOpen(false);
      setReason("");
      setNote("");
    } catch (e) {
      setError(e.message || "Could not call the waiter, please try again.");
    }
    setSending(false);
  }

  return (
    <>
      {call ? (
        <div className="banner info callbar">
          {call.sentAt
            ? `A waiter is on the way to your table (${call.label}).`
            : `Your request has been received (${call.label}). A waiter will be sent shortly.`}
        </div>
      ) : (
        <div className="callbar">
          <button className="btn ghost" onClick={() => setOpen(true)}>Call waiter</button>
        </div>
      )}
      {open && (
        <div className="drawer-back" onClick={() => setOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3>How can we help?</h3>
            <div className="reasons">
              {CALL_OPTIONS.map(([k, label]) => (
                <button key={k} className={`chip ${reason === k ? "on" : ""}`} onClick={() => setReason(k)}>
                  {label}
                </button>
              ))}
            </div>
            {reason === "other" && (
              <input
                className="call-note"
                placeholder="Tell us what you need (optional)"
                maxLength={100}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
            {error && <div className="error">{error}</div>}
            <button className="btn primary block" disabled={!reason || sending} onClick={send}>
              {sending ? "Sending..." : "Call waiter"}
            </button>
            <button className="btn ghost block" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- New order ---------- */

export default function Customer() {
  const table = new URLSearchParams(window.location.search).get("table");

  const { menu, menuState } = useMenu();
  const { deals, dealsReady } = useDeals();
  const c = useCart(menu, deals);
  const [custom, setCustom] = useState(null); // the item whose options are being chosen
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [active, setActive] = useState(() => readActive(table));
  const [phone, setPhone] = useState(() => {
    try {
      return localStorage.getItem("rewardPhone") || "";
    } catch {
      return "";
    }
  });
  const [reorder, setReorder] = useState(null); // lines of a previous order waiting for the menu to load
  const [reorderNote, setReorderNote] = useState("");
  const tableOpen = useTableOpen(table && TABLE_RE.test(table) ? table : "0");
  const settings = usePublicSettings();

  // "Order the same again": put the old lines back in the cart, skipping what is no longer on the menu
  useEffect(() => {
    if (!reorder || menu.length === 0) return;
    if (reorder.some((l) => l.dealId) && !dealsReady) return;
    let skipped = 0;
    reorder.forEach((l) => {
      if (l.dealId) {
        const d = deals.find((x) => x.id === l.dealId && x.available);
        if (d) c.add(dealKey(d.id), [], l.note || "", l.qty);
        else skipped++;
        return;
      }
      const item = menu.find((m) => m.id === l.id && m.available);
      if (!item) return void skipped++;
      const ids = [];
      for (const o of l.options || []) {
        const choice = (item.optionGroups || []).find((g) => g.name === o.group)?.choices.find((x) => x.name === o.name);
        if (choice) ids.push(choice.id);
        else {
          skipped++;
          return;
        }
      }
      c.add(item.id, ids, l.note || "", l.qty);
    });
    setReorderNote(skipped ? `${skipped} item${skipped > 1 ? "s were" : " was"} no longer available and left out.` : "");
    setReorder(null);
  }, [reorder, menu, deals, dealsReady]);

  async function placeOrder() {
    setSending(true);
    setError("");
    try {
      const geo = await locationIfNeeded();
      const order = await api("/orders", {
        method: "POST",
        body: {
          table,
          note: c.note,
          items: c.payload,
          phone: phone.trim() || undefined,
          geo,
        },
      });
      try {
        if (phone.trim()) localStorage.setItem("rewardPhone", phone.trim());
      } catch {
        /* ignore */
      }
      const saved = { id: order.id, key: order.key };
      try {
        localStorage.setItem(storeKey(table), JSON.stringify(saved));
      } catch {
        /* storage blocked: the order still works until the page is closed */
      }
      setActive(saved);
      c.clear();
    } catch (e) {
      setError(e.message || "Could not place the order, please try again.");
    }
    setSending(false);
  }

  function startNew(items) {
    if (Array.isArray(items)) setReorder(items);
    try {
      localStorage.removeItem(storeKey(table));
    } catch {
      /* ignore */
    }
    setActive(null);
  }

  if (!table || !TABLE_RE.test(table)) {
    return (
      <div className="page cust">
        <h1>QR Dine</h1>
        <p>Please scan the QR code on your table.</p>
        <p className="hint">To test, open <code>/?table=5</code>.</p>
      </div>
    );
  }

  if (active) return <OrderStatus key={active.id} table={table} active={active} onNew={startNew} />;

  return (
    <div className="page cust menu">
      <Hero title={settings.name || RESTAURANT} table={table} sub="Pick what you like and send it to the kitchen. We will bring it to your table.">
        <CallWaiter table={table} />
      </Hero>
      {!tableOpen && (
        <div className="banner warn">
          <strong>This table is not open yet.</strong> You can look at the menu now. Please ask a member of staff to open your table before you order.
        </div>
      )}

      {reorderNote && <div className="banner info">{reorderNote}</div>}
      <div className="teasers">
        <div className="reward-teaser">⭐ Earn reward points: add your phone number when you place your order.</div>
        <a className="reserve-teaser" href="/reserve">📅 Planning to visit again? Book a table</a>
      </div>
      <MenuList menu={menu} menuState={menuState} c={c} onCustomize={setCustom} deals={deals} />
      {custom && (
        <CustomizeSheet
          item={custom}
          onClose={() => setCustom(null)}
          onAdd={(ids, note, qty) => {
            c.add(custom.id, ids, note, qty);
            setCustom(null);
          }}
        />
      )}

      <CartBar
        c={c}
        sending={sending}
        error={error}
        placeholder="Any special instructions? (e.g. less spicy)"
        label="Place order"
        onSubmit={placeOrder}
        phone={phone}
        onPhone={setPhone}
        closed={!tableOpen}
      />
    </div>
  );
}

/* ---------- Add more items to an order that is already placed ---------- */

function AddMore({ order, orderKey, onDone, onBack }) {
  const { menu, menuState } = useMenu();
  const { deals, dealsReady } = useDeals();
  const c = useCart(menu, deals);
  const [custom, setCustom] = useState(null); // the item whose options are being chosen
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setSending(true);
    setError("");
    try {
      const geo = await locationIfNeeded();
      await api(`/orders/${order.id}/addons`, {
        method: "POST",
        body: {
          key: orderKey,
          note: c.note,
          items: c.payload,
          geo,
        },
      });
      onDone();
      return;
    } catch (e) {
      setError(e.message || "Could not send your request, please try again.");
    }
    setSending(false);
  }

  return (
    <div className="page cust menu">
      <Hero title="Add more items" table={order.table}>
        <CallWaiter table={order.table} />
      </Hero>
      <button className="btn ghost back-btn" onClick={onBack}>← Back to order #{order.id}</button>
      <p className="hint">
        These items are sent to the kitchen as a separate add-on to order #{order.id}. To change or remove
        something you already ordered, please ask a member of staff.
      </p>

      <MenuList menu={menu} menuState={menuState} c={c} onCustomize={setCustom} deals={deals} />
      {custom && (
        <CustomizeSheet
          item={custom}
          onClose={() => setCustom(null)}
          onAdd={(ids, note, qty) => {
            c.add(custom.id, ids, note, qty);
            setCustom(null);
          }}
        />
      )}

      <CartBar
        c={c}
        sending={sending}
        error={error}
        placeholder="Anything we should know? (e.g. extra sauce on the side)"
        label="Send add-on"
        onSubmit={send}
      />
    </div>
  );
}

/* ---------- Order page (status, add-ons, bill) ---------- */

function AddonCard({ addon }) {
  return (
    <div className={`addon-card ${addon.status}`}>
      <div className="row flat">
        <strong>Add-on #{addon.id}</strong>
        <span className={`status ${addon.status}`}>{CUSTOMER_STATUS[addon.status]}</span>
      </div>
      {addon.items.map((i, idx) => (
        <div className="addon-line" key={idx}>
          <ItemName i={i} />
          <span>{rs(i.price * i.qty)}</span>
        </div>
      ))}
      {addon.note && <div className="muted">Your note: {addon.note}</div>}
      {addon.status === "preparing" && (
        <div className={addon.overdue ? "late-text" : "muted"}>
          {addon.overdue ? "Taking a little longer than expected." : `Ready in about ${addon.minutesLeft} min.`}
        </div>
      )}
      {addon.status === "cancelled" && <div className="late-text">{addon.cancelReason || "Cancelled"}</div>}
    </div>
  );
}

/* ---------- Rating and reporting a problem ---------- */

function RateMeal({ order, orderKey, onDone }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setSending(true);
    setError("");
    try {
      await api(`/orders/${order.id}/feedback`, { method: "POST", body: { key: orderKey, rating, comment } });
      onDone();
    } catch (e) {
      setError(e.message || "Could not send your feedback, please try again.");
    }
    setSending(false);
  }

  if (order.feedback) {
    return (
      <div className="banner ok">
        <strong>Thank you for your feedback!</strong>
        <div><Stars value={order.feedback.rating} size={22} /></div>
      </div>
    );
  }
  return (
    <div className="rate-box">
      <strong>How was your meal?</strong>
      <div className="rate-stars">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} className={n <= rating ? "on" : ""} aria-label={`${n} star${n > 1 ? "s" : ""}`} onClick={() => setRating(n)}>★</button>
        ))}
      </div>
      {rating > 0 && (
        <>
          <textarea
            placeholder={rating <= 2 ? "We are sorry. What went wrong?" : "Anything you would like to tell us? (optional)"}
            value={comment}
            maxLength={500}
            spellCheck={false}
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            onChange={(e) => setComment(e.target.value)}
          />
          {error && <div className="error">{error}</div>}
          <button className="btn primary block" disabled={sending} onClick={send}>
            {sending ? "Sending..." : "Send feedback"}
          </button>
        </>
      )}
    </div>
  );
}

const PROBLEMS = ["The food is cold", "Wrong item", "Missing item", "Waiting too long"];

function ReportProblem({ order, orderKey, onDone }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setSending(true);
    setError("");
    try {
      await api(`/orders/${order.id}/complaints`, { method: "POST", body: { key: orderKey, text } });
      setOpen(false);
      setText("");
      onDone();
    } catch (e) {
      setError(e.message || "Could not send your report, please try again.");
    }
    setSending(false);
  }

  return (
    <div className="problem-box">
      {(order.complaints || []).map((c) => (
        <div className={`complaint-line ${c.resolved ? "done" : ""}`} key={c.id}>
          <div><strong>{c.resolved ? "Resolved" : "We are looking into it"}:</strong> {c.text}</div>
          {c.reply && <div className="muted">Staff: {c.reply}</div>}
        </div>
      ))}
      {!open ? (
        <button className="btn ghost block" onClick={() => setOpen(true)}>Something wrong? Report a problem</button>
      ) : (
        <div className="problem-form">
          <div className="reasons">
            {PROBLEMS.map((p) => (
              <button key={p} className="chip" onClick={() => setText(p)}>{p}</button>
            ))}
          </div>
          <textarea
            placeholder="Tell us what went wrong"
            value={text}
            maxLength={300}
            spellCheck={false}
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            onChange={(e) => setText(e.target.value)}
          />
          {error && <div className="error">{error}</div>}
          <button className="btn primary block" disabled={sending || !text.trim()} onClick={send}>
            {sending ? "Sending..." : "Send to staff"}
          </button>
          <button className="btn ghost block" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

/* A sold-out item in an order: tell the customer, and let them choose when staff ask */
function SoldOutChoice({ part, orderKey, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const gone = part.items.filter((i) => i.soldOut);
  const names = [...new Set(gone.map((i) => i.name))].join(", ");
  const newTotal = part.total - gone.reduce((s, i) => s + i.price * i.qty, 0);

  async function choose(choice) {
    if (choice === "cancel" && !window.confirm("Cancel this whole order?")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/orders/${part.id}/soldout-decision`, { method: "POST", body: { key: orderKey, choice } });
      await onDone();
    } catch (e) {
      setError(e.message || "Something went wrong. Please try again.");
    }
    setBusy(false);
  }

  if (!part.soldOutAsk) {
    return <div className="banner danger">Sorry, "{names}" has just run out. A member of staff will contact you shortly about your order.</div>;
  }
  return (
    <div className="banner danger soldout-choice">
      <strong>Sorry, "{names}" has just run out.</strong>
      <div>What would you like to do{part.parentId ? ` with add-on #${part.id}` : ""}?</div>
      {newTotal > 0 && (
        <button className="btn primary block" disabled={busy} onClick={() => choose("remove")}>
          Remove it and keep the rest ({rs(newTotal)})
        </button>
      )}
      <button className="btn block" disabled={busy} onClick={() => choose("cancel")}>Cancel this order</button>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

/* ---------- Reward points ---------- */

function LoyaltyBox({ order, orderKey, onDone }) {
  const l = order.loyalty;
  const [phone, setPhone] = useState(() => {
    try {
      return localStorage.getItem("rewardPhone") || "";
    } catch {
      return "";
    }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!l || order.status === "cancelled") return null;

  async function join() {
    setBusy(true);
    setError("");
    try {
      await api(`/orders/${order.id}/phone`, { method: "POST", body: { key: orderKey, phone } });
      try {
        localStorage.setItem("rewardPhone", phone.trim());
      } catch {
        /* ignore */
      }
      await onDone();
    } catch (e) {
      setError(e.message || "Could not save your number.");
    }
    setBusy(false);
  }

  if (l.phone) {
    return (
      <div className="loyalty-box">
        <div>
          <strong>Reward points: {l.points}</strong>
          <span className="muted"> (worth {rs(l.points * l.pointValue)})</span>
        </div>
        <div className="muted">
          {order.paid
            ? l.earned > 0
              ? `You earned ${l.earned} point${l.earned > 1 ? "s" : ""} on this bill. Thank you!`
              : "Thank you for dining with us!"
            : `You will earn ${l.willEarn} point${l.willEarn === 1 ? "" : "s"} when this bill is paid. Ask staff to use your points as a discount.`}{" "}
          Number: {l.phone}
        </div>
      </div>
    );
  }
  if (order.paid) {
    return (
      <div className="loyalty-box">
        <strong>No reward points on this bill</strong>
        <div className="muted">
          You did not add a phone number to this order. Add it when you order next time (at the bottom of your cart) to earn 1 point for every {rs(l.earnPer)} you pay.
        </div>
      </div>
    );
  }
  return (
    <div className="loyalty-box">
      <strong>Earn reward points</strong>
      <div className="muted">Enter your phone number: every {rs(l.earnPer)} you pay gives 1 point, worth {rs(l.pointValue)} off a later bill.</div>
      <div className="loyalty-form">
        <input className="phone-input" type="tel" inputMode="numeric" placeholder="Phone number" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} />
        <button className="btn primary" disabled={busy || !phone.trim()} onClick={join}>{busy ? "Saving..." : "Join"}</button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function OrderStatus({ table, active, onNew }) {
  const [order, setOrder] = useState(null);
  const [adding, setAdding] = useState(false);
  const [billBusy, setBillBusy] = useState(false);
  const [billError, setBillError] = useState("");

  const load = async () => {
    try {
      const o = await api(`/orders/${active.id}?key=${active.key}`);
      // Safety net: never show an order that belongs to a different table
      if (String(o.table) !== String(table)) return onNew();
      setOrder(o);
    } catch (e) {
      if (e.status === 404) onNew();
    }
  };
  usePolling(load, 3000);

  async function requestBill() {
    setBillBusy(true);
    setBillError("");
    try {
      await api(`/orders/${active.id}/request-bill`, { method: "POST", body: { key: active.key } });
      await load();
    } catch (e) {
      setBillError(e.message || "Could not send your request, please try again.");
    }
    setBillBusy(false);
  }

  if (!order) {
    return (
      <div className="page cust">
        <p>Loading...</p>
      </div>
    );
  }

  if (adding) {
    return (
      <AddMore
        order={order}
        orderKey={active.key}
        onBack={() => setAdding(false)}
        onDone={() => {
          setAdding(false);
          load();
        }}
      />
    );
  }

  const addons = order.addons || [];
  const addonsOpen = addons.some((a) => !DONE.includes(a.status));
  const finished = DONE.includes(order.status) && !addonsOpen;
  const idx = STEPS.findIndex((s) => s.key === order.status);
  const addonsTotal = order.grandTotal - (order.status === "cancelled" ? 0 : order.total);

  let headline = CUSTOMER_STATUS[order.status];
  let sub = "";
  if (order.status === "pending") sub = "Waiting for the restaurant to confirm your order.";
  if (order.status === "in_kitchen") sub = "The kitchen has your order and will start shortly.";
  if (order.status === "preparing") {
    sub = order.overdue
      ? "Taking a little longer than expected. We are on it."
      : `Estimated ready in about ${order.minutesLeft} min.`;
  }
  if (order.status === "ready") sub = "Your order is ready and will be at your table shortly.";
  if (order.status === "served") sub = "Enjoy your meal!";

  return (
    <div className="page cust">
      <Hero title={`Order #${order.id}`} table={order.table}>
        <CallWaiter table={order.table} />
      </Hero>

      {order.status === "cancelled" ? (
        <div className="banner danger">
          <strong>Order cancelled</strong>
          <div>{order.cancelReason || "Please speak to a member of staff."}</div>
        </div>
      ) : (
        <>
          <div className="stepper">
            {STEPS.map((s, i) => (
              <div
                key={s.key}
                className={`step ${i < idx ? "done" : ""} ${i === idx ? "current" : ""}`}
              >
                <span className="dot">{i < idx ? "✓" : i + 1}</span>
                <span className="lbl">{s.label}</span>
              </div>
            ))}
          </div>
          <div className={`status big ${order.status}`}>{headline}</div>
          <p className={order.overdue ? "late-text" : ""}>{sub}</p>
        </>
      )}

      {ADDABLE.includes(order.status) && (
        <div className="addmore-box">
          <div>
            <strong>Forgot something?</strong>
            <div className="muted">Add a sauce, a cold drink or anything else.</div>
          </div>
          <button className="btn primary" onClick={() => setAdding(true)}>+ Add more items</button>
        </div>
      )}

      <h2>Your order</h2>
      {order.items.map((i, idx) => (
        <div className="row" key={idx}>
          <ItemName i={i} />
          <span>{rs(i.price * i.qty)}</span>
        </div>
      ))}
      {order.note && <div className="note">Your note: {order.note}</div>}

      {addons.length > 0 && (
        <>
          <h2>Add-ons</h2>
          {addons.map((a) => (
            <AddonCard key={a.id} addon={a} />
          ))}
        </>
      )}

      <div className="bill">
        {addons.length > 0 && (
          <>
            <div className="row flat"><span>Order #{order.id}</span><span>{rs(order.status === "cancelled" ? 0 : order.total)}</span></div>
            <div className="row flat"><span>Add-ons</span><span>{rs(addonsTotal)}</span></div>
          </>
        )}
        {order.discount > 0 && (
          <>
            <div className="row flat"><span>Subtotal</span><span>{rs(order.grandTotal + order.discount)}</span></div>
            <div className="row flat"><span>Reward discount</span><span>− {rs(order.discount)}</span></div>
          </>
        )}
        <div className="row total flat">
          <strong>Total to pay</strong>
          <strong>{rs(order.grandTotal)}</strong>
        </div>
      </div>

      {order.paid ? (
        <div className="banner ok">
          <strong>{order.paymentMethod === "split" ? "Paid in shares." : `Paid by ${order.paymentMethod}.`}</strong> Thank you for dining with us!
        </div>
      ) : (
        order.grandTotal > 0 &&
        (order.billRequested ? (
          <div className="banner info">Bill requested. A member of staff will bring it to your table shortly.</div>
        ) : (
          <>
            {billError && <div className="error">{billError}</div>}
            <button className="btn block" disabled={billBusy} onClick={requestBill}>
              {billBusy ? "Sending..." : "Request bill"}
            </button>
          </>
        ))
      )}

      {[order, ...(order.addons || [])]
        .filter((x) => x.status !== "cancelled" && x.items.some((i) => i.soldOut))
        .map((x) => (
          <SoldOutChoice key={x.id} part={x} orderKey={active.key} onDone={load} />
        ))}

      {order.split && !order.paid && (
        <div className="loyalty-box">
          <strong>Your bill is split between {order.split.people} people</strong>
          <div className="muted">
            {order.split.paidShares} of {order.split.people} shares paid. Each share is about {rs(order.split.share)}.
            {order.split.remaining > 0 ? ` Still to pay: ${rs(order.split.remaining)}.` : ""}
          </div>
        </div>
      )}

      <LoyaltyBox order={order} orderKey={active.key} onDone={load} />

      {order.status === "served" && <RateMeal order={order} orderKey={active.key} onDone={load} />}
      {order.status !== "cancelled" && <ReportProblem order={order} orderKey={active.key} onDone={load} />}

      <h2>Updates</h2>
      {[...order.updates].reverse().map((u, i) => (
        <div className="update" key={i}>
          <span className="muted">{timeAgo(u.at)}</span>
          <span>{u.text}</span>
        </div>
      ))}

      {!order.paid && <p className="hint">Payment is made at the table by cash or card.</p>}
      {finished && (
        <>
          {order.status !== "cancelled" && order.items.length > 0 && (
            <button className="btn primary block" onClick={() => onNew(order.items)}>Order the same again</button>
          )}
          <button className="btn block" onClick={() => onNew()}>Order something else</button>
        </>
      )}
    </div>
  );
}
