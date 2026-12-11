import "dotenv/config";
import express from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { MongoClient } from "mongodb";
import { LocalDb } from "./localdb.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set("trust proxy", 1); // so the login rate limit sees the real visitor IP on Render
// Normal requests are tiny; only the menu photo upload may be bigger
const jsonSmall = express.json({ limit: "50kb" });
const jsonPhoto = express.json({ limit: "700kb" });
app.use((req, res, next) =>
  (req.method === "PUT" && /^\/api\/menu\/\d+\/image$/.test(req.path) ? jsonPhoto : jsonSmall)(req, res, next)
);

/* ---------------- Config ---------------- */

const PORT = process.env.PORT || 3001;
const SESSION_MS = 12 * 60 * 60 * 1000;
// A live server (Render sets RENDER=true) must always use Atlas, never the local file
const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.RENDER);
const PINS = {
  admin: process.env.ADMIN_PIN || "1234",
  kitchen: process.env.KITCHEN_PIN || "5678",
};
if (isProd && (!process.env.ADMIN_PIN || !process.env.KITCHEN_PIN)) {
  console.warn("WARNING: ADMIN_PIN / KITCHEN_PIN are not set, so the default PINs are in use. Set them before going live.");
}

// Sample menu. It is copied into the database only the first time the server starts with an empty menu.
// After that the menu is managed from the Admin page (Menu tab), not from this file.
const DEFAULT_MENU = [
  { category: "Burgers", name: "Zinger Burger", price: 650 },
  { category: "Burgers", name: "Beef Burger", price: 750 },
  { category: "Pizza", name: "Fajita Pizza (M)", price: 1200 },
  { category: "Pizza", name: "Tikka Pizza (M)", price: 1250 },
  { category: "Karahi & BBQ", name: "Chicken Karahi (Half)", price: 1400 },
  { category: "Karahi & BBQ", name: "Seekh Kebab (4 pcs)", price: 800 },
  { category: "Drinks", name: "Pepsi 345ml", price: 120 },
  { category: "Drinks", name: "Mint Margarita", price: 250 },
  { category: "Sides", name: "Fries", price: 300 },
];

/* ---------------- Database (MongoDB Atlas) ---------------- */

// Storage is MongoDB Atlas. While developing on your own computer you can use a local file instead:
//   - put  STORAGE=local  in .env  (starts instantly, never touches Atlas), or
//   - if Atlas cannot be reached, the server falls back to the local file by itself and says so.
// A live server never does either of these.
let mdb;
const wantLocal = process.env.STORAGE === "local" || !process.env.MONGODB_URI;
if (isProd && wantLocal) {
  console.error("A live server must use MongoDB Atlas: set MONGODB_URI and remove STORAGE=local.");
  process.exit(1);
}
if (!wantLocal) {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    await client.db("admin").command({ ping: 1 });
    mdb = client.db(process.env.MONGODB_DB || "qrdine");
  } catch (e) {
    console.error("Could not connect to MongoDB:", e.message);
    console.error("Check the connection string, the database user's password, and Network Access in Atlas.");
    if (isProd) process.exit(1);
    console.warn("\n=> Using the LOCAL FILE (local-data.json) instead. Nothing is saved to Atlas.");
    console.warn("   To skip this wait, add the line  STORAGE=local  to your .env file.\n");
  }
}
if (!mdb) mdb = new LocalDb(path.join(__dirname, "local-data.json"));
const orders = mdb.collection("orders");
const notifications = mdb.collection("notifications");
const sessions = mdb.collection("sessions");
const counters = mdb.collection("counters");
const menu = mdb.collection("menu");
const calls = mdb.collection("calls");
const feedback = mdb.collection("feedback"); // ratings and complaints from customers
const customers = mdb.collection("customers"); // loyalty: one record per phone number
const deals = mdb.collection("deals"); // combo offers: several menu items for one fixed price
const splits = mdb.collection("splits"); // split bills: who paid which share of a table's bill
const images = mdb.collection("images"); // menu photos, kept apart so the menu list stays small

await Promise.all([
  orders.createIndex({ id: 1 }, { unique: true }),
  menu.createIndex({ id: 1 }, { unique: true }),
  calls.createIndex({ id: 1 }, { unique: true }),
  images.createIndex({ id: 1 }, { unique: true }),
  customers.createIndex({ phone: 1 }, { unique: true }),
  deals.createIndex({ id: 1 }, { unique: true }),
  splits.createIndex({ table: 1, doneAt: 1 }),
  splits.createIndex({ paymentId: 1 }, { sparse: true }),
  feedback.createIndex({ id: 1 }, { unique: true }),
  feedback.createIndex({ orderId: 1 }),
  orders.createIndex({ status: 1, createdAt: -1 }),
  orders.createIndex({ createdAt: 1 }),
  orders.createIndex({ paidAt: 1 }, { sparse: true }),
  notifications.createIndex({ for: 1, id: -1 }),
  sessions.createIndex({ createdAt: 1 }, { expireAfterSeconds: SESSION_MS / 1000 }),
  // keep the notifications collection small: drop anything older than 7 days
  notifications.deleteMany({ createdAt: { $lt: Date.now() - 7 * 24 * 60 * 60 * 1000 } }),
  calls.deleteMany({ createdAt: { $lt: Date.now() - 7 * 24 * 60 * 60 * 1000 } }),
]);
console.log(
  mdb instanceof LocalDb
    ? `Storage: LOCAL FILE (${mdb.databaseName}). This is for development only.`
    : `Connected to MongoDB, database: ${mdb.databaseName}`
);

// Atomic counters, so two orders can never get the same number
async function nextId(name) {
  const doc = await counters.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" }
  );
  return doc.seq;
}

async function menuView() {
  return menu.find({}, { projection: { _id: 0 } }).sort({ id: 1 }).toArray();
}

// First start: put the sample menu into the database
if (!(await menu.findOne({}))) {
  for (const item of DEFAULT_MENU) {
    await menu.insertOne({ id: await nextId("menu"), ...item, available: true, createdAt: Date.now() });
  }
  console.log("Menu was empty, so the sample menu was added.");
}

/* ---------------- Helpers ---------------- */

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const cleanText = (v, max = 300) => String(v ?? "").trim().slice(0, max);
const entry = (by, text, visible = false) => ({ at: Date.now(), by, text, visible });

function timing(o) {
  const hasEta = o.status === "preparing" && o.etaAt;
  return {
    minutesLeft: hasEta ? Math.max(0, Math.ceil((o.etaAt - Date.now()) / 60000)) : null,
    overdue: Boolean(hasEta && Date.now() > o.etaAt),
  };
}

// Full view for admin and kitchen
const staffView = (o) => {
  const { _id, key, ...rest } = o;
  return { ...rest, ...timing(o) };
};

// Limited view for the customer (no internal notes)
const customerView = (o) => ({
  id: o.id,
  parentId: o.parentId || null,
  table: o.table,
  items: o.items,
  note: o.note,
  total: o.total,
  status: o.status,
  createdAt: o.createdAt,
  cancelReason: o.cancelReason,
  updates: o.timeline.filter((t) => t.visible).map((t) => ({ at: t.at, text: t.text })),
  ...timing(o),
});

/* ---------------- Loyalty ---------------- */

const EARN_PER = Number(process.env.LOYALTY_EARN_PER) || 100; // spend Rs. 100 -> 1 point
const POINT_VALUE = Number(process.env.LOYALTY_POINT_VALUE) || 5; // 1 point = Rs. 5 off
const MAX_REDEEM_PCT = 50; // points can pay for at most half of a bill

const normalizePhone = (v) => {
  const d = String(v ?? "").replace(/[\s\-()+]/g, "");
  return /^\d{10,15}$/.test(d) ? d : null;
};
const maskPhone = (p) => (p ? `${p.slice(0, 2)}${"•".repeat(Math.max(0, p.length - 6))}${p.slice(-4)}` : null);

// Makes sure a customer record exists for this phone number
async function ensureCustomer(phone) {
  let c = await customers.findOne({ phone });
  if (!c) {
    try {
      await customers.insertOne({ phone, points: 0, visits: 0, totalSpent: 0, createdAt: Date.now(), lastVisit: null });
    } catch {
      /* two requests created it at the same moment: fine */
    }
    c = await customers.findOne({ phone });
  }
  return c;
}

// What the customer's order page shows: the order, its add-ons, and the combined bill
const billOf = (o, addons) => {
  const gross =
    (o.status === "cancelled" ? 0 : o.total) +
    addons.filter((a) => a.status !== "cancelled").reduce((sum, a) => sum + a.total, 0);
  // reward points never pay for more than half of the bill
  const discount = Math.min(o.discount || 0, Math.floor((gross * MAX_REDEEM_PCT) / 100));
  return {
    gross,
    discount,
    total: gross - discount,
    // items that are not served yet (cancelled ones do not count)
    open: [o, ...addons].filter((x) => x.status !== "served" && x.status !== "cancelled").length,
  };
};

