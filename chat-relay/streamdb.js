/* HSW365 Stream database on the free HSW365 helper (no dependencies).
 * Replaces the old hosted database for hsw365stream.onrender.com:
 *   POST /sdb/auth   {a:'signup'|'login'|'user'}
 *   POST /sdb/q      table queries (select/insert/update/delete) with per-table rules
 *   POST /sdb/rpc    {fn, args}
 *   POST /sdb/rt     live channels for WebRTC signaling, presence and chat events (polled)
 *   PUT  /sdb/file/<uid>/...   upload (owner only)   GET /sdb/file/... serve   POST /sdb/rm {paths}
 * Data: one sealed JSON document in Render Key Value; files as separate Key Value entries.
 */
'use strict';
const crypto = require('crypto');

module.exports = function makeStreamDb(opts) {
  const kv = opts.kv, kvGet = opts.kvGet, seal = opts.seal, open = opts.open, ownerOk = opts.ownerOk;
  const SECRET = process.env.TOKEN_SECRET || 'dev';
  const DBKEY = 'hsw365stream:db';
  const TABLES = ['stream_profiles', 'stream_videos', 'stream_likes', 'stream_subs', 'stream_comments', 'stream_reports', 'stream_members', 'stream_lives', 'stream_chat'];
  const IMG_MAX = 700 * 1024, VID_MAX = 8 * 1024 * 1024, FILE_BUDGET = 14 * 1024 * 1024;
  const DAY = 864e5;
  let db = null, loading = null, saveT = null, lastBackup = 0;

  /* ---------- storage ---------- */
  function blank() { const t = {}; TABLES.forEach(n => { t[n] = []; }); return { v: 1, seq: { chat: 0 }, users: {}, t, settings: { paywall: false }, files: {} }; }
  async function load() {
    if (db) return db;
    if (loading) return loading;
    loading = (async () => {
      let d = null, readErr = null;
      try { const raw = await (kvGet ? kvGet(DBKEY) : kv(['GET', DBKEY])); if (raw) d = open(raw); } catch (e) { readErr = e; console.log('[sdb] kv read failed: ' + e.message); }
      if (!d && process.env.STREAMDB_BACKUP) { try { d = open(process.env.STREAMDB_BACKUP); console.log('[sdb] restored from STREAMDB_BACKUP'); } catch (e) {} }
      // Storage could not be read: stop here so an empty database is never saved over the real one.
      if (!d && readErr && process.env.KV_URL) { loading = null; throw new Error('Waking up. Try again in a minute.'); }
      const b = blank();
      d = Object.assign(b, d || {});
      TABLES.forEach(n => { if (!Array.isArray(d.t[n])) d.t[n] = []; });
      db = d; return db;
    })();
    return loading;
  }
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      const sealed = seal(db);
      try { await kv(['SET', DBKEY, sealed]); } catch (e) { console.log('[sdb] kv write failed: ' + e.message); }
      if (Date.now() - lastBackup > 10 * 60e3) { lastBackup = Date.now(); console.log('STREAMDB_BACKUP ' + sealed); }
    }, 800);
  }

  /* ---------- helpers ---------- */
  const now = () => new Date().toISOString();
  const uuid = () => crypto.randomUUID();
  const T = (n) => db.t[n];
  const err = (message, code) => ({ error: { message, code: code || 'HSW' } });
  const DENY = () => err('new row violates row-level security policy', '42501');
  function eqs(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
  function sign(v) { return crypto.createHmac('sha256', 'sdb:' + SECRET).update(v).digest('base64url'); }
  function mkToken(uid) { const v = uid + '.' + (Date.now() + 60 * DAY); return v + '.' + sign(v); }
  function readToken(t) {
    const p = String(t || '').split('.');
    if (p.length !== 3) return null;
    const v = p[0] + '.' + p[1];
    if (!eqs(p[2], sign(v)) || Number(p[1]) < Date.now()) return null;
    return db.users[p[0]] ? p[0] : null;
  }
  function hashPw(pw, salt) { return crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'); }
  function profile(uid) { return T('stream_profiles').find(p => p.id === uid) || null; }
  function member(uid) { return T('stream_members').find(m => m.id === uid) || null; }
  function isAdmin(uid) { const p = uid && profile(uid); return !!(p && p.is_admin); }
  function access(uid) {
    const p = profile(uid), m = member(uid), t = Date.now();
    const admin = !!(p && p.is_admin), paywall = !!db.settings.paywall;
    const isMember = !!(m && m.member_until && Date.parse(m.member_until) > t);
    const onTrial = !!(m && Date.parse(m.trial_ends) > t);
    return { paywall, owner: admin, is_member: isMember, member_until: m ? m.member_until : null, on_trial: onTrial, trial_ends: m ? m.trial_ends : null,
      verified: !!(p && p.is_verified), can_post: admin || !paywall || isMember || onTrial, has_billing: false };
  }
  function userObj(uid) { const u = db.users[uid]; return { id: uid, email: u.email, user_metadata: {}, created_at: u.created_at }; }
  function freeHandle(want, uid) {
    let h = String(want || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);
    if (h.length < 3) h = ('user' + h + uid.slice(0, 6)).slice(0, 24);
    let base = h, i = 1;
    while (T('stream_profiles').some(p => p.handle === h && p.id !== uid)) { h = (base.slice(0, 20) + (++i)); }
    return h;
  }
  function ensureProfile(uid, handle, name) {
    let p = profile(uid);
    if (!p) {
      const u = db.users[uid];
      p = { id: uid, handle: freeHandle(handle || (u.email || '').split('@')[0], uid), display_name: String(name || u.meta_name || (u.email || '').split('@')[0]).slice(0, 50),
        bio: '', avatar_path: null, is_verified: false, is_admin: false, subs_count: 0, created_at: now() };
      T('stream_profiles').push(p);
    }
    if (!member(uid)) {
      const u = db.users[uid];
      T('stream_members').push({ id: uid, email: u.email, phone: u.phone || null, full_name: p.display_name, created_at: u.created_at || now(),
        trial_ends: new Date(Date.now() + 7 * DAY).toISOString(), member_until: null, pay_claims: [] });
    }
    return p;
  }

  /* ---------- select parsing and projection ---------- */
  function splitTop(s) {
    const out = []; let d = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') d++;
      if (ch === ')') d--;
      if (ch === ',' && d === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out.map(x => x.trim()).filter(Boolean);
  }
  function parseSel(s) {
    const cols = [], embeds = [];
    splitTop(String(s || '*')).forEach(part => {
      const m = /^(?:(\w+):)?(\w+)(?:!(\w+))?\((.*)\)$/s.exec(part);
      if (m) embeds.push({ alias: m[1] || m[2], table: m[2], fk: m[3] || '', sub: parseSel(m[4]) });
      else cols.push(part);
    });
    return { cols, embeds };
  }
  const HIDE = { stream_members: [], stream_profiles: [] };
  function canRead(table, row, uid) {
    if (table === 'stream_videos') return !row.is_hidden || row.owner_id === uid || isAdmin(uid);
    if (table === 'stream_reports') return isAdmin(uid);
    if (table === 'stream_members') return isAdmin(uid) || row.id === uid;
    return true;
  }
  function project(table, row, sel, uid) {
    const out = {};
    if (sel.cols.includes('*')) Object.keys(row).forEach(k => { if (!(HIDE[table] || []).includes(k)) out[k] = row[k]; });
    else sel.cols.forEach(c => { out[c] = row[c] === undefined ? null : row[c]; });
    sel.embeds.forEach(e => {
      let col = e.fk.replace(new RegExp('^' + table + '_'), '').replace(/_fkey$/, '');
      if (!col || !(col in row)) col = e.table.replace(/^stream_/, '').replace(/s$/, '') + '_id';
      const tgt = (db.t[e.table] || []).find(r => r.id === row[col]);
      out[e.alias] = tgt && canRead(e.table, tgt, uid) ? project(e.table, tgt, e.sub, uid) : null;
    });
    return out;
  }
  function liveNow() {
    const t = Date.now();
    T('stream_lives').forEach(l => { if (l.status === 'live' && t - Date.parse(l.last_beat) > 3 * 60e3) { l.status = 'ended'; l.ended_at = l.last_beat; } });
    return T('stream_lives').filter(l => l.status === 'live' && t - Date.parse(l.last_beat) < 100e3).map(l => {
      const p = profile(l.owner_id) || {};
      return { id: l.id, owner_id: l.owner_id, title: l.title, category: l.category, thumb_path: l.thumb_path, viewers: l.viewers, started_at: l.started_at,
        handle: p.handle, display_name: p.display_name, avatar_path: p.avatar_path, is_verified: !!p.is_verified };
    });
  }
  function like(v, pat) {
    const re = new RegExp('^' + String(pat).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[*%]/g, '.*') + '$', 'is');
    return re.test(String(v == null ? '' : v));
  }
  function test(row, f) {
    const [op, col, val] = f;
    const v = row[col];
    if (op === 'eq') return v === val || (v != null && val != null && String(v) === String(val) && typeof v !== 'boolean');
    if (op === 'neq') return !(v === val || String(v) === String(val));
    if (op === 'in') return (val || []).map(String).includes(String(v));
    if (op === 'is') return val === null ? v == null : v === val;
    if (op === 'ilike' || op === 'like') return like(v, val);
    if (op === 'gt') return v > val; if (op === 'lt') return v < val; if (op === 'gte') return v >= val; if (op === 'lte') return v <= val;
    if (op === 'or') {
      return String(val).split(',').some(part => {
        const m = /^(\w+)\.(eq|neq|ilike|like)\.(.*)$/s.exec(part);
        return m && test(row, [m[2], m[1], m[3]]);
      });
    }
    return true;
  }
  function cmp(a, b) { if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1; return a < b ? -1 : a > b ? 1 : 0; }

  /* ---------- table rules ---------- */
  function bump(table, id, field, d) { const r = T(table).find(x => x.id === id); if (r) r[field] = Math.max(0, (r[field] || 0) + d); }
  const chatRate = new Map();
  function insertRow(table, v, uid, emit) {
    if (!uid) return DENY();
    v = v || {};
    if (table === 'stream_videos') {
      if (v.owner_id !== uid || !access(uid).can_post) return DENY();
      if (!String(v.title || '').trim() || !v.video_path || String(v.video_path).indexOf(uid + '/') !== 0) return err('Missing video');
      const r = { id: uuid(), owner_id: uid, title: String(v.title).slice(0, 120), description: String(v.description || '').slice(0, 5000), category: String(v.category || 'Other').slice(0, 30),
        video_path: v.video_path, thumb_path: v.thumb_path || null, duration: Number(v.duration) || 0, size_bytes: Number(v.size_bytes) || 0,
        views: 0, likes_count: 0, comments_count: 0, is_hidden: false, created_at: now() };
      T(table).push(r); return { row: r };
    }
    if (table === 'stream_likes') {
      if (v.user_id !== uid || !T('stream_videos').some(x => x.id === v.video_id)) return DENY();
      if (T(table).some(x => x.user_id === uid && x.video_id === v.video_id)) return err('duplicate key', '23505');
      const r = { video_id: v.video_id, user_id: uid, created_at: now() };
      T(table).push(r); bump('stream_videos', v.video_id, 'likes_count', 1); return { row: r };
    }
    if (table === 'stream_subs') {
      if (v.subscriber_id !== uid || v.channel_id === uid || !profile(v.channel_id)) return DENY();
      if (T(table).some(x => x.subscriber_id === uid && x.channel_id === v.channel_id)) return err('duplicate key', '23505');
      const r = { channel_id: v.channel_id, subscriber_id: uid, created_at: now() };
      T(table).push(r); bump('stream_profiles', v.channel_id, 'subs_count', 1); return { row: r };
    }
    if (table === 'stream_comments') {
      const body = String(v.body || '').trim();
      if (v.user_id !== uid || !access(uid).can_post || !body || !T('stream_videos').some(x => x.id === v.video_id)) return DENY();
      const r = { id: uuid(), video_id: v.video_id, user_id: uid, body: body.slice(0, 2000), created_at: now() };
      T(table).push(r); bump('stream_videos', v.video_id, 'comments_count', 1); return { row: r };
    }
    if (table === 'stream_reports') {
      if (v.reporter_id !== uid || String(v.reason || '').trim().length < 3) return DENY();
      const r = { id: uuid(), video_id: v.video_id || null, live_id: v.live_id || null, reporter_id: uid, reason: String(v.reason).slice(0, 1000), resolved: false, created_at: now() };
      T(table).push(r); return { row: r };
    }
    if (table === 'stream_chat') {
      const live = T('stream_lives').find(l => l.id === v.live_id);
      const body = String(v.body || '').trim();
      if (v.user_id !== uid || !live || live.status !== 'live' || !access(uid).can_post || !body) return DENY();
      const t = Date.now(), list = (chatRate.get(uid) || []).filter(x => t - x < 10e3);
      if (list.length >= 6) return err('Slow down');
      list.push(t); chatRate.set(uid, list);
      const r = { id: ++db.seq.chat, live_id: live.id, user_id: uid, body: body.slice(0, 300), created_at: now() };
      T(table).push(r);
      const same = T(table).filter(x => x.live_id === live.id);
      if (same.length > 500) { const cut = new Set(same.slice(0, same.length - 500).map(x => x.id)); db.t.stream_chat = T(table).filter(x => !cut.has(x.id)); }
      emit('live-' + live.id, { type: 'pg', event: 'INSERT', payload: { new: r } });
      return { row: r };
    }
    return DENY();
  }
  function canUpdate(table, row, uid) {
    if (table === 'stream_videos') return row.owner_id === uid;
    if (table === 'stream_profiles') return row.id === uid;
    return false;
  }
  const UPD = { stream_videos: ['title', 'description', 'category'], stream_profiles: ['display_name', 'handle', 'bio', 'avatar_path'] };
  function canDelete(table, row, uid) {
    if (!uid) return false;
    if (table === 'stream_videos') return row.owner_id === uid || isAdmin(uid);
    if (table === 'stream_likes') return row.user_id === uid;
    if (table === 'stream_subs') return row.subscriber_id === uid;
    if (table === 'stream_comments') { const v = T('stream_videos').find(x => x.id === row.video_id); return row.user_id === uid || (v && v.owner_id === uid) || isAdmin(uid); }
    if (table === 'stream_chat') { const l = T('stream_lives').find(x => x.id === row.live_id); return row.user_id === uid || (l && l.owner_id === uid) || isAdmin(uid); }
    return false;
  }
  function afterDelete(table, row, emit) {
    if (table === 'stream_likes') bump('stream_videos', row.video_id, 'likes_count', -1);
    if (table === 'stream_subs') bump('stream_profiles', row.channel_id, 'subs_count', -1);
    if (table === 'stream_comments') bump('stream_videos', row.video_id, 'comments_count', -1);
    if (table === 'stream_chat') emit('live-' + row.live_id, { type: 'pg', event: 'DELETE', payload: { old: { id: row.id } } });
    if (table === 'stream_videos') {
      ['stream_likes', 'stream_comments'].forEach(n => { db.t[n] = T(n).filter(x => x.video_id !== row.id); });
      db.t.stream_reports = T('stream_reports').filter(x => x.video_id !== row.id);
    }
  }

  async function query(q, uid, emit) {
    await load();
    const table = q.table;
    if (!TABLES.includes(table) && table !== 'stream_live_now') return err('Unknown table');
    const filters = Array.isArray(q.filters) ? q.filters : [];
    const op = q.op || 'select';
    let rows;

    if (op === 'insert') {
      const vals = Array.isArray(q.values) ? q.values : [q.values];
      rows = [];
      for (const v of vals) { const r = insertRow(table, v, uid, emit); if (r.error) return r; rows.push(r.row); }
      save();
    } else if (op === 'update' || op === 'delete') {
      if (!uid) return DENY();
      const hit = (table === 'stream_live_now' ? [] : T(table)).filter(r => filters.every(f => test(r, f)));
      if (op === 'update') {
        const allowed = UPD[table] || [];
        for (const r of hit) if (!canUpdate(table, r, uid)) return DENY();
        const patch = {};
        Object.keys(q.values || {}).forEach(k => { if (allowed.includes(k)) patch[k] = q.values[k]; });
        if (table === 'stream_profiles' && 'handle' in patch) {
          patch.handle = String(patch.handle || '').toLowerCase();
          if (!/^[a-z0-9_]{3,24}$/.test(patch.handle)) return err('Bad handle');
          if (T(table).some(p => p.handle === patch.handle && p.id !== uid)) return err('That handle is taken', '23505');
        }
        if (patch.avatar_path && String(patch.avatar_path).indexOf(uid + '/') !== 0) return DENY();
        ['title', 'display_name'].forEach(k => { if (k in patch) patch[k] = String(patch[k] || '').slice(0, k === 'title' ? 120 : 50); });
        hit.forEach(r => Object.assign(r, patch));
        rows = hit;
      } else {
        for (const r of hit) if (!canDelete(table, r, uid)) return DENY();
        const gone = new Set(hit);
        db.t[table] = T(table).filter(r => !gone.has(r));
        hit.forEach(r => afterDelete(table, r, emit));
        rows = hit;
      }
      if (hit.length) save();
    } else {
      const src = table === 'stream_live_now' ? liveNow() : T(table);
      rows = src.filter(r => canRead(table, r, uid) && filters.every(f => test(r, f)));
      const ord = Array.isArray(q.order) ? q.order : [];
      if (ord.length) rows = rows.slice().sort((a, b) => { for (const [c, asc] of ord) { const x = cmp(a[c], b[c]); if (x) return asc ? x : -x; } return 0; });
      const total = rows.length;
      if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
      if (q.limit) rows = rows.slice(0, q.limit);
      if (q.head) return { data: null, count: total };
      if (q.count) q._count = total;
    }

    if (op !== 'select' && !q.returning) return { data: null, count: q._count };
    const sel = parseSel(op === 'select' ? q.select : q.returning);
    let data = rows.map(r => project(table === 'stream_live_now' ? 'x' : table, r, sel, uid));
    if (q.single) {
      if (data.length !== 1 && !(q.single === 'maybe' && data.length === 0)) return err(data.length ? 'More than one row' : 'No rows', 'PGRST116');
      data = data[0] || null;
    }
    return { data, count: q._count };
  }

  /* ---------- rpc ---------- */
  async function rpc(fn, a, uid, emit) {
    await load();
    a = a || {};
    const admin = isAdmin(uid);
    const done = (data) => { save(); return { data: data === undefined ? null : data }; };
    switch (fn) {
      case 'stream_access': return { data: uid ? access(uid) : null };
      case 'stream_ensure_profile': {
        if (!uid) return DENY();
        const p = ensureProfile(uid, a.p_handle, a.p_name);
        if (a.p_owner && ownerOk(a.p_owner) && !p.is_admin) { p.is_admin = true; p.is_verified = true; }
        return done(p);
      }
      case 'stream_view': { bump('stream_videos', a.p_video, 'views', 1); return done(); }
      case 'stream_set_hidden': { if (!admin) return DENY(); const v = T('stream_videos').find(x => x.id === a.p_video); if (v) v.is_hidden = !!a.p_hidden; return done(); }
      case 'stream_set_paywall': { if (!admin) return DENY(); db.settings.paywall = !!a.p_on; return done(); }
      case 'stream_resolve_report': { if (!admin) return DENY(); const r = T('stream_reports').find(x => x.id === a.p_report); if (r) r.resolved = true; return done(); }
      case 'stream_admin_grant': {
        if (!admin) return DENY();
        const m = member(a.p_user), p = profile(a.p_user);
        if (!m || !p) return err('No such user');
        if (a.p_days != null) m.member_until = Number(a.p_days) > 0 ? new Date(Math.max(Date.now(), Date.parse(m.member_until || 0) || 0) + Number(a.p_days) * DAY).toISOString() : null;
        if (a.p_verified != null) p.is_verified = !!a.p_verified;
        return done();
      }
      case 'stream_pay_claim': {
        if (!uid) return DENY();
        const m = member(uid); if (!m) return DENY();
        m.pay_claims = (m.pay_claims || []).concat({ kind: String(a.p_kind || '').slice(0, 20), method: String(a.p_method || '').slice(0, 20), at: now() }).slice(-20);
        return done();
      }
      case 'stream_go_live': {
        if (!uid) return DENY();
        if (!access(uid).can_post) return err('MEMBERSHIP required');
        ensureProfile(uid);
        T('stream_lives').forEach(l => { if (l.owner_id === uid && l.status === 'live') { l.status = 'ended'; l.ended_at = now(); } });
        const thumb = a.p_thumb && String(a.p_thumb).indexOf(uid + '/') === 0 ? a.p_thumb : null;
        const l = { id: uuid(), owner_id: uid, title: String(a.p_title || 'Live').slice(0, 120), category: String(a.p_category || 'Other').slice(0, 30), thumb_path: thumb,
          status: 'live', started_at: now(), last_beat: now(), ended_at: null, viewers: 0, peak: 0 };
        T('stream_lives').push(l);
        const keep = T('stream_lives').filter(x => x.status === 'live' || Date.now() - Date.parse(x.started_at) < 30 * DAY);
        db.t.stream_lives = keep;
        return done(l);
      }
      case 'stream_live_beat': {
        const l = T('stream_lives').find(x => x.id === a.p_live);
        if (!l || l.owner_id !== uid) return DENY();
        if (l.status === 'live') { l.last_beat = now(); l.viewers = Math.max(0, Number(a.p_viewers) || 0); l.peak = Math.max(l.peak || 0, l.viewers); }
        return done();
      }
      case 'stream_end_live': {
        const l = T('stream_lives').find(x => x.id === a.p_live);
        if (!l || !(l.owner_id === uid || admin)) return DENY();
        if (l.status === 'live') { l.status = 'ended'; l.ended_at = now(); emit('live-' + l.id, { type: 'broadcast', event: 'sig', payload: { t: 'end' } }); }
        return done();
      }
    }
    return err('Unknown function');
  }

  /* ---------- auth ---------- */
  const tries = new Map();
  async function auth(b, ip) {
    await load();
    const t = Date.now(), list = (tries.get(ip) || []).filter(x => t - x < 15 * 60e3);
    if (b.a === 'user') { const uid = readToken(b.token); return uid ? { user: userObj(uid) } : err('Session expired'); }
    if (list.length >= 20) return err('Too many tries. Wait 15 minutes and try again.');
    const email = String(b.email || '').trim().toLowerCase();
    if (b.a === 'login') {
      const u = Object.values(db.users).find(x => x.email === email);
      if (!u || !eqs(hashPw(b.password, u.salt), u.hash)) { list.push(t); tries.set(ip, list); return err('Invalid login credentials'); }
      return { session: { access_token: mkToken(u.id), user: userObj(u.id) } };
    }
    if (b.a === 'signup') {
      if (b.website) return err('Could not create the account.');
      list.push(t); tries.set(ip, list);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return err('Enter a valid email address.');
      if (String(b.password || '').length < 8) return err('Password must be at least 8 characters.');
      const handle = String(b.handle || '').toLowerCase();
      if (!/^[a-z0-9_]{3,24}$/.test(handle)) return err('Handle must be 3 to 24 characters: lowercase letters, numbers, underscore.');
      const pd = String(b.phone || '').replace(/\D/g, '');
      if (pd.length < 10 || pd.length > 15) return err('Enter a valid phone number with area code.');
      if (Object.values(db.users).some(x => x.email === email)) return err('That email already has a channel. Sign in instead.');
      if (T('stream_profiles').some(p => p.handle === handle)) return err('That handle is taken. Pick another.');
      const id = uuid(), salt = crypto.randomBytes(16).toString('hex');
      db.users[id] = { id, email, salt, hash: hashPw(b.password, salt), phone: String(b.phone).slice(0, 24), meta_name: String(b.display_name || '').slice(0, 50), created_at: now() };
      ensureProfile(id, handle, b.display_name || handle);
      save();
      return { session: { access_token: mkToken(id), user: userObj(id) } };
    }
    return err('Unknown action');
  }

  /* ---------- realtime (polled) ---------- */
  const chans = new Map();
  function chan(name) {
    let c = chans.get(name);
    if (!c) { c = { n: 0, ev: [], pres: new Map(), used: Date.now() }; chans.set(name, c); }
    c.used = Date.now();
    return c;
  }
  function emit(name, e) { const c = chan(name); e.n = ++c.n; c.ev.push(e); if (c.ev.length > 400) c.ev.splice(0, c.ev.length - 400); }
  setInterval(() => { const t = Date.now(); for (const [k, c] of chans) { for (const [pk, p] of c.pres) if (t - p.seen > 12e3) c.pres.delete(pk); if (t - c.used > 10 * 60e3) chans.delete(k); } }, 5000).unref();
  function rt(b) {
    const name = String(b.ch || '');
    if (!/^live-[\w-]{1,60}$/.test(name)) return err('Bad channel');
    const key = String(b.key || '').slice(0, 40);
    const c = chan(name);
    if (b.a === 'send') {
      const payload = b.payload || {};
      if (JSON.stringify(payload).length > 60000) return err('Too big');
      if (payload.t === 'end') return err('Not allowed');
      emit(name, { type: 'broadcast', event: String(b.event || 'sig').slice(0, 20), payload, from: key });
      return { ok: true };
    }
    if (b.a === 'track') { if (key) c.pres.set(key, { meta: b.meta || {}, seen: Date.now() }); return { ok: true }; }
    if (b.a === 'leave') { c.pres.delete(key); return { ok: true }; }
    if (b.a === 'poll') {
      if (key && c.pres.has(key)) c.pres.get(key).seen = Date.now();
      const since = Number(b.since);
      const fresh = !isFinite(since) || since < 0;
      const ev = fresh ? [] : c.ev.filter(e => e.n > since && e.from !== key);
      const pres = {}; for (const [k, p] of c.pres) pres[k] = [p.meta];
      return { ok: true, n: c.n, ev, pres };
    }
    return err('Unknown action');
  }

  /* ---------- files ---------- */
  const cache = new Map(); let cacheBytes = 0;
  function cachePut(p, f) { if (cache.has(p)) return; cache.set(p, f); cacheBytes += f.buf.length; while (cacheBytes > 40e6 && cache.size > 1) { const [k, v] = cache.entries().next().value; cache.delete(k); cacheBytes -= v.buf.length; } }
  async function getFile(p) {
    if (cache.has(p)) return cache.get(p);
    await load();
    const meta = db.files[p]; if (!meta) return null;
    let raw = null; try { raw = await kv(['GET', 'sfile:' + p]); } catch (e) { return null; }
    if (!raw) return null;
    const f = { ct: meta.ct, buf: Buffer.from(raw, 'base64') };
    cachePut(p, f); return f;
  }
  function usedBytes() { return Object.values(db.files).reduce((s, f) => s + (f.size || 0), 0); }
  async function putFile(p, ct, buf, uid) {
    await load();
    if (!uid || !/^[\w-]+\/[atv]\/[\w.-]+$/.test(p) || p.indexOf(uid + '/') !== 0) return [403, err('Not allowed')];
    const isVid = /^video\//.test(ct), isImg = /^image\//.test(ct);
    if (!isVid && !isImg) return [415, err('Unsupported file type')];
    if (buf.length > (isVid ? VID_MAX : IMG_MAX)) return [413, err(isVid ? 'Videos can be up to 8 MB for now. Trim it or lower the quality.' : 'Image too large')];
    if (usedBytes() + (opts.otherBytes ? await opts.otherBytes() : 0) + buf.length > FILE_BUDGET) return [507, err('Video storage is full right now. Try a shorter clip later.')];
    if (db.files[p]) return [409, err('Already exists')];
    try { await kv(['SET', 'sfile:' + p, buf.toString('base64')]); } catch (e) { return [500, err('Could not save the file')]; }
    db.files[p] = { size: buf.length, ct, owner: uid, at: now() };
    cachePut(p, { ct, buf }); save();
    return [200, { ok: true, Key: p }];
  }
  async function rmFiles(paths, uid) {
    await load();
    for (const p of (paths || []).slice(0, 10)) {
      const f = db.files[p];
      if (!f || !(f.owner === uid || isAdmin(uid))) continue;
      try { await kv(['DEL', 'sfile:' + p]); } catch (e) {}
      delete db.files[p]; if (cache.has(p)) { cacheBytes -= cache.get(p).buf.length; cache.delete(p); }
    }
    save(); return { ok: true };
  }

  /* ---------- http ---------- */
  function readBody(req, max) {
    return new Promise((resolve, reject) => {
      const parts = []; let n = 0;
      req.on('data', c => { n += c.length; if (n > max) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else parts.push(c); });
      req.on('end', () => resolve(Buffer.concat(parts)));
      req.on('error', reject);
    });
  }
  function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
  function bearer(req) { const h = String(req.headers.authorization || ''); return h.startsWith('Bearer ') ? h.slice(7) : ''; }

  async function handle(req, res, u, ip) {
    await load();
    const uid = readToken(bearer(req));
    const p = u.pathname;
    if (p.startsWith('/sdb/file/')) {
      const path = decodeURIComponent(p.slice('/sdb/file/'.length));
      if (req.method === 'PUT' || req.method === 'POST') {
        let buf; try { buf = await readBody(req, VID_MAX + 1024); } catch (e) { return json(res, 413, err('Videos can be up to 8 MB for now. Trim it or lower the quality.')); }
        const [code, out] = await putFile(path, String(req.headers['content-type'] || '').split(';')[0], buf, uid);
        return json(res, code, out.error ? { message: out.error.message } : out);
      }
      const f = await getFile(path);
      if (!f) { res.writeHead(404); return res.end(); }
      const size = f.buf.length, range = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range || ''));
      const base = { 'Content-Type': f.ct, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=31536000, immutable' };
      if (range) {
        let a = range[1] ? Number(range[1]) : size - Number(range[2]), z = range[1] && range[2] ? Number(range[2]) : size - 1;
        a = Math.max(0, a); z = Math.min(size - 1, z);
        if (a > z) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); }
        res.writeHead(206, Object.assign(base, { 'Content-Range': 'bytes ' + a + '-' + z + '/' + size, 'Content-Length': z - a + 1 }));
        return res.end(f.buf.subarray(a, z + 1));
      }
      res.writeHead(200, Object.assign(base, { 'Content-Length': size }));
      return res.end(f.buf);
    }
    if (req.method !== 'POST') return json(res, 404, err('Not found'));
    let b = {};
    try { b = JSON.parse((await readBody(req, 200000)).toString('utf8') || '{}'); } catch (e) { return json(res, 400, err('Bad request')); }
    if (p === '/sdb/auth') return json(res, 200, await auth(b, ip));
    if (p === '/sdb/q') return json(res, 200, await query(b, uid, emit));
    if (p === '/sdb/rpc') return json(res, 200, await rpc(String(b.fn || ''), b.args, uid, emit));
    if (p === '/sdb/rt') return json(res, 200, rt(b));
    if (p === '/sdb/rm') return json(res, 200, await rmFiles(b.paths, uid));
    return json(res, 404, err('Not found'));
  }

  return { handle, load, bytes: () => db ? usedBytes() : 0, _test: { query, rpc, auth, rt, putFile, getFile, db: () => db } };
};
