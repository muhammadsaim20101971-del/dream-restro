import "dotenv/config";
import express from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { MongoClient } from "mongodb";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set("trust proxy", 1); // so the login rate limit sees the real visitor IP on Render
app.use(express.json({ limit: "50kb" }));

/* ---------------- Config ---------------- */

const PORT = process.env.PORT || 3001;
const SESSION_MS = 12 * 60 * 60 * 1000;
const PINS = {
  admin: process.env.ADMIN_PIN || "1234",
  kitchen: process.env.KITCHEN_PIN || "5678",
};
if (process.env.NODE_ENV === "production" && (!process.env.ADMIN_PIN || !process.env.KITCHEN_PIN)) {
  console.warn("WARNING: ADMIN_PIN / KITCHEN_PIN are not set, so the default PINs are in use. Set them before going live.");
}

// For now the menu lives here. Only the sold-out flags are stored in the database.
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

/* ---------------- Database (MongoDB Atlas) ---------------- */

if (!process.env.MONGODB_URI) {
  console.error("MONGODB_URI is missing. Add it to your .env file (or to the Environment settings on Render).");
  process.exit(1);
}
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  await client.db("admin").command({ ping: 1 });
} catch (e) {
  console.error("Could not connect to MongoDB:", e.message);
  console.error("Check the connection string, the database user's password, and Network Access in Atlas.");
  process.exit(1);
}
const mdb = client.db(process.env.MONGODB_DB || "qrdine");
const orders = mdb.collection("orders");
const notifications = mdb.collection("notifications");
const sessions = mdb.collection("sessions");
const counters = mdb.collection("counters");
const settings = mdb.collection("settings");

await Promise.all([
  orders.createIndex({ id: 1 }, { unique: true }),
  orders.createIndex({ status: 1, createdAt: -1 }),
  notifications.createIndex({ for: 1, id: -1 }),
  sessions.createIndex({ createdAt: 1 }, { expireAfterSeconds: SESSION_MS / 1000 }),
  // keep the notifications collection small: drop anything older than 7 days
  notifications.deleteMany({ createdAt: { $lt: Date.now() - 7 * 24 * 60 * 60 * 1000 } }),
]);
console.log("Connected to MongoDB, database:", mdb.databaseName);

// Atomic counters, so two orders can never get the same number
async function nextId(name) {
  const doc = await counters.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" }
  );
  return doc.seq;
}

async function getSoldOut() {
  const doc = await settings.findOne({ _id: "soldOut" });
  return doc?.ids || [];
}

async function menuView() {
  const soldOut = await getSoldOut();
  return MENU.map((m) => ({ ...m, available: !soldOut.includes(m.id) }));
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
    if (!s || Date.now() - s.createdAt.getTime() > SESSION_MS) {
      return res.status(401).json({ error: "Please log in again." });
    }
    if (!roles.includes(s.role)) return res.status(403).json({ error: "Not allowed." });
    req.role = s.role;
    next();
  });

/* ---------------- Menu ---------------- */

app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.get("/api/menu", ah(async (_req, res) => res.json(await menuView())));

app.patch(
  "/api/menu/:id",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    const item = MENU.find((m) => m.id === Number(req.params.id));
    if (!item) return res.status(404).json({ error: "Item not found" });
    if (typeof req.body?.available !== "boolean") {
      return res.status(400).json({ error: "available must be true or false" });
    }
    const wasAvailable = !(await getSoldOut()).includes(item.id);
    await settings.updateOne(
      { _id: "soldOut" },
      req.body.available ? { $pull: { ids: item.id } } : { $addToSet: { ids: item.id } },
      { upsert: true }
    );
    if (req.role === "kitchen" && wasAvailable !== req.body.available) {
      await notify(
        "admin",
        "stock",
        null,
        `Kitchen marked "${item.name}" as ${req.body.available ? "available" : "sold out"}.`
      );
    }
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
    if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
      return res.status(400).json({ error: "Your cart is empty." });
    }

    const soldOut = await getSoldOut();
    const lines = [];
    for (const it of items) {
      const m = MENU.find((x) => x.id === it.id);
      const qty = Number(it.qty);
      if (!m || !Number.isInteger(qty) || qty < 1 || qty > 20) {
        return res.status(400).json({ error: "Invalid item in cart." });
      }
      if (soldOut.includes(m.id)) {
        return res.status(409).json({ error: `Sorry, "${m.name}" is currently sold out.` });
      }
      lines.push({ id: m.id, name: m.name, price: m.price, qty });
    }

    const now = Date.now();
    const order = {
      id: await nextId("orders"),
      key: crypto.randomBytes(6).toString("hex"),
      table: String(table),
      items: lines,
      note: cleanText(note),
      adminNote: "",
      total: lines.reduce((s, l) => s + l.price * l.qty, 0),
      status: "pending",
      createdAt: now,
      updatedAt: now,
      sentToKitchenAt: null,
      etaMinutes: null,
      etaAt: null,
      readyAt: null,
      cancelReason: "",
      timeline: [entry("customer", "Order placed", true)],
    };
    await orders.insertOne(order);
    const count = lines.reduce((s, l) => s + l.qty, 0);
    await notify("admin", "new_order", order, `New order from Table ${order.table} (${count} items).`);
    res.status(201).json({ ...customerView(order), key: order.key });
  })
);

app.get(
  "/api/orders/:id",
  ah(async (req, res) => {
    const o = await orders.findOne({ id: Number(req.params.id), key: String(req.query.key || "") });
    if (!o) return res.status(404).json({ error: "Order not found" });
    res.json(customerView(o));
  })
);

/* ---------------- Orders: staff ---------------- */

app.get(
  "/api/orders",
  auth("admin", "kitchen"),
  ah(async (req, res) => {
    const filter = req.role === "kitchen" ? { status: { $in: ["in_kitchen", "preparing", "ready"] } } : {};
    const list = await orders.find(filter).sort({ createdAt: -1 }).limit(200).toArray();
    res.json(list.map(staffView));
  })
);

// Admin: approve the order and send it to the kitchen
app.post(
  "/api/orders/:id/send-to-kitchen",
  auth("admin"),
  ah(async (req, res) => {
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
    await notify("kitchen", "new_ticket", o, `New ticket: Table ${o.table}.${note ? " Note: " + note : ""}`);
    res.json(staffView(o));
  })
);

// Admin: reject or cancel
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
      await notify("kitchen", "cancelled", o, `Table ${o.table} order was cancelled: ${reason}`);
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
    await notify("admin", "kitchen_accepted", o, `Table ${o.table}: kitchen accepted. Ready in about ${minutes} min.`);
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
    await notify("admin", "delay", o, `Table ${o.table}: delayed by ${extra} min${reason ? ` (${reason})` : ""}.`);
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
    await notify("admin", "issue", o, `Table ${o.table}: ${message}`);
    res.json(staffView(o));
  })
);

// Kitchen: food is ready
app.post(
  "/api/orders/:id/ready",
  auth("kitchen"),
  ah(async (req, res) => {
    const r = await transition(Number(req.params.id), ["preparing"], { status: "ready", readyAt: Date.now() }, [
      entry("kitchen", "Your order is ready and will be at your table shortly.", true),
    ]);
    const o = outcome(res, r);
    if (!o) return;
    await notify("admin", "ready", o, `Table ${o.table}: order is ready to serve.`);
    res.json(staffView(o));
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

const dist = path.join(__dirname, "dist");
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
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

app.listen(PORT, () => console.log(`API running at http://localhost:${PORT}`));