// At payment time: take the redeemed points from the customer. Returns the points used, or null if they no longer have enough.
async function spendPoints(o, bill) {
  if (!bill.discount || !o.phone) return 0;
  const pts = Math.ceil(bill.discount / POINT_VALUE);
  const c = await customers.findOneAndUpdate(
    { phone: o.phone, points: { $gte: pts } },
    { $inc: { points: -pts } },
    { returnDocument: "after" }
  );
  return c ? pts : null;
}
const refundPoints = (o, pts) => (pts && o.phone ? customers.updateOne({ phone: o.phone }, { $inc: { points: pts } }) : null);

// After payment: give the customer their new points
async function earnPoints(o, paidTotal) {
  if (!o.phone) return 0;
  const pts = Math.floor(paidTotal / EARN_PER);
  await customers.updateOne(
    { phone: o.phone },
    { $inc: { points: pts, visits: 1, totalSpent: paidTotal }, $set: { lastVisit: Date.now() } }
  );
  await orders.updateOne({ id: o.id }, { $set: { pointsEarned: pts } });
  return pts;
}

const customerOrderView = (o, addons, fb = []) => ({
  ...customerView(o),
  feedback: fb.filter((f) => f.kind === "feedback").map((f) => ({ rating: f.rating, comment: f.comment }))[0] || null,
  complaints: fb
    .filter((f) => f.kind === "complaint")
    .map((f) => ({ id: f.id, text: f.comment, createdAt: f.createdAt, resolved: Boolean(f.resolvedAt), reply: f.staffNote || "" })),
  addons: addons.map(customerView),
  grandTotal: billOf(o, addons).total,
  discount: billOf(o, addons).discount,
  billRequested: Boolean(o.billRequestedAt),
  paid: Boolean(o.paid),
  paymentMethod: o.paymentMethod || null,
});

// Orders that are not ready yet can still contain something that has just run out
const LIVE_STATES = ["pending", "in_kitchen", "preparing"];
async function soldOutContext() {
  const m = await menuView();
  const out = new Set(m.filter((x) => !x.available).map((x) => x.id));
  const ds = await deals.find({}).toArray();
  const dealOut = new Set(
    ds.filter((d) => d.items.some((x) => out.has(x.menuId) || !m.some((y) => y.id === x.menuId))).map((d) => d.id)
  );
  return { out, dealOut };
}
const lineSoldOut = (i, ctx) => (i.dealId ? ctx.dealOut.has(i.dealId) : ctx.out.has(i.id));
const flagSoldOut = (view, ctx) =>
  LIVE_STATES.includes(view.status)
    ? { ...view, items: view.items.map((i) => (lineSoldOut(i, ctx) ? { ...i, soldOut: true } : i)) }
    : view;

// An order that still contains something sold out must not move on until staff deal with it
async function soldOutBlock(id) {
  const o = await orders.findOne({ id });
  if (!o || !LIVE_STATES.includes(o.status)) return null;
  const ctx = await soldOutContext();
  const names = [...new Set(o.items.filter((i) => lineSoldOut(i, ctx)).map((i) => i.name))];
  if (names.length === 0) return null;
  return `${names.map((n) => `"${n}"`).join(", ")} ${names.length > 1 ? "are" : "is"} sold out. Remove ${names.length > 1 ? "them" : "it"} from the order (or cancel the order) before continuing.`;
}

// " (add-on to #12)" for add-on orders, nothing for normal orders
const tag = (o) => (o.parentId ? ` (add-on to #${o.parentId})` : "");
const rupees = (n) => "Rs. " + Number(n).toLocaleString("en-US");
const summary = (items) =>
  items
    .map((i) => `${i.qty} × ${i.name}${i.options?.length ? ` (${i.options.map((o) => o.name).join(", ")})` : ""}`)
    .join(", ");

async function notify(to, type, o, message) {
  await notifications.insertOne({
    id: await nextId("notifications"),
    for: to,
    type,
    orderId: o ? o.id : null,
    table: o ? o.table : null,
    message,
    createdAt: Date.now(),
    read: false,
  });
}

// Moves an order to a new state, but only if it is currently in one of the `from` states.
// Doing it in one database call means two people clicking at the same time cannot both succeed.
async function transition(id, from, set, entries) {
  const doc = await orders.findOneAndUpdate(
    { id, status: { $in: from } },
    { $set: { ...set, updatedAt: Date.now() }, $push: { timeline: { $each: entries } } },
    { returnDocument: "after" }
  );
  if (doc) return { order: doc };
  const existing = await orders.findOne({ id }, { projection: { status: 1 } });
  return existing ? { conflict: existing.status } : { missing: true };
}

// Returns the order, or sends the right error and returns null
function outcome(res, r) {
  if (r.missing) {
    res.status(404).json({ error: "Order not found" });
    return null;
  }
  if (r.conflict) {
    res.status(409).json({ error: `This order is already "${r.conflict}".` });
    return null;
  }
  return r.order;
}

// Add-ons can be requested until the order is served or cancelled
const ADDON_PARENT_STATES = ["pending", "in_kitchen", "preparing", "ready"];
const MAX_ADDONS = 5;

// Checks a cart against the live menu. Returns { lines } or { status, error }.
async function buildLines(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
    return { status: 400, error: "Your cart is empty." };
  }
  const current = await menuView();
  const lines = [];
  for (const it of items) {
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      return { status: 400, error: "Invalid item in cart." };
    }
    // A combo deal: its price comes from the server, and every item in it must be available
    if (it.dealId !== undefined && it.dealId !== null) {
      const d = await deals.findOne({ id: Number(it.dealId) });
      if (!d || !d.active) return { status: 409, error: "A deal in your cart is no longer available. Please remove it." };
      const dv = dealView(d, current);
      if (!dv.available) return { status: 409, error: `Sorry, the deal "${d.name}" is not available right now because an item in it is sold out.` };
      lines.push({
        id: null,
        dealId: d.id,
        name: d.name,
        price: d.price,
        qty,
        options: [],
        includes: dv.items.map((x) => `${x.qty} × ${x.name}`),
        note: cleanText(it.note, 80),
      });
      continue;
    }
    const m = current.find((x) => x.id === it.id);
    if (!m) return { status: 409, error: "An item in your cart is no longer on the menu. Please remove it." };
    if (!m.available) return { status: 409, error: `Sorry, "${m.name}" is currently sold out.` };
    // Customizations: check every chosen option against the live menu and price them on the server
    const groups = m.optionGroups || [];
    const picked = Array.isArray(it.options) ? [...new Set(it.options.map(String))] : [];
    const chosen = [];
    for (const cid of picked) {
      const g = groups.find((x) => x.choices.some((c) => c.id === cid));
      if (!g) {
        return { status: 409, error: `The options for "${m.name}" have changed. Please remove it from your cart and add it again.` };
      }
      chosen.push({ g, c: g.choices.find((c) => c.id === cid) });
    }
    for (const g of groups) {
      const n = chosen.filter((x) => x.g.id === g.id).length;
      if (!g.multi && n > 1) return { status: 400, error: `Please choose only one ${g.name} for ${m.name}.` };
      if (g.required && n === 0) return { status: 400, error: `Please choose ${g.name} for ${m.name}.` };
    }
    const extra = chosen.reduce((sum, x) => sum + x.c.price, 0);
    lines.push({
      id: m.id,
      name: m.name,
      price: m.price + extra, // one unit including its extras
      qty,
      options: chosen.map((x) => ({ group: x.g.name, name: x.c.name, price: x.c.price })),
      note: cleanText(it.note, 80),
    });
  }
  return { lines };
}

// Saves a new order. An add-on is an order with a parentId; it shares the parent's table and key.
async function createOrder({ table, lines, note, key, parentId = null }) {
  const now = Date.now();
  const order = {
    id: await nextId("orders"),
    key: key || crypto.randomBytes(6).toString("hex"),
    parentId,
    table: String(table),
    items: lines,
    note: cleanText(note),
    adminNote: "",
    phone: null,
    discount: 0,
    pointsEarned: 0,
    paid: false,
    paymentMethod: null,
    paidAt: null,
    billRequestedAt: null,
    total: lines.reduce((s, l) => s + l.price * l.qty, 0),
    status: "pending",
    createdAt: now,
    updatedAt: now,
    sentToKitchenAt: null,
    etaMinutes: null,
    etaAt: null,
    readyAt: null,
    cancelReason: "",
    timeline: [entry("customer", parentId ? "Add-on placed" : "Order placed", true)],
  };
  await orders.insertOne(order);
  return order;
}

