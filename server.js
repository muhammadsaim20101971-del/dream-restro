import express from "express";
import fs from "fs";
import crypto from "crypto";

const app = express();
app.use(express.json({ limit: "50kb" }));

/* ---------------- Config ---------------- */

const DB_FILE = "data.json";
const SESSION_MS = 12 * 60 * 60 * 1000;
// Change these before going live (or set ADMIN_PIN / KITCHEN_PIN environment variables).
const PINS = {
  admin: process.env.ADMIN_PIN || "1234",
  kitchen: process.env.KITCHEN_PIN || "5678",
};

// For now the menu lives here. Later it moves into the database.
const MENU = [
  { id: 1, category: "Burgers", name: "Zinger Burger", price: 650 },
  { id: 2, category: "Burgers", name: "Beef Burger", price: 750 },
  { id: 3, category: "Pizza", name: "Fajita Pizza (M)", price: 1200 },
  { id: 4, category: "Pizza", name: "Tikka Pizza (M)", price: 1250 },
  { id: 5, category: "Karahi & BBQ", name: "Chicken Karahi (Half)", price: 1400 },
  { id: 6, category: "Karahi & BBQ", name: "Seekh Kebab (4 pcs)", price: 800 },
  { id: 7, category: "Drinks", name: "Pepsi 345ml", price: 120 },
  { id: 8, category: "Drinks", name: "Mint Margarita", price: 250 },
  { id: 9, category: "Sides", name: "Fries", price: 300 },
];

/* ---------------- Storage ---------------- */

let db = { orders: [], notifications: [], soldOut: [], nextOrderId: 1, nextNotificationId: 1 };
try {
  db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) };
} catch {
  /* first run */
}
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));

/* ---------------- Helpers ---------------- */

const menuView = () => MENU.map((m) => ({ ...m, available: !db.soldOut.includes(m.id) }));

function timing(o) {
  const hasEta = o.status === "preparing" && o.etaAt;
  return {
    minutesLeft: hasEta ? Math.max(0, Math.ceil((o.etaAt - Date.now()) / 60000)) : null,
    overdue: Boolean(hasEta && Date.now() > o.etaAt),
  };
}

// Full view for admin and kitchen
const staffView = (o) => {
  const { key, ...rest } = o;
  return { ...rest, ...timing(o) };
};

