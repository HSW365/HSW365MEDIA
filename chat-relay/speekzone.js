/* SpeekZone (repo SPEEKZONE, both the desktop page and docs/) on the free HSW365 helper. Same calls and replies as the old sz_* functions:
 *   POST /speekzone/rpc/<name> {p_token, ...}   -> the bare result; errors are {message, code} with a real status
 *   POST /speekzone/owner {token}               -> opens the owner's account from a checked owner PIN token
 *   PUT  /speekzone/file (Authorization: Bearer <session>)  -> {publicUrl}      GET /speekzone/file/<id>
 * Free forever. $9.99 a month only buys the verified check. Payments are confirmed on the payments page.
 * The owner's page is @hoodstar365 (old tag @hsw365 still opens it). */
'use strict';
const crypto = require('crypto');
const P = 'profiles', T = 'posts', C = 'comments', L = 'likes', F = 'follows', O = 'orders', M = 'media';
const DAY = 864e5, PRICE = 999, FILE_MAX = 3 * 1024 * 1024, PER_USER = 6 * 1024 * 1024, BUDGET = 14 * 1024 * 1024;
const OWNER_EMAILS = ['hsw365media@gmail.com', 'hoodstarent365@gmail.com'], OWNER_TAG = 'hoodstar365', OWNER_NAME = 'Hoodstar365', RESERVED = ['hsw365', 'speekzone', 'admin', 'support', 'owner', 'hoodstar365'];
const TYPES = { 'video/mp4': 'video', 'video/quicktime': 'video', 'video/webm': 'video', 'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'image/gif': 'image' };
const fail = (status, message, code) => { throw Object.assign(new Error(message), { status, code, mine: true }); };
const now = () => new Date().toISOString();
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(String(pw), salt, 32, (e, k) => e ? no(e) : ok(k)));
const hash = async pw => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(pw, s)).toString('hex'); };
const matches = async (pw, h) => { const [a, b] = String(h || '00:00').split(':'); return same((await scrypt(pw, Buffer.from(a, 'hex'))).toString('hex'), b); };
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const cap = (v, d, max) => Math.min(Math.max(Math.floor(Number(v)) || d, 1), max);
const newest = (a, b) => String(b.created_at).localeCompare(String(a.created_at));