const safeEqual = (a, b) => {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
};

/* ---------------- Auth ---------------- */

const failures = new Map(); // ip -> { n, until }

app.post(
  "/api/login",
  ah(async (req, res) => {
    const f = failures.get(req.ip) || { n: 0, until: 0 };
    if (Date.now() < f.until) {
      return res.status(429).json({ error: "Too many attempts. Please try again in a minute." });
    }
    const { role, pin } = req.body || {};
    if (!PINS[role] || !safeEqual(String(pin ?? ""), PINS[role])) {
      f.n += 1;
      if (f.n >= 5) {
        f.n = 0;
        f.until = Date.now() + 60 * 1000;
      }
      failures.set(req.ip, f);
      return res.status(401).json({ error: "Incorrect PIN" });
    }
    failures.delete(req.ip);
    const token = crypto.randomUUID();
    await sessions.insertOne({ _id: token, role, createdAt: new Date() });
    res.json({ token, role });
  })
);

const auth = (...roles) =>
  ah(async (req, res, next) => {
    const token = (req.headers.authorization || "").replace("Bearer ", "");
    const s = token ? await sessions.findOne({ _id: token }) : null;
    if (!s || Date.now() - new Date(s.createdAt).getTime() > SESSION_MS) {
      return res.status(401).json({ error: "Please log in again." });
    }
    if (!roles.includes(s.role)) return res.status(403).json({ error: "Not allowed." });
    req.role = s.role;
    next();
  });

/* ---------------- Menu ---------------- */

/* ---------------- Feedback and complaints ---------------- */

// Customer: rate the meal once it has been served
app.post(
  "/api/orders/:id/feedback",
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id), key: String(req.body?.key || "") });
    if (!o || o.parentId) return res.status(404).json({ error: "Order not found" });
    if (o.status !== "served") return res.status(409).json({ error: "You can rate your meal once it has been served." });
    const rating = Number(req.body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ error: "Please choose a rating from 1 to 5 stars." });
    }
    if (await feedback.findOne({ orderId: o.id, kind: "feedback" })) {
      return res.status(409).json({ error: "Thank you, you have already shared your feedback." });
    }
    const f = {
      id: await nextId("feedback"),
      kind: "feedback",
      orderId: o.id,
      table: o.table,
      rating,
      comment: cleanText(req.body?.comment, 500),
      createdAt: Date.now(),
      resolvedAt: null,
      staffNote: "",
    };
    await feedback.insertOne(f);
    if (rating <= 2) {
      await notify(
        "admin",
        "low_rating",
        o,
        `Table ${o.table} gave ${rating} star${rating > 1 ? "s" : ""} (order #${o.id})${f.comment ? `: "${f.comment}"` : "."}`
      );
    }
    res.status(201).json({ rating: f.rating, comment: f.comment });
  })
);

// Customer: report a problem while still at the table (cold food, wrong item...). Staff are told at once.
app.post(
  "/api/orders/:id/complaints",
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id), key: String(req.body?.key || "") });
    if (!o || o.parentId) return res.status(404).json({ error: "Order not found" });
    if (o.status === "cancelled") return res.status(409).json({ error: "This order was cancelled." });
    const text = cleanText(req.body?.text, 300);
    if (!text) return res.status(400).json({ error: "Please tell us what went wrong." });
    const existing = await feedback.find({ orderId: o.id, kind: "complaint" }).toArray();
    if (existing.filter((c) => !c.resolvedAt).length >= 3) {
      return res.status(409).json({ error: "We are already looking into your earlier reports. Please ask a member of staff." });
    }
    const f = {
      id: await nextId("feedback"),
      kind: "complaint",
      orderId: o.id,
      table: o.table,
      rating: null,
      comment: text,
      createdAt: Date.now(),
      resolvedAt: null,
      staffNote: "",
    };
    await feedback.insertOne(f);
    await notify("admin", "complaint", o, `Table ${o.table} reported a problem (order #${o.id}): ${text}`);
    res.status(201).json({ id: f.id, text, createdAt: f.createdAt, resolved: false, reply: "" });
  })
);

// Admin: all feedback and complaints, newest first, plus a summary
app.get(
  "/api/feedback",
  auth("admin"),
  ah(async (_req, res) => {
    const list = (await feedback.find({}).sort({ createdAt: -1 }).limit(300).toArray()).sort(
      (a, b) => b.createdAt - a.createdAt || b.id - a.id
    );
    const rated = list.filter((f) => f.kind === "feedback");
    const dist = [0, 0, 0, 0, 0];
    rated.forEach((f) => (dist[f.rating - 1] += 1));
    res.json({
      summary: {
        count: rated.length,
        average: rated.length ? Math.round((rated.reduce((s, f) => s + f.rating, 0) / rated.length) * 10) / 10 : null,
        distribution: dist, // index 0 = 1 star ... index 4 = 5 stars
        openComplaints: list.filter((f) => f.kind === "complaint" && !f.resolvedAt).length,
      },
      items: list.map(({ _id, ...f }) => f),
    });
  })
);

// Admin: mark a complaint as dealt with, with an optional note the customer can see
app.post(
  "/api/feedback/:id/resolve",
  auth("admin"),
  ah(async (req, res) => {
    const f = await feedback.findOneAndUpdate(
      { id: Number(req.params.id), kind: "complaint", resolvedAt: null },
      { $set: { resolvedAt: Date.now(), staffNote: cleanText(req.body?.note, 200) } },
      { returnDocument: "after" }
    );
    if (!f) return res.status(404).json({ error: "This complaint is already resolved." });
    res.json({ ok: true });
  })
);

/* ---------------- Call a waiter ---------------- */

const CALL_REASONS = {
  water: "Water",
  cleaning: "Clean the table",
  help: "Needs help",
  other: "Something else",
};
const CALL_STALE_MS = 12 * 60 * 60 * 1000; // a request nobody answered for 12 hours is ignored
const TABLE_OK = (t) => /^[A-Za-z0-9-]{1,10}$/.test(String(t || ""));

const openCall = (table) =>
  calls.findOne({ table: String(table), resolvedAt: null, createdAt: { $gt: Date.now() - CALL_STALE_MS } });
const callView = (c) => ({ id: c.id, table: c.table, reason: c.reason, label: CALL_REASONS[c.reason], note: c.note, createdAt: c.createdAt, sentAt: c.sentAt || null });

// Customer: is there an open request for this table? (so the page can show "staff is on the way")
app.get(
  "/api/tables/:table/call",
  ah(async (req, res) => {
    if (!TABLE_OK(req.params.table)) return res.status(400).json({ error: "Invalid table." });
    const c = await openCall(req.params.table);
    res.json(c ? callView(c) : null);
  })
);

// Customer: ask a member of staff to come to the table
app.post(
  "/api/tables/:table/call",
  ah(async (req, res) => {
    const table = String(req.params.table);
    if (!TABLE_OK(table)) return res.status(400).json({ error: "Invalid table." });
    const reason = req.body?.reason;
    if (!CALL_REASONS[reason]) return res.status(400).json({ error: "Please choose what you need." });
    const existing = await openCall(table);
    if (existing) return res.json(callView(existing)); // already asked; staff has been told
    const call = {
      id: await nextId("calls"),
      table,
      reason,
      note: cleanText(req.body?.note, 100),
      createdAt: Date.now(),
      sentAt: null,
      resolvedAt: null,
    };
    await calls.insertOne(call);
    await notify(
      "admin",
      "call_waiter",
      { id: null, table },
      `Table ${table} is calling a waiter: ${CALL_REASONS[reason]}${call.note ? ` (${call.note})` : ""}.`
    );
    res.status(201).json(callView(call));
  })
);

// Admin: open requests, oldest first
app.get(
  "/api/calls",
  auth("admin"),
  ah(async (_req, res) => {
    const list = await calls.find({ resolvedAt: null, createdAt: { $gt: Date.now() - CALL_STALE_MS } }).toArray();
    res.json(list.sort((a, b) => a.createdAt - b.createdAt).map(callView));
  })
);

// Admin: a waiter has been sent to the table (the customer sees "on the way")
app.post(
  "/api/calls/:id/send",
  auth("admin"),
  ah(async (req, res) => {
    const c = await calls.findOneAndUpdate(
      { id: Number(req.params.id), resolvedAt: null, sentAt: null },
      { $set: { sentAt: Date.now() } },
      { returnDocument: "after" }
    );
    if (!c) return res.status(409).json({ error: "This request was already handled." });
    res.json(callView(c));
  })
);

