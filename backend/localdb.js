// A tiny file-based stand-in for MongoDB, used only for development on your own computer
// when Atlas is not available. It supports just the operations that server.js uses and keeps
// everything in one JSON file (local-data.json). A live server never uses this.
import fs from "fs";
import crypto from "crypto";

const matches = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => {
    const v = doc[key] ?? null; // a missing field matches null, like MongoDB
    if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, x]) => {
        if (op === "$in") return x.includes(v);
        if (op === "$lt") return v !== null && v < x;
        if (op === "$lte") return v !== null && v <= x;
        if (op === "$gt") return v !== null && v > x;
        if (op === "$gte") return v !== null && v >= x;
        throw new Error("Unsupported filter in local storage: " + op);
      });
    }
    return v === cond;
  });

function applyUpdate(doc, update) {
  for (const [op, fields] of Object.entries(update)) {
    for (const [key, val] of Object.entries(fields)) {
      if (op === "$set") doc[key] = val;
      else if (op === "$inc") doc[key] = (doc[key] || 0) + val;
      else if (op === "$push") {
        doc[key] = doc[key] || [];
        if (val && val.$each) doc[key].push(...structuredClone(val.$each));
        else doc[key].push(structuredClone(val));
      } else if (op === "$pull") doc[key] = (doc[key] || []).filter((x) => x !== val);
      else if (op === "$addToSet") {
        doc[key] = doc[key] || [];
        if (!doc[key].includes(val)) doc[key].push(val);
      } else throw new Error("Unsupported update in local storage: " + op);
    }
  }
}

class LocalCollection {
  constructor(db, name) {
    this.db = db;
    this.name = name;
  }
  get docs() {
    return (this.db.data[this.name] ||= []);
  }
  out(doc, options = {}) {
    const copy = structuredClone(doc);
    if (options.projection && options.projection._id === 0) delete copy._id;
    return copy;
  }
  async createIndex() {
    return "ok";
  }
  async deleteMany(filter) {
    const before = this.docs.length;
    this.db.data[this.name] = this.docs.filter((d) => !matches(d, filter));
    if (this.docs.length !== before) this.db.save();
    return {};
  }
  async deleteOne(filter) {
    const i = this.docs.findIndex((d) => matches(d, filter));
    if (i >= 0) {
      this.docs.splice(i, 1);
      this.db.save();
    }
    return {};
  }
  async insertOne(doc) {
    if (doc._id === undefined) doc._id = crypto.randomUUID();
    if (doc.id !== undefined && this.docs.some((d) => d.id === doc.id)) {
      throw new Error(`Duplicate id ${doc.id} in ${this.name}`);
    }
    this.docs.push(structuredClone(doc));
    this.db.save();
    return { insertedId: doc._id };
  }
  async findOne(filter, options = {}) {
    const doc = this.docs.find((d) => matches(d, filter));
    return doc ? this.out(doc, options) : null;
  }
  find(filter = {}, options = {}) {
    let rows = this.docs.filter((d) => matches(d, filter)).map((d) => this.out(d, options));
    const cursor = {
      sort(spec) {
        const [[key, dir]] = Object.entries(spec);
        rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
        return cursor;
      },
      limit(n) {
        rows = rows.slice(0, n);
        return cursor;
      },
      async toArray() {
        return rows;
      },
    };
    return cursor;
  }
  _target(filter, upsert) {
    let doc = this.docs.find((d) => matches(d, filter));
    if (!doc && upsert) {
      doc = {};
      if (filter._id !== undefined) doc._id = filter._id;
      this.docs.push(doc);
    }
    return doc;
  }
  async findOneAndUpdate(filter, update, options = {}) {
    const doc = this._target(filter, options.upsert);
    if (!doc) return null;
    applyUpdate(doc, update);
    this.db.save();
    return this.out(doc);
  }
  async updateOne(filter, update, options = {}) {
    const doc = this._target(filter, options.upsert);
    if (doc) {
      applyUpdate(doc, update);
      this.db.save();
    }
    return {};
  }
  async updateMany(filter, update) {
    const hits = this.docs.filter((d) => matches(d, filter));
    hits.forEach((d) => applyUpdate(d, update));
    if (hits.length) this.db.save();
    return {};
  }
}

export class LocalDb {
  constructor(file) {
    this.file = file;
    this.databaseName = file;
    this.data = {};
    this.collections = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && parsed.collections) this.data = parsed.collections;
    } catch {
      /* first run, or unreadable file: start empty */
    }
  }
  collection(name) {
    return (this.collections[name] ||= new LocalCollection(this, name));
  }
  save() {
    const text = JSON.stringify({ collections: this.data }, null, 2);
    const tmp = this.file + ".tmp";
    try {
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, this.file);
    } catch {
      // Some Windows setups (OneDrive, antivirus) block the rename, so write directly instead
      fs.writeFileSync(this.file, text);
    }
  }
}
