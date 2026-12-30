/* One sealed JSON document of tables in Render Key Value (no dependencies). Used by leads.js, sales.js and clone.js.
 * The free Key Value keeps nothing on disk, so every changed row is also logged as "<TAG>_ROW <ciphertext>" and the whole
 * document as "<TAG>_BACKUP <ciphertext>" (at most every 10 minutes). To restore, put the newest <TAG>_BACKUP text in the
 * env var of the same name.
 */
'use strict';
const crypto = require('crypto');

module.exports = function makeDocStore({ kv, kvGet, seal, open, key, name, tables }) {
  const TAG = name.toUpperCase(), BACKUP = TAG + '_BACKUP';
  let db = null, loading = null, lastBackup = 0;

  function load() {
    if (db) return Promise.resolve(db);
    if (!loading) loading = (async () => {
      let d = null;
      // A failed read must stop here, so an empty document is never saved over the real one.
      try { const raw = await kvGet(key); if (raw) d = open(raw); }
      catch (e) { console.log('[' + name + '] kv read failed: ' + e.message); throw new Error('Waking up. Try again in a minute.'); }
      if (!d && process.env[BACKUP]) { try { d = open(process.env[BACKUP]); console.log('[' + name + '] restored from ' + BACKUP); } catch (e) { console.log('[' + name + '] backup unreadable'); } }
      d = d || { v: 1 };
      tables.forEach(t => { if (!Array.isArray(d[t])) d[t] = []; });
      db = d;
      console.log('[' + name + '] loaded: ' + tables.map(t => t + ' ' + db[t].length).join(', '));
      return db;
    })().finally(() => { loading = null; });
    return loading;
  }
  async function save(table, row) {
    const sealed = seal(db);
    if (row) console.log(TAG + '_ROW ' + seal({ table, row }));
    if (Date.now() - lastBackup > 10 * 60e3) { lastBackup = Date.now(); console.log(BACKUP + ' ' + sealed); }
    try { await kv(['SET', key, sealed]); } catch (e) { console.log('[' + name + '] kv write failed: ' + e.message); }
  }
  // If the free Key Value restarts empty while this service is up, put the data back.
  setInterval(async () => { if (!db) return; try { if (String(await kv(['EXISTS', key])) === '0') await save(); } catch (e) {} }, 5 * 60e3).unref();

  const api = {
    load, save, onAdd: null,
    all: table => db[table],
    add: async (table, row) => { const r = Object.assign({ id: crypto.randomUUID(), created_at: new Date().toISOString() }, row); db[table].push(r); await save(table, r); if (api.onAdd) api.onAdd(table, r); return r; },
    find: (table, id) => db[table].find(r => r.id === id),
    recent: (table, hours, test) => db[table].filter(r => Date.parse(r.created_at) >= Date.now() - hours * 3600e3 && (!test || test(r))).length,
    newest: (table, n) => db[table].slice(-n).reverse().map(r => { const o = Object.assign({}, r); delete o.ip; return o; })
  };
  return api;
};