// Admin: the request has been dealt with
app.post(
  "/api/calls/:id/done",
  auth("admin"),
  ah(async (req, res) => {
    const c = await calls.findOneAndUpdate(
      { id: Number(req.params.id), resolvedAt: null },
      { $set: { resolvedAt: Date.now() } },
      { returnDocument: "after" }
    );
    if (!c) return res.status(404).json({ error: "This request is already done." });
    res.json({ ok: true });
  })
);

/* ---------------- Reports (admin) ---------------- */

// Sales summary for a time range. The browser sends its own day boundaries (from/to in ms)
// and its time zone offset, so "today" means today at the restaurant, not on the server.
app.get(
  "/api/reports",
  auth("admin"),
  ah(async (req, res) => {
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    const tz = Number(req.query.tz) || 0; // minutes, as in Date.getTimezoneOffset()
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 93 * 24 * 3600 * 1000) {
      return res.status(400).json({ error: "Choose a valid date range (up to 3 months)." });
    }

    const created = await orders.find({ createdAt: { $gte: from, $lt: to } }).toArray();
    const paidMains = await orders.find({ paidAt: { $gte: from, $lt: to } }).toArray();
    const live = created.filter((o) => o.status !== "cancelled");
    const mains = live.filter((o) => !o.parentId);

    // Items sold (main orders and add-ons together)
    const items = new Map();
    live.forEach((o) =>
      o.items.forEach((i) => {
        const row = items.get(i.name) || { name: i.name, qty: 0, revenue: 0 };
        row.qty += i.qty;
        row.revenue += i.qty * i.price;
        items.set(i.name, row);
      })
    );

    // Orders per hour of the day (in the browser's time zone)
    const byHour = new Array(24).fill(0);
    mains.forEach((o) => {
      byHour[new Date(o.createdAt - tz * 60000).getUTCHours()] += 1;
    });

    // Money collected: one payment can cover several orders of a table
    const payments = new Map();
    paidMains
      .filter((o) => !o.parentId && o.paid)
      .forEach((o) => {
        const k = o.paymentId || `o${o.id}`;
        const p = payments.get(k) || { at: o.paidAt, table: o.table, orderIds: [], method: o.paymentMethod, amount: 0 };
        p.orderIds.push(o.id);
        p.amount += o.paidTotal || 0;
        payments.set(k, p);
      });
    const paymentList = [...payments.values()].sort((a, b) => b.at - a.at);
    // a split bill was paid in several shares, each by cash or card
    const splitIds = [...payments.entries()].filter(([, p]) => p.method === "split").map(([k]) => k);
    const splitDocs = splitIds.length ? await splits.find({ paymentId: { $in: splitIds } }).toArray() : [];
    const splitParts = splitDocs.flatMap((d) => d.parts);
    const collected = (m) =>
      paymentList.filter((p) => p.method === m).reduce((s, p) => s + p.amount, 0) +
      splitParts.filter((x) => x.method === m).reduce((s, x) => s + x.amount, 0);

    // Still unpaid: what customers ordered in this range but have not paid for yet
    const unpaid = mains
      .filter((o) => !o.paid)
      .reduce((s, o) => s + o.total + live.filter((a) => a.parentId === o.id).reduce((x, a) => x + a.total, 0), 0);

    const rated = (await feedback.find({ createdAt: { $gte: from, $lt: to } }).toArray()).filter((f) => f.kind === "feedback");

    const timed = live.filter((o) => o.sentToKitchenAt && o.readyAt);
    const avgKitchenMinutes = timed.length
      ? Math.round((timed.reduce((s, o) => s + (o.readyAt - o.sentToKitchenAt), 0) / timed.length / 60000) * 10) / 10
      : null;

    res.json({
      from,
      to,
      sales: live.reduce((s, o) => s + o.total, 0),
      orders: mains.length,
      addons: live.length - mains.length,
      cancelled: created.filter((o) => !o.parentId && o.status === "cancelled").length,
      avgBill: paymentList.length ? Math.round(paymentList.reduce((s, p) => s + p.amount, 0) / paymentList.length) : 0,
      collected: {
        total: collected("cash") + collected("card"),
        cash: collected("cash"),
        card: collected("card"),
        bills: paymentList.length,
      },
      unpaid,
      rating: {
        count: rated.length,
        average: rated.length ? Math.round((rated.reduce((s, f) => s + f.rating, 0) / rated.length) * 10) / 10 : null,
      },
      avgKitchenMinutes,
      byHour,
      topItems: [...items.values()].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, 10),
      payments: paymentList,
    });
  })
);

app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.get("/api/menu", ah(async (_req, res) => res.json(await menuView())));

// Admin and kitchen: mark an item available or sold out
app.patch(
  "/api/menu/:id",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    const item = await menu.findOne({ id: Number(req.params.id) });
    if (!item) return res.status(404).json({ error: "Item not found" });
    if (typeof req.body?.available !== "boolean") {
      return res.status(400).json({ error: "available must be true or false" });
    }
    await menu.updateOne({ id: item.id }, { $set: { available: req.body.available } });
    if (req.role === "kitchen" && item.available !== req.body.available) {
      await notify(
        "admin",
        "stock",
        null,
        `Kitchen marked "${item.name}" as ${req.body.available ? "available" : "sold out"}.`
      );
    }
    // Tell the admin about orders that are still waiting for something that has just run out
    if (req.body.available === false && item.available !== false) {
      const ds = await deals.find({}).toArray();
      const dealIds = new Set(ds.filter((d) => d.items.some((x) => x.menuId === item.id)).map((d) => d.id));
      const live = await orders.find({ status: { $in: LIVE_STATES } }).toArray();
      for (const o of live) {
        if (o.items.some((i) => (i.dealId ? dealIds.has(i.dealId) : i.id === item.id))) {
          await notify(
            "admin",
            "sold_out_order",
            o,
            `"${item.name}" is sold out, but Table ${o.table} (#${o.id}${o.parentId ? ", add-on" : ""}) already ordered it. Please check the order.`
          );
        }
      }
    }
    res.json(await menuView());
  })
);

function readMenuFields(body) {
  const name = cleanText(body?.name, 60);
  const category = cleanText(body?.category, 30);
  const price = Number(body?.price);
  if (!name) return { error: "Please enter the item name." };
  if (!category) return { error: "Please enter a category." };
  if (!Number.isInteger(price) || price < 1 || price > 100000) {
    return { error: "Price must be a whole number between 1 and 100000." };
  }
  const description = cleanText(body?.description, 150);
  const fields = { name, category, price, description };
  // Customization groups (size, spice level, extras...). Left alone when the request does not mention them.
  if (body && body.optionGroups !== undefined) {
    const parsed = readOptionGroups(body.optionGroups);
    if (parsed.error) return { error: parsed.error };
    fields.optionGroups = parsed.groups;
  }
  return { fields };
}

function readOptionGroups(raw) {
  if (!Array.isArray(raw)) return { error: "Invalid customization options." };
  if (raw.length > 6) return { error: "An item can have at most 6 option groups." };
  const groups = [];
  for (let gi = 0; gi < raw.length; gi++) {
    const g = raw[gi] || {};
    const name = cleanText(g.name, 30);
    if (!name) return { error: "Every option group needs a name (for example Size or Extras)." };
    if (!Array.isArray(g.choices) || g.choices.length === 0) return { error: `"${name}" needs at least one choice.` };
    if (g.choices.length > 12) return { error: `"${name}" can have at most 12 choices.` };
    const choices = [];
    for (let ci = 0; ci < g.choices.length; ci++) {
      const c = g.choices[ci] || {};
      const cname = cleanText(c.name, 30);
      const price = c.price === "" || c.price == null ? 0 : Number(c.price);
      if (!cname) return { error: `Every choice in "${name}" needs a name.` };
      if (!Number.isInteger(price) || price < 0 || price > 100000) {
        return { error: `The extra price for "${cname}" must be a whole number from 0 to 100000.` };
      }
      choices.push({ id: `g${gi}c${ci}`, name: cname, price });
    }
    groups.push({ id: `g${gi}`, name, multi: Boolean(g.multi), required: Boolean(g.required), choices });
  }
  return { groups };
}

// Admin: add a new item
app.post(
  "/api/menu",
  auth("admin"),
  ah(async (req, res) => {
    const { fields, error } = readMenuFields(req.body);
    if (error) return res.status(400).json({ error });
    await menu.insertOne({
      id: await nextId("menu"),
      optionGroups: [],
      ...fields,
      image: null,
      available: true,
      createdAt: Date.now(),
    });
    res.status(201).json(await menuView());
  })
);

