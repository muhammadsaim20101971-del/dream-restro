// One-off cleanup: removes finished orders that are still waiting in "Bills to collect"
// (and their add-ons) from local-data.json. Everything else (menu, other orders) stays.
//
// 1) Stop the backend (Ctrl + C)   2) node clear-old-bills.js   3) Start the backend again
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const file = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), "local-data.json");
if (!fs.existsSync(file)) {
  console.log("Could not find " + file + ". Nothing to clean.");
  process.exit(0);
}

const raw = fs.readFileSync(file, "utf8");
const data = JSON.parse(raw);
const orders = data.collections?.orders || [];

const addonsOf = (id) => orders.filter((a) => a.parentId === id);
const isUnpaidBill = (o) =>
  !o.parentId &&
  !o.paid &&
  (o.status === "served" || (o.status === "cancelled" && addonsOf(o.id).some((a) => a.status === "served")));

const remove = new Set();
orders.filter(isUnpaidBill).forEach((o) => {
  remove.add(o.id);
  addonsOf(o.id).forEach((a) => remove.add(a.id));
});

if (remove.size === 0) {
  console.log("No old unpaid bills found. Nothing changed.");
  process.exit(0);
}

const backup = file.replace(/\.json$/, "") + ".backup-" + Date.now() + ".json";
fs.writeFileSync(backup, raw);
data.collections.orders = orders.filter((o) => !remove.has(o.id));
fs.writeFileSync(file, JSON.stringify(data, null, 2));
console.log(`Removed ${remove.size} old order(s) from the bill list.`);
console.log("Backup saved as: " + backup);