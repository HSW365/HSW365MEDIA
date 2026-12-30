/* Memory for the HSW365 clone agent (HSW365/clone-agent), on the free HSW365 helper.
 *   POST /clone {op, ...}   needs the x-clone-key header (CLONE_STORE_KEY on both services)
 * Holds projects, facts and memories in one sealed document (docstore.js). Nothing is ever deleted to make room:
 * when the document is full, saving stops with a clear message.
 */
'use strict';
const crypto = require('crypto');
const MAX = 8 * 1024 * 1024;
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
const num = (v, d, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d; };
const STOP = new Set('a an and are at be by do for from i in is it me my of on or that the this to was we what when where which who with you your'.split(' '));

module.exports = function makeClone({ store }) {
  const P = 'projects', F = 'facts', M = 'memories';
  const bySlug = s => store.all(P).find(p => p.slug === s) || null;
  const pid = s => { if (!s) return null; const p = bySlug(s); return p ? p.id : null; };
  const rank = (a, b) => (b.importance || 0) - (a.importance || 0) || String(b.created_at).localeCompare(String(a.created_at));
  function room(row) { if (JSON.stringify(store.all(M)).length + JSON.stringify(row).length > MAX) throw new Error('Memory is full. Nothing was deleted, but this was not saved.'); return row; }

  const OPS = {
    'projects.list': b => store.all(P).filter(p => !b.status || p.status === b.status).sort((a, c) => a.name.localeCompare(c.name)),
    'projects.get': b => bySlug(b.slug),
    'projects.upsert': async b => {
      if (!b.slug || !b.name) throw new Error('slug and name are required to register a project');
      const v = {}; ['slug', 'name', 'category', 'status', 'repo', 'stack', 'summary'].forEach(k => { if (b[k] !== undefined) v[k] = b[k] === null ? null : str(b[k], 4000); });
      const p = bySlug(v.slug);
      if (!p) return store.add(P, v);
      Object.assign(p, v, { updated_at: new Date().toISOString() }); await store.save(P, p); return p;
    },
    'facts.list': b => { const id = pid(b.slug); return id ? store.all(F).filter(f => f.project_id === id).sort((a, c) => a.entity_key.localeCompare(c.entity_key)) : []; },
    'facts.upsert': async b => {
      const id = pid(b.slug); if (!id) throw new Error(`Unknown project slug "${str(b.slug, 80)}"; register it first via /projects`);
      const v = { project_id: id, entity_key: str(b.key, 200), entity_value: str(b.value, 4000), entity_type: str(b.type || 'fact', 40), is_sensitive: b.sensitive === true };
      if (!v.entity_key || !v.entity_value) throw new Error('projectSlug, entityKey, and entityValue are required');
      const f = store.all(F).find(x => x.project_id === id && x.entity_key === v.entity_key);
      if (!f) return store.add(F, v);
      if (f.entity_value !== v.entity_value) (f.history = f.history || []).push({ value: f.entity_value, until: new Date().toISOString() });
      Object.assign(f, v); await store.save(F, f); return f;
    },
    'memories.add': b => {
      if (!b.title || !b.content) throw new Error('title and content are required to save a memory');
      return store.add(M, room({ title: str(b.title, 300), content: str(b.content, 20000), category: str(b.category || 'general', 60), tags: (Array.isArray(b.tags) ? b.tags : []).slice(0, 30).map(t => str(t, 60)),
        source: str(b.source || 'manual', 60), project_id: pid(b.projectSlug), entity_type: str(b.entityType || 'note', 40), importance: Math.max(1, num(b.importance, 3, 5)), status: str(b.status || 'open', 40),
        metadata: b.metadata && typeof b.metadata === 'object' ? b.metadata : {} }));
    },
    'memories.search': b => {
      const words = Array.from(new Set(str(b.query, 2000).toLowerCase().match(/[\p{L}\p{N}$@.]+/gu) || [])).map(w => w.replace(/^\.+|\.+$/g, '')).filter(w => w.length > 1 && !STOP.has(w)).slice(0, 40);
      const id = pid(b.projectSlug), hits = [];
      store.all(M).forEach(m => {
        if (id && m.project_id !== id) return;
        const t = m.title.toLowerCase(), c = (m.content + ' ' + m.tags.join(' ') + ' ' + m.category).toLowerCase();
        // Each word counts once; a title match counts double. Saved chats rank below what was saved on purpose.
        let s = 0; words.forEach(w => { s += t.includes(w) ? 2 : c.includes(w) ? 1 : 0; });
        if (s) hits.push([m.entity_type === 'chat_log' ? s / 3 : s, m]);
      });
      return hits.sort((a, c) => c[0] - a[0] || rank(a[1], c[1])).slice(0, num(b.limit, 8, 200)).map(h => h[1]);
    },
    'memories.list': b => {
      const id = pid(b.projectSlug), off = num(b.offset, 0, 1e6);
      return store.all(M).filter(m => (!b.category || m.category === b.category) && (!id || m.project_id === id) && (!b.entityType || m.entity_type === b.entityType) && (!b.status || m.status === b.status))
        .sort(rank).slice(off, off + num(b.limit, 100, 1000));
    }
  };
  async function handle(b, key) {
    const want = process.env.CLONE_STORE_KEY || '', h = v => crypto.createHash('sha256').update(String(v)).digest();
    if (want.length < 24 || !crypto.timingSafeEqual(h(key || ''), h(want))) return [401, { ok: false, error: 'unauthorized' }];
    b = b && typeof b === 'object' ? b : {};
    if (!Object.prototype.hasOwnProperty.call(OPS, b.op)) return [400, { ok: false, error: 'Unknown op.' }];
    try { await store.load(); return [200, { ok: true, data: await OPS[b.op](b) }]; }
    catch (e) { return [400, { ok: false, error: e.message }]; }
  }
  return { handle };
};