// Admin: edit name, category or price
app.put(
  "/api/menu/:id",
  auth("admin"),
  ah(async (req, res) => {
    const id = Number(req.params.id);
    if (!(await menu.findOne({ id }))) return res.status(404).json({ error: "Item not found" });
    const { fields, error } = readMenuFields(req.body);
    if (error) return res.status(400).json({ error });
    await menu.updateOne({ id }, { $set: fields });
    res.json(await menuView());
  })
);

// Admin: delete an item (old orders keep their own copy of the name and price)
app.delete(
  "/api/menu/:id",
  auth("admin"),
  ah(async (req, res) => {
    const id = Number(req.params.id);
    if (!(await menu.findOne({ id }))) return res.status(404).json({ error: "Item not found" });
    await menu.deleteOne({ id });
    await images.deleteOne({ id });
    res.json(await menuView());
  })
);

/* ---- Menu photos ---- */

const MAX_PHOTO_BYTES = 400 * 1024;
const looksLikeImage = (type, b) =>
  (type === "image/jpeg" && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
  (type === "image/png" && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) ||
  (type === "image/webp" && b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP");

// Public: the photo itself. The address contains ?v=<version>, so browsers can cache it for a long time.
app.get(
  "/api/menu/:id/image",
  ah(async (req, res) => {
    const img = await images.findOne({ id: Number(req.params.id) });
    if (!img) return res.status(404).json({ error: "No photo" });
    res.set("Content-Type", img.type);
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    res.send(Buffer.from(img.data, "base64"));
  })
);

// Admin: set or replace an item's photo. Body: { data: "data:image/jpeg;base64,..." }
app.put(
  "/api/menu/:id/image",
  auth("admin"),
  ah(async (req, res) => {
    const id = Number(req.params.id);
    if (!(await menu.findOne({ id }))) return res.status(404).json({ error: "Item not found" });
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.data || ""));
    if (!m) return res.status(400).json({ error: "Please choose a JPEG, PNG or WebP photo." });
    const bytes = Buffer.from(m[2], "base64");
    if (bytes.length > MAX_PHOTO_BYTES) return res.status(400).json({ error: "That photo is too large (maximum 400 KB)." });
    if (!looksLikeImage(m[1], bytes)) return res.status(400).json({ error: "That file is not a valid photo." });
    const v = Date.now();
    await images.deleteOne({ id });
    await images.insertOne({ id, type: m[1], data: m[2], v });
    await menu.updateOne({ id }, { $set: { image: v } });
    res.json(await menuView());
  })
);

// Admin: remove an item's photo
app.delete(
  "/api/menu/:id/image",
  auth("admin"),
  ah(async (req, res) => {
    const id = Number(req.params.id);
    if (!(await menu.findOne({ id }))) return res.status(404).json({ error: "Item not found" });
    await images.deleteOne({ id });
    await menu.updateOne({ id }, { $set: { image: null } });
    res.json(await menuView());
  })
);

/* ---------------- Orders: customer ---------------- */

app.post(
  "/api/orders",
  ah(async (req, res) => {
    const { table, items, note } = req.body || {};
    if (!/^[A-Za-z0-9-]{1,10}$/.test(String(table || ""))) {
      return res.status(400).json({ error: "Invalid table" });
    }
    const built = await buildLines(items);
    if (built.error) return res.status(built.status).json({ error: built.error });

    let phone = null;
    if (req.body?.phone) {
      phone = normalizePhone(req.body.phone);
      if (!phone) return res.status(400).json({ error: "Please enter a valid phone number (digits only), or leave it empty." });
    }
    const order = await createOrder({ table, lines: built.lines, note });
    if (phone) {
      await ensureCustomer(phone);
      await orders.updateOne({ id: order.id }, { $set: { phone } });
    }
    const count = built.lines.reduce((s, l) => s + l.qty, 0);
    await notify("admin", "new_order", order, `New order from Table ${order.table} (${count} items).`);
    res.status(201).json({ ...customerView(order), key: order.key });
  })
);

app.get(
  "/api/orders/:id",
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id), key: String(req.query.key || "") });
    if (!o) return res.status(404).json({ error: "Order not found" });
    const addons = await orders.find({ parentId: o.id }).sort({ id: 1 }).toArray();
    const fb = await feedback.find({ orderId: o.id }).toArray();
    const ctx = await soldOutContext();
    const raw = customerOrderView(o, addons, fb);
    const view = { ...flagSoldOut(raw, ctx), addons: raw.addons.map((a) => flagSoldOut(a, ctx)) };
    let loyalty = { earnPer: EARN_PER, pointValue: POINT_VALUE, phone: null };
    if (o.phone) {
      const cu = await customers.findOne({ phone: o.phone });
      loyalty = {
        ...loyalty,
        phone: maskPhone(o.phone),
        points: cu ? cu.points : 0,
        willEarn: Math.floor(view.grandTotal / EARN_PER),
        earned: o.pointsEarned || 0,
      };
    }
    let split = null;
    if (!o.paid) {
      const sp = await splits.findOne({ table: o.table, doneAt: null });
      if (sp) {
        const bill = await tableBill(o.table);
        const collected = sp.parts.reduce((x, y) => x + y.amount, 0);
        split = {
          people: sp.people,
          paidShares: sp.parts.length,
          share: Math.min(Math.ceil(bill.total / sp.people), Math.max(0, bill.total - collected)),
          remaining: Math.max(0, bill.total - collected),
        };
      }
    }
    res.json({ ...view, loyalty, split });
  })
);

// Customer: join the rewards programme by adding a phone number to an order that is not paid yet
app.post(
  "/api/orders/:id/phone",
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id), key: String(req.body?.key || "") });
    if (!o || o.parentId) return res.status(404).json({ error: "Order not found" });
    if (o.paid) return res.status(409).json({ error: "This bill has already been paid." });
    const phone = normalizePhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: "Please enter a valid phone number (digits only)." });
    await ensureCustomer(phone);
    await orders.updateOne({ id: o.id, paid: false }, { $set: { phone, discount: 0 } }); // a new number starts without a discount
    res.json({ ok: true });
  })
);

// Customer: ask for more items on an order that is already placed (sauce, a drink, a side...)
app.post(
  "/api/orders/:id/addons",
  ah(async (req, res) => {
    const parent = await orders.findOne({ id: Number(req.params.id), key: String(req.body?.key || "") });
    if (!parent || parent.parentId) return res.status(404).json({ error: "Order not found" });
    if (!ADDON_PARENT_STATES.includes(parent.status)) {
      return res.status(409).json({ error: "This order is already finished. Please place a new order instead." });
    }
    const existing = await orders.find({ parentId: parent.id }).toArray();
    if (existing.filter((a) => a.status !== "cancelled").length >= MAX_ADDONS) {
      return res.status(409).json({
        error: `You have reached the limit of ${MAX_ADDONS} add-ons for this order. Please ask a member of staff.`,
      });
    }
    const built = await buildLines(req.body?.items);
    if (built.error) return res.status(built.status).json({ error: built.error });

    const addon = await createOrder({
      table: parent.table,
      lines: built.lines,
      note: req.body?.note,
      key: parent.key,
      parentId: parent.id,
    });
    await notify(
      "admin",
      "new_addon",
      addon,
      `Add-on for Table ${addon.table} (order #${parent.id}): ${summary(built.lines)}.`
    );
    res.status(201).json(customerView(addon));
  })
);

// Customer: ask the staff to bring the bill
app.post(
  "/api/orders/:id/request-bill",
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id), key: String(req.body?.key || "") });
    if (!o || o.parentId) return res.status(404).json({ error: "Order not found" });
    if (o.paid) return res.status(409).json({ error: "This bill has already been paid." });
    const addons = await orders.find({ parentId: o.id }).toArray();
    const bill = billOf(o, addons);
    if (bill.total === 0) return res.status(409).json({ error: "There is nothing to pay on this order." });
    if (!o.billRequestedAt) {
      const claimed = await orders.findOneAndUpdate(
        { id: o.id, billRequestedAt: null },
        { $set: { billRequestedAt: Date.now() }, $push: { timeline: { $each: [entry("customer", "Bill requested", true)] } } },
        { returnDocument: "after" }
      );
      // only the request that wins the race sends the notification
      if (claimed) {
        await notify(
          "admin",
          "bill_request",
          o,
          `Table ${o.table} is asking for the bill: ${rupees(bill.total)}${bill.open ? " (some items are not served yet)" : ""}.`
        );
      }
    }
    res.json({ ok: true });
  })
);

/* ---------------- Deals (combo offers) ---------------- */

