/* Trim Bench — local storage for the History list (IndexedDB, on this computer only).
   projects: one record per recording you've worked on (cuts, titles, tags, settings)
   audio:    the original audio file, so a recording can be reopened without the source
   kv:       small settings (e.g. the remembered export folder) */
(function (root) {
  "use strict";
  const DB = "trimbench", VERSION = 2, MAX_PROJECTS = 25;
  let dbp = null;

  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const rq = indexedDB.open(DB, VERSION);
        rq.onupgradeneeded = () => {
          const d = rq.result;
          if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
          if (!d.objectStoreNames.contains("projects")) d.createObjectStore("projects", { keyPath: "id" });
          if (!d.objectStoreNames.contains("audio")) d.createObjectStore("audio");
        };
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => { dbp = null; reject(rq.error); };
        rq.onblocked = () => { dbp = null; reject(new Error("storage is busy in another Trim Bench window")); };
      });
    }
    return dbp;
  }

  async function run(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(store, mode);
      let out;
      const rq = fn(tx.objectStore(store));
      if (rq) rq.onsuccess = () => { out = rq.result; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("storage write was aborted (disk full?)"));
    });
  }

  const api = {
    kvGet: (k) => run("kv", "readonly", (s) => s.get(k)),
    kvSet: (k, v) => run("kv", "readwrite", (s) => s.put(v, k)),
    get: (id) => run("projects", "readonly", (s) => s.get(id)),
    put: (rec) => run("projects", "readwrite", (s) => s.put(rec)),
    getAudio: (id) => run("audio", "readonly", (s) => s.get(id)),
    putAudio: (id, blob) => run("audio", "readwrite", (s) => s.put(blob, id)),
    async list() {
      const all = (await run("projects", "readonly", (s) => s.getAll())) || [];
      return all.sort((a, b) => (b.updated || 0) - (a.updated || 0));
    },
    async remove(id) {
      await run("projects", "readwrite", (s) => s.delete(id));
      await run("audio", "readwrite", (s) => s.delete(id));
    },
    async clear() {
      await run("projects", "readwrite", (s) => s.clear());
      await run("audio", "readwrite", (s) => s.clear());
    },
    // keep the newest MAX_PROJECTS recordings
    async prune(keepId) {
      const all = await api.list();
      for (const rec of all.slice(MAX_PROJECTS)) if (rec.id !== keepId) await api.remove(rec.id);
    },
    newId: () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    MAX_PROJECTS,
  };
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* not available */ }
  root.TBHistory = api;
})(typeof self !== "undefined" ? self : globalThis);
