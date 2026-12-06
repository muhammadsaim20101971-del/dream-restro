// Run with:  node test-db.js
// Checks the MongoDB Atlas connection on its own and says what is wrong in plain words.
import "dotenv/config";
import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI;
console.log("Node version:", process.version);

if (!uri) {
  console.log("\nPROBLEM: MONGODB_URI was not found.");
  console.log("Make sure the file is named exactly  .env  (not .env.txt), is inside the qr-dine folder,");
  console.log("and has a line like:  MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.xxxx.mongodb.net/?retryWrites=true&w=majority");
  process.exit(1);
}

// Show the connection string with the password hidden
const safe = uri.replace(/\/\/([^:]+):([^@]*)@/, (_m, user) => `//${user}:*****@`);
console.log("Connection string:", safe);
if (uri.includes("<") || uri.includes(">")) {
  console.log("\nPROBLEM: the connection string still contains < or >. Replace <password> with your real password, without the brackets.");
  process.exit(1);
}
if (/^["']|["']$/.test(uri)) {
  console.log("\nPROBLEM: remove the quotes around the connection string in .env.");
  process.exit(1);
}

try {
  const res = await fetch("https://api.ipify.org");
  console.log("Your public IP right now:", (await res.text()).trim(), "(it must be allowed in Atlas > Network Access)");
} catch {
  console.log("Could not look up your public IP (no internet?).");
}

console.log("\nConnecting to Atlas (up to 10 seconds)...");
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  await client.db("admin").command({ ping: 1 });
  console.log("\nSUCCESS: connected to MongoDB Atlas. You can now run  npm start");
} catch (e) {
  const msg = String(e.message || e);
  console.log("\nFAILED:", msg, "\n");
  if (/bad auth|authentication failed/i.test(msg)) {
    console.log("Reason: wrong username or password. In Atlas > Database Access, edit the user and set a new password");
    console.log("(letters and numbers only), then put the same password in .env.");
  } else if (/ENOTFOUND|querySrv|ECONNREFUSED.*27017|EAI_AGAIN/i.test(msg)) {
    console.log("Reason: your computer could not find the Atlas address (DNS or internet problem).");
    console.log("Try another network (for example your phone's hotspot) or set DNS to 8.8.8.8.");
  } else if (/ssl|tls|alert|ETIMEDOUT|timed out|Server selection/i.test(msg)) {
    console.log("Most likely reason: Atlas is blocking this computer's IP address.");
    console.log("Fix: Atlas > Security > Network Access > Add IP Address > Allow Access From Anywhere (0.0.0.0/0) > Confirm.");
    console.log("Wait until its status says Active (1-2 minutes), then run  node test-db.js  again.");
    console.log("If it still fails, try your phone's hotspot: some internet providers block Atlas.");
  } else {
    console.log("Send this message to Claude so it can help.");
  }
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}