// A deal as customers see it: the items inside, what they cost separately, and whether it can be ordered now
function dealView(d, menu) {
  const items = d.items.map((x) => {
    const m = menu.find((y) => y.id === x.menuId);
    return { menuId: x.menuId, qty: x.qty, name: m ? m.name : "Removed item", price: m ? m.price : 0, ok: !!m && m.available };
  });
  const regular = items.reduce((sum, x) => sum + x.price * x.qty, 0);
  return {
    id: d.id,
    name: d.name,
    description: d.description || "",
    price: d.price,
    active: d.active,
    items,
    regular,
    saving: Math.max(0, regular - d.price),
    available: items.every((x) => x.ok),
  };
}

function readDeal(body, menu) {
  const name = cleanText(body?.name, 40);
  if (!name) return { error: "Give the deal a name." };
  const price = Number(body?.price);
  if (!Number.isInteger(price) || price < 1 || price > 1000000) return { error: "Enter the deal price in rupees." };
  const raw = Array.isArray(body?.items) ? body.items : [];
  if (raw.length === 0 || raw.length > 8) return { error: "Pick between 1 and 8 menu items for the deal." };
  const seen = new Set();
  const items = [];
  for (const x of raw) {
    const menuId = Number(x?.menuId);
    const qty = Number(x?.qty);
    if (!menu.some((m) => m.id === menuId)) return { error: "One of the items is not on the menu." };
    if (seen.has(menuId)) return { error: "An item is listed twice. Use the quantity instead." };
    if (!Number.isInteger(qty) || qty < 1 || qty > 10) return { error: "Quantities must be between 1 and 10." };
    seen.add(menuId);
    items.push({ menuId, qty });
  }
  return { fields: { name, description: cleanText(body?.description, 120), price, items, active: body?.active !== false } };
}

// Customers: the deals that are switched on
app.get(
  "/api/deals",
  ah(async (_req, res) => {
    const menu = await menuView();
    const list = await deals.find({ active: true }, { projection: { _id: 0 } }).toArray();
    res.json(list.sort((a, b) => a.id - b.id).map((d) => dealView(d, menu)));
  })
);

// Admin: every deal, switched on or off
app.get(
  "/api/deals/all",
  auth("admin"),
  ah(async (_req, res) => {
    const menu = await menuView();
    const list = await deals.find({}, { projection: { _id: 0 } }).toArray();
    res.json(list.sort((a, b) => a.id - b.id).map((d) => dealView(d, menu)));
  })
);

app.post(
  "/api/deals",
  auth("admin"),
  ah(async (req, res) => {
    const menu = await menuView();
    const r = readDeal(req.body, menu);
    if (r.error) return res.status(400).json({ error: r.error });
    const d = { id: await nextId("deals"), ...r.fields, createdAt: Date.now() };
    await deals.insertOne(d);
    res.status(201).json(dealView(d, menu));
  })
);

app.put(
  "/api/deals/:id",
  auth("admin"),
  ah(async (req, res) => {
    const menu = await menuView();
    const r = readDeal(req.body, menu);
    if (r.error) return res.status(400).json({ error: r.error });
    const d = await deals.findOneAndUpdate({ id: Number(req.params.id) }, { $set: r.fields }, { returnDocument: "after" });
    if (!d) return res.status(404).json({ error: "Deal not found" });
    res.json(dealView(d, menu));
  })
);

// Switch a deal on or off without changing anything else
app.post(
  "/api/deals/:id/active",
  auth("admin"),
  ah(async (req, res) => {
    const d = await deals.findOneAndUpdate({ id: Number(req.params.id) }, { $set: { active: !!req.body?.active } }, { returnDocument: "after" });
    if (!d) return res.status(404).json({ error: "Deal not found" });
    res.json(dealView(d, await menuView()));
  })
);

app.delete(
  "/api/deals/:id",
  auth("admin"),
  ah(async (req, res) => {
    await deals.deleteOne({ id: Number(req.params.id) });
    res.json({ ok: true });
  })
);

/* ---------------- Orders: staff ---------------- */

app.get(
  "/api/orders",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    const filter = req.role === "kitchen" ? { status: { $in: ["in_kitchen", "preparing", "ready"] } } : {};
    const list = await orders.find(filter).sort({ createdAt: -1 }).limit(200).toArray();
    list.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id); // newest first, even within the same millisecond
    // For add-ons, include what the main order was, so the kitchen has the full picture
    const parentIds = [...new Set(list.filter((o) => o.parentId).map((o) => o.parentId))];
    const parents = parentIds.length ? await orders.find({ id: { $in: parentIds } }).toArray() : [];
    const phones = [...new Set(list.filter((o) => o.phone).map((o) => o.phone))];
    const custs = phones.length && req.role === "admin" ? await customers.find({ phone: { $in: phones } }).toArray() : [];
    const ctx = await soldOutContext();
    const paymentIds = [...new Set(list.filter((o) => o.paid && o.paymentMethod === "split" && o.paymentId).map((o) => o.paymentId))];
    const activeSplits = await splits.find({ doneAt: null }).toArray();
    const doneSplits = paymentIds.length && req.role === "admin" ? await splits.find({ paymentId: { $in: paymentIds } }).toArray() : [];
    const splitOf = (o) => {
      if (req.role !== "admin" || o.parentId) return null;
      const sp = o.paid ? doneSplits.find((x) => x.paymentId === o.paymentId) : activeSplits.find((x) => x.table === o.table);
      return sp ? { people: sp.people, parts: sp.parts, done: !!sp.doneAt } : null;
    };
    res.json(
      list.map((o) => ({
        ...flagSoldOut(staffView(o), ctx),
        split: splitOf(o),
        customer: o.phone && req.role === "admin" ? { phone: o.phone, points: custs.find((c) => c.phone === o.phone)?.points ?? 0, pointValue: POINT_VALUE } : null,
        parentItems: o.parentId ? summary(parents.find((p) => p.id === o.parentId)?.items || []) : null,
        bill: o.parentId ? null : billOf(o, list.filter((a) => a.parentId === o.id).sort((a, b) => a.id - b.id)),
        addons: o.parentId
          ? undefined
          : list.filter((a) => a.parentId === o.id).sort((a, b) => a.id - b.id).map((a) => flagSoldOut(staffView(a), ctx)),
      }))
    );
  })
);

// Admin: approve the order and send it to the kitchen
app.post(
  "/api/orders/:id/send-to-kitchen",
  auth("admin"),
  ah(async (req, res) => {
    const blocked = await soldOutBlock(Number(req.params.id));
    if (blocked) return res.status(409).json({ error: blocked });
    const note = cleanText(req.body?.note);
    const r = await transition(
      Number(req.params.id),
      ["pending"],
      { status: "in_kitchen", adminNote: note, sentToKitchenAt: Date.now() },
      [
        entry("admin", "Sent to the kitchen" + (note ? ` (note: ${note})` : ""), false),
        entry("admin", "Your order has been sent to the kitchen.", true),
      ]
    );
    const o = outcome(res, r);
    if (!o) return;
    const what = o.parentId ? `ADD-ON to order #${o.parentId}` : "ticket";
    await notify("kitchen", "new_ticket", o, `New ${what}: Table ${o.table}.${note ? " Note: " + note : ""}`);
    res.json(staffView(o));
  })
);

// Admin: reject or cancel
// Admin or kitchen: take the sold-out items out of an order. The total drops, and the customer is told.
app.post(
  "/api/orders/:id/remove-soldout",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    const id = Number(req.params.id);
    const o = await orders.findOne({ id });
    if (!o) return res.status(404).json({ error: "Order not found" });
    if (!LIVE_STATES.includes(o.status)) return res.status(409).json({ error: "This order can no longer be changed." });
    const ctx = await soldOutContext();
    const gone = o.items.filter((i) => lineSoldOut(i, ctx));
    if (gone.length === 0) return res.status(409).json({ error: "Nothing in this order is sold out any more." });
    const left = o.items.filter((i) => !lineSoldOut(i, ctx));
    const names = [...new Set(gone.map((i) => i.name))].join(", ");
    const who = req.role === "kitchen" ? "kitchen" : "admin";
    let updated;
    if (left.length === 0) {
      const r = await transition(id, LIVE_STATES, { status: "cancelled", cancelReason: `Sold out: ${names}` }, [
        entry(who, `Sorry, ${names} just ran out, so this order was cancelled.`, true),
      ]);
      updated = outcome(res, r);
      if (!updated) return;
    } else {
      const total = left.reduce((s, i) => s + i.price * i.qty, 0);
      updated = await orders.findOneAndUpdate(
        { id, status: { $in: LIVE_STATES } },
        {
          $set: { items: left, total, updatedAt: Date.now() },
          $push: {
            timeline: { $each: [entry(who, `Sorry, ${names} just ran out and was removed from your order. Your new total is ${rupees(total)}.`, true)] },
          },
        },
        { returnDocument: "after" }
      );
      if (!updated) return res.status(409).json({ error: "This order was just changed. Please refresh." });
    }
    await notify(
      who === "kitchen" ? "admin" : "kitchen",
      "stock",
      updated,
      `Table ${updated.table}${tag(updated)}: ${names} was removed from the order because it is sold out.${left.length === 0 ? " The order was cancelled." : ""}`
    );
    res.json(staffView(updated));
  })
);

