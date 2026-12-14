/* ==========================================================================
   SECTION 01 — STORAGE (IndexedDB): projects, blobs, handles, meta
   ========================================================================== */
const DB = {
  name: TEST_MODE ? 'card-layout-studio-test' : 'card-layout-studio',
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ['projects', 'blobs', 'handles', 'meta']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
      };
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('Database blocked by another tab'));
    });
  },
  async tx(store, mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      const r = fn(s);
      if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('aborted'));
    });
  },
  get(store, key) { return this.tx(store, 'readonly', s => s.get(key)); },
  put(store, key, val) { return this.tx(store, 'readwrite', s => s.put(val, key)); },
  del(store, key) { return this.tx(store, 'readwrite', s => s.delete(key)); },
  keys(store) { return this.tx(store, 'readonly', s => s.getAllKeys()); },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  async has(store, key) { return (await this.tx(store, 'readonly', s => s.count(key))) > 0; },
  async clearAll() {
    for (const s of ['projects', 'blobs', 'handles', 'meta']) await this.tx(s, 'readwrite', st => st.clear());
  },
  async estimate() {
    try { return await navigator.storage.estimate(); } catch (e) { return null; }
  },
  async persist() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
      }
    } catch (e) { /* ignore */ }
    return false;
  },
};