// Limited view for the customer (no internal notes)
const customerView = (o) => ({
  id: o.id,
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

function log(o, by, text, visible = false) {
  o.timeline.push({ at: Date.now(), by, text, visible });
  o.updatedAt = Date.now();
}

function notify(to, type, o, message) {
  db.notifications.push({
    id: db.nextNotificationId++,
    for: to,
    type,
    orderId: o ? o.id : null,
    table: o ? o.table : null,
    message,
    createdAt: Date.now(),
    read: false,
  });
  if (db.notifications.length > 500) db.notifications = db.notifications.slice(-500);
}

function findOrder(req, res) {
  const o = db.orders.find((x) => x.id === Number(req.params.id));
  if (!o) res.status(404).json({ error: "Order not found" });
  return o;
}

function needStatus(o, res, ...allowed) {
  if (!allowed.includes(o.status)) {
    res.status(409).json({ error: `This order is already "${o.status}".` });
    return false;
  }
  return true;
}

const cleanText = (v, max = 300) => String(v ?? "").trim().slice(0, max);

/* ---------------- Auth ---------------- */

const sessions = new Map(); // token -> { role, at }
const failures = new Map(); // ip -> { n, until }

app.post("/api/login", (req, res) => {
  const f = failures.get(req.ip) || { n: 0, until: 0 };
  if (Date.now() < f.until) {
    return res.status(429).json({ error: "Too many attempts. Please try again in a minute." });
  }
  const { role, pin } = req.body || {};
  if (!PINS[role] || String(pin) !== PINS[role]) {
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
  sessions.set(token, { role, at: Date.now() });
  res.json({ token, role });
});

const auth = (...roles) => (req, res, next) => {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  const s = sessions.get(token);
  if (!s || Date.now() - s.at > SESSION_MS) {
    sessions.delete(token);
    return res.status(401).json({ error: "Please log in again." });
  }
  if (!roles.includes(s.role)) return res.status(403).json({ error: "Not allowed." });
  req.role = s.role;
  next();
};

/* ---------------- Menu ---------------- */

app.get("/api/menu", (_req, res) => res.json(menuView()));

app.patch("/api/menu/:id", auth("admin", "kitchen"), (req, res) => {
  const item = MENU.find((m) => m.id === Number(req.params.id));
  if (!item) return res.status(404).json({ error: "Item not found" });
  if (typeof req.body?.available !== "boolean") {
    return res.status(400).json({ error: "available must be true or false" });
  }
  const wasAvailable = !db.soldOut.includes(item.id);
  if (req.body.available) db.soldOut = db.soldOut.filter((id) => id !== item.id);
  else if (wasAvailable) db.soldOut.push(item.id);

  if (req.role === "kitchen" && wasAvailable !== req.body.available) {
    notify(
      "admin",
      "stock",
      null,
      `Kitchen marked "${item.name}" as ${req.body.available ? "available" : "sold out"}.`
    );
  }
  save();
  res.json(menuView());
});

/* ---------------- Orders: customer ---------------- */

app.post("/api/orders", (req, res) => {
  const { table, items, note } = req.body || {};
  if (!/^[A-Za-z0-9-]{1,10}$/.test(String(table || ""))) {
    return res.status(400).json({ error: "Invalid table" });
  }
  if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
    return res.status(400).json({ error: "Your cart is empty." });
  }

  const lines = [];
  for (const it of items) {
    const m = MENU.find((x) => x.id === it.id);
    const qty = Number(it.qty);
    if (!m || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      return res.status(400).json({ error: "Invalid item in cart." });
    }
    if (db.soldOut.includes(m.id)) {
      return res.status(409).json({ error: `Sorry, "${m.name}" is currently sold out.` });
    }
    lines.push({ id: m.id, name: m.name, price: m.price, qty });
  }

  const order = {
    id: db.nextOrderId++,
    key: crypto.randomBytes(6).toString("hex"),
    table: String(table),
    items: lines,
    note: cleanText(note),
    adminNote: "",
    total: lines.reduce((s, l) => s + l.price * l.qty, 0),
    status: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sentToKitchenAt: null,
    etaMinutes: null,
    etaAt: null,
    readyAt: null,
    cancelReason: "",
    timeline: [],
  };
  log(order, "customer", "Order placed", true);
  db.orders.push(order);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  notify("admin", "new_order", order, `New order from Table ${order.table} (${count} items).`);
  save();
  res.status(201).json({ ...customerView(order), key: order.key });
});

app.get("/api/orders/:id", (req, res) => {
  const o = db.orders.find((x) => x.id === Number(req.params.id));
  if (!o || o.key !== req.query.key) return res.status(404).json({ error: "Order not found" });
  res.json(customerView(o));
});

/* ---------------- Orders: staff ---------------- */

app.get("/api/orders", auth("admin", "kitchen"), (req, res) => {
  let list = [...db.orders].reverse();
  if (req.role === "kitchen") {
    list = list.filter((o) => ["in_kitchen", "preparing", "ready"].includes(o.status));
  } else {
    list = list.slice(0, 200);
  }
  res.json(list.map(staffView));
});

// Admin: approve the order and send it to the kitchen
app.post("/api/orders/:id/send-to-kitchen", auth("admin"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "pending")) return;
  o.status = "in_kitchen";
  o.adminNote = cleanText(req.body?.note);
  o.sentToKitchenAt = Date.now();
  log(o, "admin", "Sent to the kitchen" + (o.adminNote ? ` (note: ${o.adminNote})` : ""));
  o.timeline[o.timeline.length - 1].visible = false;
  log(o, "admin", "Your order has been sent to the kitchen.", true);
  notify("kitchen", "new_ticket", o, `New ticket: Table ${o.table}.${o.adminNote ? " Note: " + o.adminNote : ""}`);
  save();
  res.json(staffView(o));
});