app.post(
  "/api/orders/:id/reject",
  auth("admin"),
  ah(async (req, res) => {
    const reason = cleanText(req.body?.reason);
    if (!reason) return res.status(400).json({ error: "Please give a reason." });
    const r = await transition(
      Number(req.params.id),
      ["pending", "in_kitchen", "preparing"],
      { status: "cancelled", cancelReason: reason },
      [entry("admin", `Order cancelled: ${reason}`, true)]
    );
    const o = outcome(res, r);
    if (!o) return;
    if (o.sentToKitchenAt) {
      await notify("kitchen", "cancelled", o, `Table ${o.table}${tag(o)} order was cancelled: ${reason}`);
    }
    // add-ons do not make sense without their main order, so they are cancelled too
    const open = await orders
      .find({ parentId: o.id, status: { $in: ["pending", "in_kitchen", "preparing"] } })
      .toArray();
    for (const a of open) {
      const rr = await transition(a.id, ["pending", "in_kitchen", "preparing"], {
        status: "cancelled",
        cancelReason: "The main order was cancelled.",
      }, [entry("admin", "Add-on cancelled because the main order was cancelled.", true)]);
      if (rr.order?.sentToKitchenAt) {
        await notify("kitchen", "cancelled", rr.order, `Table ${rr.order.table} add-on was cancelled (main order cancelled).`);
      }
    }
    res.json(staffView(o));
  })
);

// Admin: mark served
app.post(
  "/api/orders/:id/serve",
  auth("admin"),
  ah(async (req, res) => {
    const r = await transition(Number(req.params.id), ["ready"], { status: "served" }, [
      entry("admin", "Served. Enjoy your meal!", true),
    ]);
    const o = outcome(res, r);
    if (!o) return;
    res.json(staffView(o));
  })
);

// Kitchen: accept with an estimated time
app.post(
  "/api/orders/:id/accept",
  auth("kitchen"),
  ah(async (req, res) => {
    const blocked = await soldOutBlock(Number(req.params.id));
    if (blocked) return res.status(409).json({ error: blocked });
    const minutes = Number(req.body?.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
      return res.status(400).json({ error: "Minutes must be between 1 and 120." });
    }
    const r = await transition(
      Number(req.params.id),
      ["in_kitchen"],
      { status: "preparing", etaMinutes: minutes, etaAt: Date.now() + minutes * 60000 },
      [
        entry("kitchen", `Accepted. Estimated time: ${minutes} min`, false),
        entry("kitchen", `The kitchen is preparing your order. Estimated time: about ${minutes} min.`, true),
      ]
    );
    const o = outcome(res, r);
    if (!o) return;
    await notify("admin", "kitchen_accepted", o, `Table ${o.table}${tag(o)}: kitchen accepted. Ready in about ${minutes} min.`);
    res.json(staffView(o));
  })
);

// Kitchen: add delay
app.post(
  "/api/orders/:id/delay",
  auth("kitchen"),
  ah(async (req, res) => {
    const id = Number(req.params.id);
    const extra = Number(req.body?.extraMinutes);
    if (!Number.isInteger(extra) || extra < 1 || extra > 60) {
      return res.status(400).json({ error: "Extra minutes must be between 1 and 60." });
    }
    const reason = cleanText(req.body?.reason, 150);
    const cur = await orders.findOne({ id }, { projection: { status: 1, etaAt: 1, etaMinutes: 1 } });
    const r = cur
      ? await transition(
          id,
          ["preparing"],
          {
            etaAt: Math.max(cur.etaAt || 0, Date.now()) + extra * 60000,
            etaMinutes: (cur.etaMinutes || 0) + extra,
          },
          [entry("kitchen", `Delay: +${extra} min${reason ? ` (${reason})` : ""}`, true)]
        )
      : { missing: true };
    const o = outcome(res, r);
    if (!o) return;
    await notify("admin", "delay", o, `Table ${o.table}${tag(o)}: delayed by ${extra} min${reason ? ` (${reason})` : ""}.`);
    res.json(staffView(o));
  })
);

// Kitchen: report a problem to the admin (internal, not shown to the customer)
app.post(
  "/api/orders/:id/issue",
  auth("kitchen"),
  ah(async (req, res) => {
    const message = cleanText(req.body?.message, 200);
    if (!message) return res.status(400).json({ error: "Please describe the issue." });
    const r = await transition(Number(req.params.id), ["in_kitchen", "preparing"], {}, [
      entry("kitchen", `Issue: ${message}`, false),
    ]);
    const o = outcome(res, r);
    if (!o) return;
    await notify("admin", "issue", o, `Table ${o.table}${tag(o)}: ${message}`);
    res.json(staffView(o));
  })
);

// Kitchen: food is ready
app.post(
  "/api/orders/:id/ready",
  auth("kitchen"),
  ah(async (req, res) => {
    const blocked = await soldOutBlock(Number(req.params.id));
    if (blocked) return res.status(409).json({ error: blocked });
    const r = await transition(Number(req.params.id), ["preparing"], { status: "ready", readyAt: Date.now() }, [
      entry("kitchen", "Your order is ready and will be at your table shortly.", true),
    ]);
    const o = outcome(res, r);
    if (!o) return;
    await notify("admin", "ready", o, `Table ${o.table}${tag(o)}: order is ready to serve.`);
    res.json(staffView(o));
  })
);

// Admin: use some of the customer's points as a discount on this bill (staff confirms the customer first)
app.post(
  "/api/orders/:id/redeem",
  auth("admin"),
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id) });
    if (!o || o.parentId) return res.status(404).json({ error: "Order not found" });
    if (o.paid) return res.status(409).json({ error: "This bill has already been paid." });
    if (!o.phone) return res.status(409).json({ error: "This order has no customer phone number." });
    const points = Number(req.body?.points);
    if (!Number.isInteger(points) || points < 0) return res.status(400).json({ error: "Enter a whole number of points." });
    const cu = await customers.findOne({ phone: o.phone });
    if (points > (cu?.points || 0)) return res.status(400).json({ error: `The customer only has ${cu?.points || 0} points.` });
    const addons = await orders.find({ parentId: o.id }).toArray();
    const maxPts = Math.floor(Math.floor((billOf({ ...o, discount: 0 }, addons).gross * MAX_REDEEM_PCT) / 100) / POINT_VALUE);
    if (points > maxPts) return res.status(400).json({ error: `Points can pay for half of the bill at most (${maxPts} points on this bill).` });
    await orders.updateOne(
      { id: o.id, paid: false },
      {
        $set: { discount: points * POINT_VALUE },
        $push: { timeline: { $each: [entry("admin", points ? `Reward discount applied: ${rupees(points * POINT_VALUE)} (${points} points)` : "Reward discount removed", true)] } },
      }
    );
    res.json({ ok: true });
  })
);

// Admin: take payment for a main order together with all of its add-ons
app.post(
  "/api/orders/:id/pay",
  auth("admin"),
  ah(async (req, res) => {
    const method = req.body?.method;
    if (!["cash", "card"].includes(method)) {
      return res.status(400).json({ error: "Choose how the customer paid: cash or card." });
    }
    const o = await orders.findOne({ id: Number(req.params.id) });
    if (!o || o.parentId) return res.status(404).json({ error: "Order not found" });
    if (o.paid) return res.status(409).json({ error: "This bill has already been paid." });
    const addons = await orders.find({ parentId: o.id }).toArray();
    const bill = billOf(o, addons);
    if (bill.open > 0) {
      return res.status(409).json({
        error: `${bill.open} order${bill.open > 1 ? "s are" : " is"} not served yet. Serve or cancel ${bill.open > 1 ? "them" : "it"} first.`,
      });
    }
    if (bill.total === 0) return res.status(409).json({ error: "There is nothing to pay on this order." });
    const spent = await spendPoints(o, bill);
    if (spent === null) return res.status(409).json({ error: "The customer no longer has enough points. Remove the discount and try again." });
    const done = await orders.findOneAndUpdate(
      { id: o.id, paid: false },
      {
        $set: {
          paid: true,
          paymentMethod: method,
          paidAt: Date.now(),
          paymentId: crypto.randomBytes(5).toString("hex"),
          paidTotal: bill.total,
          discount: bill.discount,
          pointsRedeemed: spent,
          updatedAt: Date.now(),
        },
        $push: { timeline: { $each: [entry("admin", `Payment received (${method}). Thank you!`, true)] } },
      },
      { returnDocument: "after" }
    );
    if (!done) {
      await refundPoints(o, spent);
      return res.status(409).json({ error: "This bill has already been paid." });
    }
    await earnPoints(o, bill.total);
    res.json(staffView(done));
  })
);