module.exports = function makeSpeekzone({ store, secret, kv, ownerOk, notify = () => {}, otherBytes = async () => 0 }) {
  const all = t => store.all(t), byHandle = h => { h = String(h || '').toLowerCase(); return all(P).find(p => p.handle === h) || (h === 'hsw365' || h === OWNER_TAG ? all(P).find(p => p.is_owner === true) : undefined); }, byEmail = e => all(P).find(p => p.email === e);
  const isOwner = p => p.is_owner === true;
  const paid = p => Date.parse(p.paid_until) > Date.now(), pendingOf = p => all(O).filter(o => o.profile_id === p.id && o.status === 'pending').pop();
  const verified = p => isOwner(p) || !!paid(p);
  // SpeekZone is free forever: every member can post, comment and upload. Paying only adds the blue check.
  const active = () => true;
  const drop = async (t, test) => { const l = all(t); for (let i = l.length - 1; i >= 0; i--) if (test(l[i])) l.splice(i, 1); };

  const mark = p => crypto.createHash('sha256').update(String(p.pass || 'owner') + (p.v || 0)).digest('base64url').slice(0, 10);
  const mac = b => crypto.createHmac('sha256', 'speekzone:' + secret).update(b).digest('base64url');
  const session = p => { const b = Buffer.from(JSON.stringify({ u: p.id, p: mark(p), e: Date.now() + 60 * DAY })).toString('base64url'); return b + '.' + mac(b); };
  function who(t) {
    const [b, s] = String(t || '').split('.'); if (!b || !s || !same(mac(b), s)) return null;
    try { const d = JSON.parse(Buffer.from(b, 'base64url')), p = d.e > Date.now() && store.find(P, d.u); return p && d.p === mark(p) ? p : null; } catch (e) { return null; }
  }
  const tries = new Map();
  function limit(key, max, ms, msg) {
    if (tries.size > 5000) for (const [k, l] of tries) if (Date.now() - l[l.length - 1] > DAY) tries.delete(k);
    const l = (tries.get(key) || []).filter(x => Date.now() - x < ms); if (l.length >= max) fail(429, msg || 'Too many tries. Wait a few minutes and try again.'); l.push(Date.now()); tries.set(key, l);
  }

  const card = p => ({ handle: p.handle, display_name: p.display_name, verified: verified(p), created_at: p.created_at });
  const mine = p => Object.assign(card(p), { id: p.id, bio: p.bio || '', free_until: p.free_until, comp: isOwner(p), owner: isOwner(p), paid_until: p.paid_until || null, active: active(p), pending: !!pendingOf(p) });
  const follows = (a, b) => all(F).some(f => f.a === a && f.b === b);
  function post(x, me) {
    const a = store.find(P, x.author_id); if (!a) return null; const likes = all(L).filter(l => l.post_id === x.id);
    return { id: x.id, author_id: a.id, author_handle: a.handle, display_name: a.display_name, verified: verified(a), body: x.body, media_url: x.media_url || null, media_kind: x.media_kind || null, sound: x.sound || null, created_at: x.created_at, views: x.views || 0,
      likes: likes.length, liked: likes.some(l => l.profile_id === me.id), comments: all(C).filter(c => c.post_id === x.id).length, following: follows(me.id, a.id) };
  }
  const comment = c => { const a = store.find(P, c.author_id); return a && { id: c.id, author_id: a.id, author_handle: a.handle, display_name: a.display_name, verified: verified(a), body: c.body, created_at: c.created_at }; };
  const need = a => who(a.p_token) || fail(401, 'Your session ended. Please log in again.', '28000');
  const member = a => { const me = need(a); if (!active(me)) fail(402, 'payment_required', 'P0402'); return me; };
  const getPost = id => store.find(T, String(id)) || fail(404, 'That post is gone.');

  /* ---------- media ---------- */
  const key = id => 'szfile:' + id, cache = new Map(), bytes = () => all(M).reduce((s, f) => s + f.size, 0);
  async function dropMedia(id) { const i = all(M).findIndex(f => f.id === id); if (i < 0) return; all(M).splice(i, 1); cache.delete(id); try { await kv(['DEL', key(id)]); } catch (e) {} }
  async function upload(req, me, base) {
    const ct = String(req.headers['content-type'] || '').split(';')[0]; if (!Object.prototype.hasOwnProperty.call(TYPES, ct)) fail(415, 'Use an MP4, MOV or WebM video, or a photo.');
    limit('up:' + me.id, 30, DAY, "That's enough uploads for today. Try again tomorrow."); const buf = await read(req, FILE_MAX, 'Clips can be up to 3 MB for now. Pick a shorter one.'); if (!buf.length) fail(400, 'That file is empty.');
    for (const f of all(M).filter(f => f.owner === me.id && !f.used)) await dropMedia(f.id); // an upload that was never posted
    if (all(M).filter(f => f.owner === me.id).reduce((s, f) => s + f.size, 0) + buf.length > PER_USER) fail(507, 'Your page is full. Delete an older video or photo first.');
    if (bytes() + await otherBytes() + buf.length > BUDGET) fail(507, 'Video storage is full right now. Text posts still work.');
    const id = crypto.randomUUID(); try { await kv(['SET', key(id), buf.toString('base64')]); } catch (e) { fail(500, 'Could not save the file. Try again.'); }
    const url = base + '/speekzone/file/' + id; await store.add(M, { id, owner: me.id, size: buf.length, ct, url }); return { publicUrl: url };
  }
  async function serve(id, req, res) {
    const f = store.find(M, id); let buf = f && cache.get(id);
    if (f && !buf) { const raw = await kv(['GET', key(id)]); if (raw) { buf = Buffer.from(raw, 'base64'); cache.set(id, buf); if (cache.size > 10) cache.delete(cache.keys().next().value); } }
    if (!buf) { res.writeHead(404); return res.end(); }
    const n = buf.length, g = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range || '')), h = { 'Content-Type': f.ct, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' };
    if (g && (g[1] || g[2])) {
      const a = g[1] ? Number(g[1]) : Math.max(0, n - Number(g[2])), z = g[1] && g[2] ? Math.min(n - 1, Number(g[2])) : n - 1;
      if (a > z) { res.writeHead(416, { 'Content-Range': 'bytes */' + n }); return res.end(); }
      res.writeHead(206, Object.assign(h, { 'Content-Range': 'bytes ' + a + '-' + z + '/' + n, 'Content-Length': z - a + 1 })); return res.end(buf.subarray(a, z + 1));
    }
    res.writeHead(200, Object.assign(h, { 'Content-Length': n })); res.end(buf);
  }

  /* ---------- calls ---------- */
  const calls = {
    // Share-link invite card for people who aren't signed in yet: name and tag only, no posts (members only).
    sz_invite: a => { const p = byHandle(a.p_handle); return p ? { handle: p.handle, display_name: p.display_name, verified: verified(p) } : null; },
    sz_tag_available: a => { const h = String(a.p_handle || '').toLowerCase(); return /^[a-z0-9_]{3,20}$/.test(h) && !RESERVED.includes(h) && !byHandle(h); },
    sz_register: async (a, ip) => {
      const email = String(a.p_email || '').trim().toLowerCase(), h = String(a.p_handle || '').toLowerCase(), name = text(a.p_name, 60).replace(/\s+/g, ' '), pw = a.p_password;
      if (!name) fail(400, "What's your name?"); if (!/^[a-z0-9_]{3,20}$/.test(h)) fail(400, 'Your tag must be 3-20 letters, numbers or underscores.');
      if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, 'Enter a valid email address.'); if (typeof pw !== 'string' || pw.length < 8 || pw.length > 200) fail(400, 'Your password needs at least 8 characters.');
      if (OWNER_EMAILS.includes(email)) fail(403, 'The owner signs in with the owner PIN. Use Owner login.');
      const free = () => { if (!calls.sz_tag_available({ p_handle: h })) fail(409, 'That tag is taken. Try another one.'); if (byEmail(email)) fail(409, 'You already have an account. Log in instead.'); };
      free(); limit('new:' + ip, 6, DAY, 'Too many new accounts from here today. Try again tomorrow.'); const pass = await hash(pw); free();
      const p = await store.add(P, { handle: h, display_name: name, email, pass, bio: '', free_until: null, paid_until: null });
      const ref = a.p_ref && byHandle(a.p_ref); if (ref && ref.id !== p.id && !follows(p.id, ref.id)) await store.add(F, { a: p.id, b: ref.id }); // joined from someone's link: follow them
      return Object.assign(mine(p), { token: session(p) });
    },
    sz_login: async (a, ip) => {
      const email = String(a.p_email || '').trim().toLowerCase(), pw = String(a.p_password || '').slice(0, 200); if (OWNER_EMAILS.includes(email)) fail(403, 'The owner signs in with the owner PIN. Use Owner login.');
      limit('in:' + email, 8, 6e5); limit('in:' + ip, 40, 6e5); const p = byEmail(email); if (!await matches(pw, p && p.pass) || !p) fail(400, "That email and password don't match.");
      tries.delete('in:' + email); return Object.assign(mine(p), { token: session(p) });
    },
    sz_logout: () => null,
    sz_me: a => { const p = who(a.p_token); return p ? mine(p) : null; },
    sz_stats: a => { need(a); return { members: all(P).length, posts: all(T).length }; },
    sz_members: a => { need(a); return all(P).slice().sort(newest).slice(0, cap(a.p_limit, 20, 100)).map(card); },
    sz_search: a => { const me = need(a), q = text(a.p_q, 40).toLowerCase().replace(/^@/, ''); return !q ? [] : all(P).filter(p => p.handle.includes(q) || p.display_name.toLowerCase().includes(q)).slice(0, 20).map(p => Object.assign(card(p), { following: follows(me.id, p.id) })); },
    sz_profile: a => {
      const me = need(a), p = byHandle(a.p_handle); if (!p) return null; const ids = new Set(all(T).filter(x => x.author_id === p.id).map(x => x.id));
      return Object.assign(card(p), { id: p.id, bio: p.bio || '', posts: ids.size, followers: all(F).filter(f => f.b === p.id).length, following_count: all(F).filter(f => f.a === p.id).length, likes: all(L).filter(l => ids.has(l.post_id)).length, following: follows(me.id, p.id) });
    },
    sz_set_bio: async a => { const me = need(a); me.bio = text(a.p_bio, 160); await store.save(P, me); return null; },
    sz_feed: a => {
      const me = need(a), p = a.p_handle ? byHandle(a.p_handle) : null; if (a.p_handle && !p) return [];
      return all(T).filter(x => (!p || x.author_id === p.id) && (!a.p_before || x.created_at < String(a.p_before)) && (!a.p_after || x.created_at > String(a.p_after))).sort(newest).slice(0, cap(a.p_limit, 20, 50))
        .map(x => post(x, me)).filter(Boolean).map(x => Object.assign(x, { body: x.body.replace(/^\[bg:\d\]\n?/, '') }));
    },
    sz_vfeed: a => {
      const me = need(a), p = a.p_handle ? byHandle(a.p_handle) : null; if (a.p_handle && !p) return []; const from = Math.max(0, Math.floor(Number(a.p_offset)) || 0);
      return all(T).filter(x => p ? x.author_id === p.id : a.p_mode !== 'following' || follows(me.id, x.author_id)).sort(newest).slice(from, from + cap(a.p_limit, 10, 50)).map(x => post(x, me)).filter(Boolean);
    },
    sz_post: async a => {
      const me = member(a), body = text(a.p_body, 1000); if (!body.replace(/^\[bg:\d\]\n?/, '').trim()) fail(400, 'Write something first.'); limit('post:' + me.id, 40, 36e5, "You're posting fast. Take a short break.");
      return post(await store.add(T, { author_id: me.id, body, views: 0 }), me);
    },
    sz_post_media: async a => {
      const me = member(a), f = store.find(M, String(a.p_media_url || '').split('/').pop()); if (!f || f.owner !== me.id || f.used) fail(400, 'Upload the file again.');
      f.used = true; await store.save(M, f); return post(await store.add(T, { author_id: me.id, body: text(a.p_body, 2200), media_url: f.url, media_kind: TYPES[f.ct], file: f.id, sound: text(a.p_sound, 80) || null, views: 0 }), me);
    },
    sz_delete_post: async a => {
      const me = need(a), x = getPost(a.p_post); if (x.author_id !== me.id && !isOwner(me)) fail(403, "You can't delete that.");
      if (x.file) await dropMedia(x.file); await drop(T, y => y.id === x.id); await drop(L, y => y.post_id === x.id); await drop(C, y => y.post_id === x.id); await store.save(); return null;
    },
    sz_view: a => { need(a); const x = getPost(a.p_post); x.views = (x.views || 0) + 1; return null; }, // saved with the next change
    sz_like: async a => {
      const me = need(a), x = getPost(a.p_post), had = all(L).find(l => l.post_id === x.id && l.profile_id === me.id); limit('like:' + me.id, 300, 36e5);
      if (had) { await drop(L, l => l === had); await store.save(); } else await store.add(L, { post_id: x.id, profile_id: me.id });
      return { liked: !had, likes: all(L).filter(l => l.post_id === x.id).length };
    },
    sz_follow: async a => {
      const me = need(a), p = byHandle(a.p_handle); if (!p || p.id === me.id) fail(400, "You can't follow that."); limit('like:' + me.id, 300, 36e5); const had = all(F).find(f => f.a === me.id && f.b === p.id);
      if (had) { await drop(F, f => f === had); await store.save(); } else await store.add(F, { a: me.id, b: p.id });
      return { following: !had, followers: all(F).filter(f => f.b === p.id).length };
    },
    sz_comments: a => { need(a); return all(C).filter(c => c.post_id === a.p_post).slice(-200).map(comment).filter(Boolean); },
    sz_comment: async a => { const me = member(a), x = getPost(a.p_post), body = text(a.p_body, 500); if (!body) fail(400, 'Write something first.'); limit('com:' + me.id, 100, 36e5, "You're commenting fast. Take a short break."); return comment(await store.add(C, { post_id: x.id, author_id: me.id, body })); },
    sz_delete_comment: async a => {
      const me = need(a), c = store.find(C, String(a.p_comment)); if (!c) return null; const x = store.find(T, c.post_id);
      if (c.author_id !== me.id && !(x && x.author_id === me.id) && !isOwner(me)) fail(403, "You can't delete that."); await drop(C, y => y === c); await store.save(); return null;
    },
    sz_pay_claim: async a => {
      const me = need(a), method = a.p_method === 'zelle' ? 'zelle' : 'cashapp'; if (isOwner(me)) return mine(me); const had = pendingOf(me);
      if (had) { had.method = method; await store.save(O, had); return mine(me); }
      if (all(O).filter(o => o.profile_id === me.id && o.status === 'rejected' && Date.parse(o.created_at) > Date.now() - 7 * DAY).length >= 2) fail(429, "We couldn't find your last payments. Email info@hsw365.net and we'll sort it out.");
      await store.add(O, { profile_id: me.id, email: me.email, handle: me.handle, method, amount_cents: PRICE, status: 'pending' });
      notify('website', 'PAYMENT SENT - SpeekZone', '@' + me.handle + ' says they sent $9.99 by ' + (method === 'zelle' ? 'Zelle' : 'Cash App') + ' for Verified.', 'https://hsw365.github.io/HSW365MEDIA/promo/payments.html'); return mine(me);
    }
  };
  async function owner(token) {
    if (ownerOk(String(token || '')) !== true) fail(401, 'Owner session ended. Enter your PIN again.', '28000');
    let p = all(P).find(isOwner) || await store.add(P, { handle: OWNER_TAG, display_name: OWNER_NAME, email: OWNER_EMAILS[0], is_owner: true, bio: '', free_until: null, paid_until: null });
    if (p.handle !== OWNER_TAG && !all(P).some(x => x !== p && x.handle === OWNER_TAG)) { if (p.handle === 'hsw365') p.display_name = OWNER_NAME; p.handle = OWNER_TAG; await store.save(P, p); }
    return Object.assign(mine(p), { token: session(p) });
  }

  /* ---------- http ---------- */
  const read = (req, max, msg) => new Promise((ok, no) => { const a = []; let n = 0; req.on('data', c => { n += c.length; if (n <= max) a.push(c); }); req.on('end', () => n > max ? no(Object.assign(new Error(msg), { status: 413, mine: true })) : ok(Buffer.concat(a))); req.on('error', no); });
  let renamed = false;
  async function handle(req, res, u, ip) {
    let code = 200, out;
    try {
      await store.load(); if (!renamed) { renamed = true; if (!all(P).some(isOwner)) await store.add(P, { handle: OWNER_TAG, display_name: OWNER_NAME, email: OWNER_EMAILS[0], is_owner: true, bio: 'Founder of SpeekZone. Turn negative into positive.', free_until: null, paid_until: null }); const o = all(P).find(isOwner); if (o && o.handle !== OWNER_TAG && !all(P).some(x => x !== o && x.handle === OWNER_TAG)) { if (o.handle === 'hsw365') o.display_name = OWNER_NAME; o.handle = OWNER_TAG; await store.save(P, o); } }
      const path = u.pathname.replace(/^\/speekzone/, ''), file = /^\/file\/([0-9a-f-]{36})$/.exec(path);
      if (file && (req.method === 'GET' || req.method === 'HEAD')) return await serve(file[1], req, res);
      if (path === '/file' && req.method === 'PUT') { const me = member({ p_token: String(req.headers.authorization || '').replace(/^Bearer /, '') }); out = await upload(req, me, (/^(localhost|127\.)/.test(req.headers.host || '') ? 'http://' : 'https://') + req.headers.host); }
      else {
        if (req.method !== 'POST') fail(404, 'Not found'); let b; try { b = JSON.parse((await read(req, 60000, 'That is too long.')).toString('utf8') || '{}'); } catch (e) { if (e.mine) throw e; fail(400, 'Bad request'); }
        const fn = path.replace(/^\/rpc\//, ''); if (path === '/owner') out = await owner(b && b.token); else if (path.startsWith('/rpc/') && Object.prototype.hasOwnProperty.call(calls, fn)) out = await calls[fn](b && typeof b === 'object' ? b : {}, ip); else fail(404, 'Not found');
      }
    } catch (e) { if (!e.mine) console.log('[speekzone] ' + e.message); code = e.mine ? e.status : 500; out = { message: e.mine ? e.message : 'Something went wrong. Please try again.', code: e.code }; }
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(out === undefined ? null : out));
  }
  const row = o => ({ id: 'speekzone:' + o.id, app: 'speekzone', handle: '@' + o.handle, email: o.email, method: o.method, reference: '@' + o.handle, amount_cents: o.amount_cents, created_at: o.created_at, status: o.status, decided_at: o.decided_at || null });
  const source = {
    list: async () => { await store.load(); return all(O).map(row); },
    decide: async (id, yes) => {
      await store.load(); const o = store.find(O, id); if (!o) return [404, { error: 'Payment not found.' }]; if (o.status !== 'pending') return [409, { error: 'That payment was already handled. Refresh to see it.' }];
      o.status = yes ? 'approved' : 'rejected'; o.decided_at = now(); const p = store.find(P, o.profile_id);
      if (yes && p) { p.paid_until = new Date(Math.max(Date.now(), Date.parse(p.paid_until) || 0, Date.parse(p.free_until) || 0) + 30 * DAY).toISOString(); await store.save(P, p); } // free days left are kept
      await store.save(O, o); return [200, { payment: row(o) }];
    }
  };
  return { handle, source, bytes: () => { try { return bytes(); } catch (e) { return 0; } } };
};
module.exports.TABLES = [P, T, C, L, F, O, M];
