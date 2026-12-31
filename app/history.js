/* Trim Bench — local storage for the History list (IndexedDB, on this computer only).
   projects: one record per recording or mix you've worked on (cuts, titles, tags, settings)
   audio:    the original audio files, so they can be reopened without the source. A recording's audio has the
             recording's own id. A mix lists the audio it uses (recs[].aid), which other entries may use too.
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

  // Deletes audio that no entry uses any more. use: audio that's in use right now, whether or not an entry says so
  const DAY = 864e5;
  async function sweep(use = []) {
    const need = new Set(use);
    for (const p of await api.list()) { need.add(p.id); if(p.videoAid) need.add(p.videoAid); for (const r of p.recs || []) if (r.aid) need.add(r.aid); }
    for (const id of (await run("audio", "readonly", (s) => s.getAllKeys())) || []) {
      // Something newer may belong to another window that hasn't saved its entry yet. Ids start with the time (see newId).
      if (!need.has(id) && Date.now() - parseInt(String(id).slice(0, 8), 36) > DAY) await run("audio", "readwrite", (s) => s.delete(id));
    }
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
    // the audio goes too, unless another entry uses it
    async remove(id) {
      const rec = await api.get(id), mine = [id,rec?.videoAid,...(rec?.recs || []).map((r) => r.aid)].filter(Boolean);
      await run("projects", "readwrite", (s) => s.delete(id));
      const rest = await api.list(), used = new Set(rest.flatMap((p) => [p.id,p.videoAid,...(p.recs || []).map((r) => r.aid)]));
      for (const a of mine) if (!used.has(a)) await run("audio", "readwrite", (s) => s.delete(a));
    },
    async clear() {
      await run("projects", "readwrite", (s) => s.clear());
      await run("audio", "readwrite", (s) => s.clear());
    },
    // Named snapshots stay until explicitly removed and share their sources.
    async prune(open, use) {
      const all = (await api.list()).filter((p) => !p.snapshot);
      for (const rec of all.slice(MAX_PROJECTS)) if (!open.includes(rec.id)) await api.remove(rec.id);
      await sweep(use);
    },
    newId: () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    MAX_PROJECTS,
  };
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* not available */ }
  root.TBHistory = api;
})(typeof self !== "undefined" ? self : globalThis);