// Marks every unpaid main order of a table as paid. Returns { error, status } or { paymentId }.
async function settleTable(table, method) {
  const all = await orders.find({ table }).toArray();
  const mains = all.filter((o) => !o.parentId && !o.paid);
  const groups = mains
    .map((o) => ({ o, bill: billOf(o, all.filter((a) => a.parentId === o.id)) }))
    .filter((g) => g.bill.total > 0 || g.bill.open > 0);
  if (groups.length === 0) return { status: 409, error: "There is nothing to pay for this table." };
  const open = groups.reduce((n, g) => n + g.bill.open, 0);
  if (open > 0) {
    return { status: 409, error: `${open} order${open > 1 ? "s are" : " is"} not served yet. Serve or cancel ${open > 1 ? "them" : "it"} first.` };
  }
  const paymentId = crypto.randomBytes(5).toString("hex");
  const paidAt = Date.now();
  const label = method === "split" ? "split between several people" : method;
  let paidCount = 0;
  for (const g of groups.filter((x) => x.bill.total > 0)) {
    const spent = await spendPoints(g.o, g.bill);
    if (spent === null) continue; // not enough points any more: this bill stays unpaid so staff can fix the discount
    const done = await orders.findOneAndUpdate(
      { id: g.o.id, paid: false },
      {
        $set: {
          paid: true,
          paymentMethod: method,
          paidAt,
          paymentId,
          paidTotal: g.bill.total,
          discount: g.bill.discount,
          pointsRedeemed: spent,
          updatedAt: paidAt,
        },
        $push: { timeline: { $each: [entry("admin", `Payment received (${label}). Thank you!`, true)] } },
      },
      { returnDocument: "after" }
    );
    if (done) {
      paidCount += 1;
      await earnPoints(g.o, g.bill.total);
    } else {
      await refundPoints(g.o, spent);
    }
  }
  if (paidCount === 0) {
    return { status: 409, error: "Nothing could be paid. The bill was already paid, or the customer no longer has enough points." };
  }
  return { paymentId };
}

// What a table owes right now (all unpaid main orders and their add-ons), and whether everything is served
async function tableBill(table) {
  const all = await orders.find({ table }).toArray();
  const groups = all
    .filter((o) => !o.parentId && !o.paid)
    .map((o) => billOf(o, all.filter((a) => a.parentId === o.id)));
  return { total: groups.reduce((s, b) => s + b.total, 0), open: groups.reduce((s, b) => s + b.open, 0) };
}

// Admin: take payment for everything a table owes (all of its unpaid main orders and their add-ons) in one go
app.post(
  "/api/tables/:table/pay",
  auth("admin"),
  ah(async (req, res) => {
    const method = req.body?.method;
    if (!["cash", "card"].includes(method)) {
      return res.status(400).json({ error: "Choose how the customer paid: cash or card." });
    }
    const table = String(req.params.table);
    const sp = await splits.findOne({ table, doneAt: null });
    if (sp && sp.parts.length > 0) {
      return res.status(409).json({ error: "This bill is being paid in shares. Collect the remaining shares instead." });
    }
    const r = await settleTable(table, method);
    if (r.error) return res.status(r.status).json({ error: r.error });
    if (sp) await splits.deleteOne({ id: sp.id });
    res.json({ ok: true, paymentId: r.paymentId });
  })
);

/* ---------------- Split bill ---------------- */

// Admin: start splitting a table's bill between some people
app.post(
  "/api/tables/:table/split",
  auth("admin"),
  ah(async (req, res) => {
    const table = String(req.params.table);
    const people = Number(req.body?.people);
    if (!Number.isInteger(people) || people < 2 || people > 20) {
      return res.status(400).json({ error: "Enter how many people share the bill (2 to 20)." });
    }
    const bill = await tableBill(table);
    if (bill.total <= 0) return res.status(409).json({ error: "There is nothing to pay for this table." });
    if (bill.open > 0) return res.status(409).json({ error: "Serve or cancel the open orders before splitting the bill." });
    const old = await splits.findOne({ table, doneAt: null });
    if (old && old.parts.length > 0) return res.status(409).json({ error: "Some shares are already collected, so the split cannot be changed." });
    if (old) await splits.deleteOne({ id: old.id });
    await splits.insertOne({ id: await nextId("splits"), table, people, parts: [], n: 0, createdAt: Date.now(), doneAt: null, paymentId: null });
    res.json({ ok: true });
  })
);

// Admin: cancel a split (only while no share has been collected)
app.delete(
  "/api/tables/:table/split",
  auth("admin"),
  ah(async (req, res) => {
    const sp = await splits.findOne({ table: String(req.params.table), doneAt: null });
    if (!sp) return res.json({ ok: true });
    if (sp.parts.length > 0) return res.status(409).json({ error: "Some shares are already collected, so the split cannot be cancelled." });
    await splits.deleteOne({ id: sp.id });
    res.json({ ok: true });
  })
);

// Admin: one person pays their share. The last share closes the whole table bill.
app.post(
  "/api/tables/:table/split/pay",
  auth("admin"),
  ah(async (req, res) => {
    const method = req.body?.method;
    if (!["cash", "card"].includes(method)) {
      return res.status(400).json({ error: "Choose how this person paid: cash or card." });
    }
    const table = String(req.params.table);
    const sp = await splits.findOne({ table, doneAt: null });
    if (!sp) return res.status(404).json({ error: "This table has no split bill." });
    const bill = await tableBill(table);
    if (bill.open > 0) return res.status(409).json({ error: "Serve or cancel the open orders first." });
    const collected = sp.parts.reduce((s, p) => s + p.amount, 0);
    let remaining = bill.total - collected;
    if (remaining > 0) {
      const isLast = sp.parts.length >= sp.people - 1;
      const amount = isLast ? remaining : Math.min(remaining, Math.ceil(bill.total / sp.people));
      const upd = await splits.findOneAndUpdate(
        { id: sp.id, doneAt: null, n: sp.n },
        { $inc: { n: 1 }, $push: { parts: { amount, method, at: Date.now() } } },
        { returnDocument: "after" }
      );
      if (!upd) return res.status(409).json({ error: "Another share was just collected. Please check the bill and try again." });
      remaining -= amount;
    }
    if (remaining > 0) return res.json({ ok: true, settled: false, remaining });
    // everything is collected: close the bill
    const r = await settleTable(table, "split");
    if (r.error) return res.status(r.status).json({ error: r.error });
    await splits.updateOne({ id: sp.id }, { $set: { doneAt: Date.now(), paymentId: r.paymentId } });
    res.json({ ok: true, settled: true, paymentId: r.paymentId });
  })
);

/* ---------------- Customers (loyalty, admin) ---------------- */

app.get(
  "/api/customers",
  auth("admin"),
  ah(async (_req, res) => {
    const list = await customers.find({}, { projection: { _id: 0 } }).toArray();
    list.sort((a, b) => (b.lastVisit || b.createdAt) - (a.lastVisit || a.createdAt));
    res.json({ earnPer: EARN_PER, pointValue: POINT_VALUE, customers: list.slice(0, 500) });
  })
);

/* ---------------- Notifications ---------------- */

app.get(
  "/api/notifications",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    const list = await notifications
      .find({ for: req.role }, { projection: { _id: 0 } })
      .sort({ id: -1 })
      .limit(50)
      .toArray();
    res.json(list);
  })
);

app.post(
  "/api/notifications/read",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    await notifications.updateMany({ for: req.role, read: false }, { $set: { read: true } });
    res.json({ ok: true });
  })
);

/* ---------------- Website (after `npm run build`) ---------------- */

// The built website lives one folder up (qr-dine/dist, created by `npm run build` in the frontend)
const dist = path.join(__dirname, "..", "dist");
if (fs.existsSync(path.join(dist, "index.html"))) {
  app.use(express.static(dist));
  // /admin and /kitchen are pages inside the app, so they get index.html too
  app.get("*", (req, res, next) =>
    req.path.startsWith("/api/") ? next() : res.sendFile(path.join(dist, "index.html"))
  );
}

app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

app.use((err, _req, res, _next) => {
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request." });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "That file is too large." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

app.listen(PORT, () => console.log(`API running at http://localhost:${PORT}`));
