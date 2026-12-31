/* Accounts, tables and files for one app on the free HSW365 helper (no dependencies). An app module supplies the rules:
 *   makeAppDb({ base, store, secret, kv, ownerOk, mail, rules, rpcs, onSignup, reset, files })
 *   POST <base>/auth {a: signup|login|user|owner|forgot|reset|password}    POST <base>/q    POST <base>/rpc {fn,args}
 *   PUT|GET <base>/file/<uid>/<name>                                       POST <base>/rm {paths}
 * rules[table] = { see(row,me) -> null | row | copy with fewer columns, insert(values,me) -> row (throws to refuse),
 *   update(row,me) -> [allowed columns] | null, fix(patch,row,me), remove(row,me) -> bool, fk: {embedded table: column, or the columns a !hint may name}, many: {child table: column} }
 * Filters only ever run on what the caller may see, so a hidden column can't be guessed by searching.
 */
'use strict';
const crypto = require('crypto');
const DAY = 864e5;
const bad = (m, status) => Object.assign(new Error(m), { user: true, status: status || 400 });
const now = () => new Date().toISOString();
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(String(pw), salt, 32, (e, k) => e ? no(e) : ok(k)));
const hash = async pw => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(pw, s)).toString('hex'); };
const same = (a, b) => { a = Buffer.from(a); b = Buffer.from(b); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const matches = async (pw, h) => { const [a, b] = String(h || '00:').split(':'); return same(await scrypt(pw, Buffer.from(a, 'hex')), Buffer.from(b || '', 'hex')); };

module.exports = function makeAppDb({ base, store, secret, kv, ownerOk, mail, rules, rpcs, onSignup, owner, reset, files }) {
  const U = 'users', F = 'files', all = t => store.all(t);
  const hits = new Map();
  function limit(key, max, ms) { const t = Date.now(), a = (hits.get(key) || []).filter(x => t - x < ms); if (hits.size > 5000) hits.clear(); a.push(t); hits.set(key, a); if (a.length > max) throw bad('Too many tries. Wait a few minutes and try again.', 429); }

  /* ---------- sessions: signed token, cancelled when the password changes ---------- */
  const sign = v => crypto.createHmac('sha256', base + ':' + secret).update(v).digest('base64url');
  const token = (u, days) => { const v = [u.id, Date.now() + days * DAY, u.ver || 0].join('.'); return v + '.' + sign(v); };
  function who(t) {
    const p = String(t || '').split('.'); if (!secret || p.length !== 4) return null;
    if (!same(sign(p.slice(0, 3).join('.')), p[3]) || Number(p[1]) < Date.now()) return null;
    const u = store.find(U, p[0]); return u && String(u.ver || 0) === p[2] ? { id: u.id, email: u.email, admin: u.id === owner.id } : null;
  }
  const userObj = u => ({ id: u.id, email: u.email, created_at: u.created_at });
  const session = (u, days) => ({ session: { access_token: token(u, days || 60), user: userObj(u) } });

  async function auth(b, ip) {
    const a = b.a, email = String(b.email || '').trim().toLowerCase(), pw = String(b.password || '');
    if (a === 'user') { const m = who(b.token); if (!m) throw bad('Session expired', 401); return { user: userObj(store.find(U, m.id)) }; }
    if (a === 'owner') {
      if (ownerOk(b.owner) !== true) throw bad('Owner session ended. Enter your PIN again.', 401);
      let u = store.find(U, owner.id); if (!u) { u = await store.add(U, { id: owner.id, email: owner.email, pw: null, ver: 0 }); await owner.create(); }
      return session(u, 7);
    }
    if (a === 'login') {
      limit('l' + ip, 20, 9e5); limit('e' + email, 12, 9e5);
      const u = all(U).find(x => x.email === email && x.pw), ok = await matches(pw, u && u.pw);
      if (!u || !ok) throw bad('Wrong email or password.', 401);
      return session(u);
    }
    if (a === 'signup') {
      limit('s' + ip, 8, 36e5);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw bad('Enter a valid email.');
      if (pw.length < 8 || pw.length > 128) throw bad('Password must be at least 8 characters.');
      if (owner.emails.includes(email)) throw bad('This is the owner email. Use Owner login with your PIN.');
      const make = onSignup(b.meta && typeof b.meta === 'object' ? b.meta : {}, email), h = await hash(pw); // checks the details first
      if (all(U).some(x => x.email === email)) throw bad('That email already has an account. Log in instead.', 409);
      const u = await store.add(U, { email, pw: h, ver: 0 }); await make(u);
      return session(u);
    }
    if (reset && a === 'forgot') {
      limit('f' + ip, 8, 36e5);
      const u = all(U).find(x => x.email === email && x.pw);
      if (u) { limit('fe' + email, 3, 36e5); const code = crypto.randomBytes(24).toString('hex'); u.reset = { h: sha(code), exp: Date.now() + 36e5 }; await store.save(U, u);
        mail(u.email, reset.subject, '<p>Tap the link to set a new password. It works for one hour.</p><p><a href="' + reset.link(code) + '">Set my new password</a></p><p>Didn\'t ask for this? You can ignore it.</p>').catch(() => {}); }
      return { ok: true };
    }
    if (reset && a === 'reset') {
      limit('r' + ip, 10, 36e5); const h = sha(b.code || ''), u = all(U).find(x => x.reset && x.reset.h === h && x.reset.exp > Date.now());
      if (!u) throw bad('That link has expired. Ask for a new one.'); if (pw.length < 8 || pw.length > 128) throw bad('Password must be at least 8 characters.');
      u.pw = await hash(pw); u.reset = null; u.ver = (u.ver || 0) + 1; await store.save(U, u); return session(u);
    }
    throw bad('Unknown action');
  }

  /* ---------- table queries ---------- */
  function split(s) { const out = []; let d = 0, c = ''; for (const ch of s) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { out.push(c); c = ''; } else c += ch; } out.push(c); return out.map(x => x.trim()).filter(Boolean); }
  function parse(s) {
    const cols = [], embeds = [];
    split(String(s || '*').slice(0, 2000)).forEach(p => { const m = /^(?:(\w+):)?(\w+)(?:!(\w+))?\((.*)\)$/s.exec(p); if (m) embeds.push({ alias: m[1] || m[2], table: m[2], hint: m[3] || '', inner: m[3] === 'inner', sub: parse(m[4]) }); else cols.push(p); });
    return { cols, embeds };
  }
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const known = t => { if (!own(rules, t)) throw bad('Unknown table'); return rules[t]; };
  function shape(t, row, seen, sel, me) {
    const out = {}, r = known(t);
    sel.cols.forEach(c => { if (c === '*') Object.assign(out, seen); else out[c] = own(seen, c) ? seen[c] : null; });
    for (const e of sel.embeds) {
      const er = known(e.table);
      if (r.fk && own(r.fk, e.table)) { const c = [].concat(r.fk[e.table]), x = store.find(e.table, row[c.find(k => e.hint.includes('_' + k + '_')) || c[0]]), v = x && er.see(x, me); out[e.alias] = v ? shape(e.table, x, v, e.sub, me) : null; if (e.inner && !v) return null; }
      else if (r.many && own(r.many, e.table)) { out[e.alias] = all(e.table).filter(x => x[r.many[e.table]] === row.id).map(x => [x, er.see(x, me)]).filter(x => x[1]).map(x => shape(e.table, x[0], x[1], e.sub, me)); if (e.inner && !out[e.alias].length) return null; }
      else throw bad('Unknown relation');
    }
    return out;
  }
  const like = (v, pat) => { let s = String(v == null ? '' : v).toLowerCase(), i = 0; const parts = String(pat).toLowerCase().split('%'); if (parts.length === 1) return s === parts[0];
    if (!s.startsWith(parts[0])) return false; i = parts[0].length; for (const p of parts.slice(1, -1)) { const k = s.indexOf(p, i); if (k < 0) return false; i = k + p.length; } const z = parts[parts.length - 1]; return s.length - z.length >= i && s.endsWith(z); };
  function test(row, [op, col, val]) {
    if (op === 'or') return String(val).split(',').some(p => { const m = /^(\w+)\.(eq|neq|ilike)\.(.*)$/s.exec(p); return !!m && test(row, [m[2], m[1], m[3]]); });
    if (op === 'not') return !test(row, [val[0], col, val[0] === 'in' && typeof val[1] === 'string' ? val[1].replace(/^\(|\)$/g, '').split(',') : val[1]]);
    const v = own(row, col) ? row[col] : null;
    if (op === 'eq') return v != null && String(v) === String(val);
    if (op === 'neq') return v != null && String(v) !== String(val);
    if (op === 'in') return v != null && Array.isArray(val) && val.map(String).includes(String(v));
    if (op === 'is') return val === null ? v == null : v === val;
    if (op === 'ilike') return v != null && like(v, val);
    if (op === 'gt') return v > val; if (op === 'lt') return v < val; if (op === 'gte') return v >= val; if (op === 'lte') return v <= val;
    throw bad('Unknown filter');
  }
  async function query(q, me) {
    const t = q.table, r = known(t), op = q.op || 'select', filters = Array.isArray(q.filters) ? q.filters.slice(0, 20) : [];
    let rows;
    if (op === 'insert') {
      if (!me) throw bad('Sign in first.', 401);
      const vals = (Array.isArray(q.values) ? q.values : [q.values]).slice(0, 20); if (!r.insert) throw bad('Not allowed', 403);
      rows = []; for (const v of vals) rows.push(await store.add(t, r.insert(v && typeof v === 'object' ? v : {}, me)));
      rows = rows.map(x => [x, r.see(x, me)]);
    } else {
      rows = all(t).map(x => [x, r.see(x, me)]).filter(([, v]) => v && filters.every(f => test(v, f)));
      if (op === 'update') {
        if (!me || !filters.length) throw bad('Not allowed', 403);
        for (const [x] of rows) {
          const cols = r.update && r.update(x, me); if (!cols) throw bad('Not allowed', 403);
          const patch = {}; Object.keys(q.values || {}).forEach(k => { if (cols.includes(k)) patch[k] = q.values[k]; });
          if (r.fix) r.fix(patch, x, me); Object.assign(x, patch, { updated_at: now() }); await store.save(t, x);
        }
        rows = rows.map(([x]) => [x, r.see(x, me)]).filter(x => x[1]);
      } else if (op === 'delete') {
        if (!me || !filters.length) throw bad('Not allowed', 403);
        for (const [x] of rows) if (!r.remove || !r.remove(x, me)) throw bad('Not allowed', 403);
        for (const [x] of rows) { const a = all(t), i = a.indexOf(x); if (i >= 0) a.splice(i, 1); }
        if (rows.length) await store.save();
      } else if (op !== 'select') throw bad('Unknown action');
    }
    if (op !== 'select' && !q.returning) return { data: null };
    const sel = parse(op === 'select' ? q.select : q.returning);
    const ord = Array.isArray(q.order) ? q.order : [];
    if (ord.length) rows.sort(([, a], [, b]) => { for (const [c, asc] of ord) { const x = a[c], y = b[c]; if (x == null && y == null) continue; if (x == null) return 1; if (y == null) return -1; if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1); } return 0; });
    let data = rows.map(([x, v]) => shape(t, x, v, sel, me)).filter(Boolean);
    const count = data.length;
    if (q.range) data = data.slice(q.range[0], q.range[1] + 1);
    data = data.slice(0, Math.min(Number(q.limit) || 1000, 1000));
    if (q.single) { if (data.length > 1 || (!data.length && q.single !== 'maybe')) throw bad(data.length ? 'More than one row' : 'Not found', 404); return { data: data[0] || null }; }
    return q.head ? { data: null, count } : { data, count };
  }

  /* ---------- files ---------- */
  const bytes = () => all(F).reduce((s, f) => s + f.size, 0), key = p => files.prefix + p, cache = new Map();
  async function put(p, ct, buf, me) {
    if (!me || p.indexOf(me.id + '/') !== 0 || !/^[\w-]+\/[\w-]+\.\w{2,5}$/.test(p)) throw bad('Not allowed', 403);
    if (!files.types.test(ct)) throw bad('That file type is not supported.', 415);
    if (all(F).some(f => f.path === p)) throw bad('Already exists', 409);
    if (all(F).filter(f => f.owner === me.id).reduce((s, f) => s + f.size, 0) + buf.length > files.perUser) throw bad('Your page is full. Remove an older clip first.', 507);
    if (bytes() + await files.otherBytes() + buf.length > files.budget) throw bad('Video storage is full right now. Try again later.', 507);
    try { await kv(['SET', key(p), buf.toString('base64')]); } catch (e) { throw bad('Could not save the file. Try again.', 500); }
    await store.add(F, { path: p, size: buf.length, ct, owner: me.id }); return { ok: true };
  }
  async function rm(paths, me) {
    for (const p of (Array.isArray(paths) ? paths : []).slice(0, 10)) { const f = all(F).find(x => x.path === p); if (!f || !me || !(f.owner === me.id || me.admin)) continue; try { await kv(['DEL', key(p)]); } catch (e) {} all(F).splice(all(F).indexOf(f), 1); cache.delete(p); }
    await store.save(); return { ok: true };
  }
  async function serve(p, req, res) {
    const f = all(F).find(x => x.path === p); let buf = cache.get(p);
    if (f && !buf) { const raw = await kv(['GET', key(p)]); if (raw) { buf = Buffer.from(raw, 'base64'); cache.set(p, buf); if (cache.size > 12) cache.delete(cache.keys().next().value); } }
    if (!f || !buf) { res.writeHead(404); return res.end(); }
    const n = buf.length, g = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range || '')), h = { 'Content-Type': f.ct, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' };
    if (g && (g[1] || g[2])) {
      const a = g[1] ? Number(g[1]) : Math.max(0, n - Number(g[2])), z = g[1] && g[2] ? Math.min(n - 1, Number(g[2])) : n - 1;
      if (a > z) { res.writeHead(416, { 'Content-Range': 'bytes */' + n }); return res.end(); }
      res.writeHead(206, Object.assign(h, { 'Content-Range': 'bytes ' + a + '-' + z + '/' + n, 'Content-Length': z - a + 1 })); return res.end(buf.subarray(a, z + 1));
    }
    res.writeHead(200, Object.assign(h, { 'Content-Length': n })); res.end(buf);
  }

  /* ---------- http ---------- */
  const read = (req, max) => new Promise((ok, no) => { const a = []; let n = 0; req.on('data', c => { n += c.length; if (n <= max) a.push(c); }); req.on('end', () => n > max ? no(bad(files ? files.tooBig : 'That is too long.', 413)) : ok(Buffer.concat(a))); req.on('error', no); });
  async function handle(req, res, u, ip) {
    const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    try {
      await store.load();
      const path = u.pathname.slice(base.length), me = who(String(req.headers.authorization || '').replace(/^Bearer /, ''));
      if (files && path.startsWith('/file/')) {
        const p = decodeURIComponent(path.slice(6)); if (req.method === 'GET' || req.method === 'HEAD') return await serve(p, req, res);
        limit('up' + ip, 60, 36e5); return send(200, await put(p, String(req.headers['content-type'] || '').split(';')[0], await read(req, files.max), me));
      }
      if (req.method !== 'POST') return send(404, { error: { message: 'Not found' } });
      let b; try { b = JSON.parse((await read(req, 400000)).toString('utf8') || '{}'); } catch (e) { throw bad('Bad request'); }
      if (path === '/auth') return send(200, await auth(b, ip));
      if (path === '/q') return send(200, await query(b, me));
      if (files && path === '/rm') return send(200, await rm(b.paths, me));
      if (path === '/rpc' && own(rpcs, String(b.fn))) { const d = await rpcs[b.fn](b.args || {}, me, { limit, ip }); return send(200, { data: d === undefined ? null : d }); }
      send(404, { error: { message: 'Not found' } });
    } catch (e) { if (!e.user) console.log('[' + base + '] ' + e.message); send(200, { error: { message: e.user ? e.message : 'Something went wrong. Try again in a minute.', status: e.status || 500 } }); }
  }
  return { handle, bytes: () => { try { return bytes(); } catch (e) { return 0; } } };
};
module.exports.bad = bad;
module.exports.sha = sha;