// Admin: reject or cancel
app.post("/api/orders/:id/reject", auth("admin"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "pending", "in_kitchen", "preparing")) return;
  const reason = cleanText(req.body?.reason);
  if (!reason) return res.status(400).json({ error: "Please give a reason." });
  const wasInKitchen = o.status !== "pending";
  o.status = "cancelled";
  o.cancelReason = reason;
  log(o, "admin", `Order cancelled: ${reason}`, true);
  if (wasInKitchen) notify("kitchen", "cancelled", o, `Table ${o.table} order was cancelled: ${reason}`);
  save();
  res.json(staffView(o));
});

// Admin: mark served
app.post("/api/orders/:id/serve", auth("admin"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "ready")) return;
  o.status = "served";
  log(o, "admin", "Served. Enjoy your meal!", true);
  save();
  res.json(staffView(o));
});

// Kitchen: accept with an estimated time
app.post("/api/orders/:id/accept", auth("kitchen"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "in_kitchen")) return;
  const minutes = Number(req.body?.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
    return res.status(400).json({ error: "Minutes must be between 1 and 120." });
  }
  o.status = "preparing";
  o.etaMinutes = minutes;
  o.etaAt = Date.now() + minutes * 60000;
  log(o, "kitchen", `Accepted. Estimated time: ${minutes} min`);
  o.timeline[o.timeline.length - 1].visible = false;
  log(o, "kitchen", `The kitchen is preparing your order. Estimated time: about ${minutes} min.`, true);
  notify("admin", "kitchen_accepted", o, `Table ${o.table}: kitchen accepted. Ready in about ${minutes} min.`);
  save();
  res.json(staffView(o));
});

// Kitchen: add delay
app.post("/api/orders/:id/delay", auth("kitchen"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "preparing")) return;
  const extra = Number(req.body?.extraMinutes);
  if (!Number.isInteger(extra) || extra < 1 || extra > 60) {
    return res.status(400).json({ error: "Extra minutes must be between 1 and 60." });
  }
  const reason = cleanText(req.body?.reason, 150);
  o.etaAt = Math.max(o.etaAt, Date.now()) + extra * 60000;
  o.etaMinutes = (o.etaMinutes || 0) + extra;
  log(o, "kitchen", `Delay: +${extra} min${reason ? ` (${reason})` : ""}`, true);
  notify("admin", "delay", o, `Table ${o.table}: delayed by ${extra} min${reason ? ` (${reason})` : ""}.`);
  save();
  res.json(staffView(o));
});

// Kitchen: report a problem to the admin (internal, not shown to the customer)
app.post("/api/orders/:id/issue", auth("kitchen"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "in_kitchen", "preparing")) return;
  const message = cleanText(req.body?.message, 200);
  if (!message) return res.status(400).json({ error: "Please describe the issue." });
  log(o, "kitchen", `Issue: ${message}`);
  notify("admin", "issue", o, `Table ${o.table}: ${message}`);
  save();
  res.json(staffView(o));
});

// Kitchen: food is ready
app.post("/api/orders/:id/ready", auth("kitchen"), (req, res) => {
  const o = findOrder(req, res);
  if (!o || !needStatus(o, res, "preparing")) return;
  o.status = "ready";
  o.readyAt = Date.now();
  log(o, "kitchen", "Your order is ready and will be at your table shortly.", true);
  notify("admin", "ready", o, `Table ${o.table}: order is ready to serve.`);
  save();
  res.json(staffView(o));
});

/* ---------------- Notifications ---------------- */

app.get("/api/notifications", auth("admin", "kitchen"), (req, res) => {
  const list = db.notifications.filter((n) => n.for === req.role).slice(-50).reverse();
  res.json(list);
});

app.post("/api/notifications/read", auth("admin", "kitchen"), (req, res) => {
  db.notifications.forEach((n) => {
    if (n.for === req.role) n.read = true;
  });
  save();
  res.json({ ok: true });
});

app.listen(3001, () => console.log("API running at http://localhost:3001"));