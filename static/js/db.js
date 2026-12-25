/* Fynex - storage on this device (IndexedDB). No login and no server database: transactions, budgets and settings
   live only in this browser on this device until the user deletes them (Settings > Delete all my data).

   Database "fynex", version 1:
     transactions  { id, type: "expense" | "income", amount, category, date "YYYY-MM-DD", note, demo? }
     settings      { key, value }   keys: "budgets" { category: limit }, "balance" (current account balance),
                                    "history" { "YYYY-MM": { spending, income, useHistory? } } (starting history)
                                    "goal"    { name, target, saved, month } (savings goal; never sent to the server) */
"use strict";

const FDB = (() => {
  const NAME = "fynex", VERSION = 1;
  let opening = null;

  function open() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("This browser cannot store data on this device (IndexedDB is not available).")); return; }
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("transactions")) db.createObjectStore("transactions", { keyPath: "id" });
        if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); opening = null; };   // another tab is deleting the data: let it
        resolve(db);
      };
      req.onerror = () => { opening = null; reject(req.error || new Error("Could not open the data on this device.")); };
    });
    return opening;
  }

  /** Run `fn(store)` in one IndexedDB transaction; resolves with the request's result when the transaction completes. */
  async function run(stores, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result;
      const req = fn(Array.isArray(stores) ? stores.map((s) => tx.objectStore(s)) : tx.objectStore(stores));
      if (req && "onsuccess" in req) req.onsuccess = () => { result = req.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Saving was cancelled."));
    });
  }

  const all = (store) => run(store, "readonly", (s) => s.getAll());
  const put = (store, value) => run(store, "readwrite", (s) => s.put(value));
  const putMany = (store, values) => run(store, "readwrite", (s) => { values.forEach((v) => s.put(v)); });
  const remove = (store, key) => run(store, "readwrite", (s) => s.delete(key));
  const removeMany = (store, keys) => run(store, "readwrite", (s) => { keys.forEach((k) => s.delete(k)); });

  async function get(key, fallback = null) {
    const row = await run("settings", "readonly", (s) => s.get(key));
    return row === undefined ? fallback : row.value;
  }
  const set = (key, value) => put("settings", { key, value });
  const unset = (key) => remove("settings", key);

  /** Replace everything with a backup, in one transaction (all or nothing). */
  function replaceAll(transactions, settings) {
    return run(["transactions", "settings"], "readwrite", ([t, s]) => {
      t.clear(); s.clear();
      transactions.forEach((x) => t.put(x));
      Object.entries(settings).forEach(([key, value]) => { if (value !== null && value !== undefined) s.put({ key, value }); });
    });
  }

  /** Delete the whole database from this device. */
  async function destroy() {
    try { (await open()).close(); } catch (e) { /* nothing to close */ }
    opening = null;
    return new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error || new Error("Could not delete the data."));
    });
  }

  const newId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `t-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  return { NAME, open, all, put, putMany, remove, removeMany, get, set, unset, replaceAll, destroy, newId };
})();
