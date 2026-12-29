/* BookPub365 by HSW365 Media: authors upload a PDF and sell it digitally, then turn it into a short series for YouTube.
 * No dependencies (Node 20+). Free hosting on Render; data in a private GitHub vault (see lib/store.js).
 *
 * Env:
 *   PUBLIC_URL        https://bookpub365.onrender.com (links, Stripe return URLs, sitemap)
 *   SESSION_SECRET    signs sign-in cookies and download links
 *   PREVIEW=1         whole site locked to the owner PIN (default on until launch)
 *   PLANS_LIVE=1      plan checkout on (off until the owner approves prices)
 *   STRIPE_SECRET_KEY card checkout for books and plans
 *   GITHUB_TOKEN, VAULT_REPO   durable storage; the same token starts iRun's Movie Studio runs (IRUN_REPO)
 *   WORKER_KEY        optional; iRun's bookpub-series workflow normally signs in with GitHub's OIDC token
 *   OWNER_API         HSW365 owner PIN service (default hsw365-chat /owner)
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   authors connect their own YouTube channel
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/store');
const U = require('./lib/util');
const pages = require('./lib/pages');

const PORT = process.env.PORT || 10000;
const BASE = (process.env.PUBLIC_URL || 'https://bookpub365.onrender.com').replace(/\/+$/, '');
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PREVIEW = (process.env.PREVIEW || '1') !== '0';
const PLANS_LIVE = process.env.PLANS_LIVE === '1';
const PREVIEW_KEY = process.env.PREVIEW_KEY || ''; /* a private preview link: /?preview=KEY opens the site on that browser */
const STRIPE = process.env.STRIPE_SECRET_KEY || '';
const WORKER_KEY = process.env.WORKER_KEY || '';
const OWNER_API = process.env.OWNER_API || 'https://hsw365-chat.onrender.com/owner';
const IRUN_REPO = process.env.IRUN_REPO || 'HSW365/iRUN';
const GOOGLE_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const MAX_PDF = 50 * 1048576;

const PLANS = {
  free: { id: 'free', name: 'Free', price: 0, fee: 5, books: 3, eps: 1, epsPer: 'one-time', yt: true,
    blurb: 'Publish and sell up to 3 books. Try the Movie Studio with one free episode.' },
  pro: { id: 'pro', name: 'Author Pro', price: Number(process.env.PRICE_PRO || 26), fee: 2, books: Infinity, eps: 4, epsPer: 'month', yt: true,
    blurb: 'Unlimited books, lower fees and 4 series episodes every month.' },
  studio: { id: 'studio', name: 'Studio', price: Number(process.env.PRICE_STUDIO || 96), fee: 0, books: Infinity, eps: 20, epsPer: 'month', yt: true,
    blurb: 'Keep every dollar of your sales and film 20 episodes a month for YouTube.' },
};
const GENRES = ['Fiction', 'Urban Fiction', 'Memoir', 'Self-Help', 'Faith & Spirit', 'Business', 'Thriller', 'Romance', 'Poetry', 'Children', 'Fantasy', 'History', 'Other'];

/* ---------------- sessions ---------------- */
function sign(v) { return crypto.createHmac('sha256', SECRET).update(String(v)).digest('base64url'); }
function mkSession(uid) { const exp = Date.now() + 90 * 864e5; const v = uid + '.' + exp; return v + '.' + sign(v); }
function readSession(raw) {
  const p = String(raw || '').split('.'); if (p.length !== 3) return null;
  const v = p[0] + '.' + p[1];
  if (!U.eq(p[2], sign(v)) || Number(p[1]) < Date.now()) return null;
  return p[0];
}
const ownerCache = new Map();
async function ownerOk(token) {
  if (!token) return false;
  const c = ownerCache.get(token); if (c && c.t > Date.now()) return c.ok;
  let ok = false;
  try {
    const r = await fetch(OWNER_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a: 'verify', token }) });
    ok = !!(await r.json()).ok;
  } catch (e) { ok = c ? c.ok : false; }
  ownerCache.set(token, { ok, t: Date.now() + (ok ? 10 * 60e3 : 30e3) });
  return ok;
}
async function who(req) {
  const ck = U.cookies(req);
  const db = await store.load();
  const uid = readSession(ck.bp_s);
  const user = uid && db.users[uid] ? db.users[uid] : null;
  const owner = await ownerOk(ck.bp_owner || req.headers['x-owner-token']);
  return { user, owner, db };
}

/* ---------------- plans & allowance ---------------- */
function planOf(u, owner) { if (owner) return Object.assign({}, PLANS.studio, { id: 'owner', name: 'Owner (all access)', eps: Infinity, books: Infinity }); return PLANS[u && u.plan] || PLANS.free; }
function month() { return new Date().toISOString().slice(0, 7); }
function epsUsed(db, uid) {
  const m = month(); let n = 0; let ever = 0;
  for (const s of Object.values(db.series)) if (s.authorId === uid) {
    for (const e of s.filmed || []) { ever++; if (String(e.at || '').slice(0, 7) === m) n++; }
    const pending = (s.renderEps || []).filter((x) => !(s.filmed || []).some((f) => f.n === x)).length; /* booked, not filmed yet */
    ever += pending; n += pending;
  }
  return { month: n, ever };
}
function epsLeft(db, u, owner) {
  const p = planOf(u, owner); if (p.eps === Infinity) return Infinity;
  const used = epsUsed(db, u.id);
  return Math.max(0, p.eps - (p.epsPer === 'month' ? used.month : used.ever));
}
async function refreshPlan(db, u) {
  if (!u || !u.plan || u.plan === 'free' || !u.planUntil || u.planUntil > Date.now()) return;
  if (STRIPE && u.stripeSub) {
    try {
      const s = await stripe('GET', '/v1/subscriptions/' + u.stripeSub);
      if (s.status === 'active' || s.status === 'trialing') { u.planUntil = (s.current_period_end || s.items?.data?.[0]?.current_period_end || 0) * 1000 + 864e5; store.save(); return; }
    } catch (e) { return; }
  }
  u.plan = 'free'; u.planUntil = null; store.save();
}

/* ---------------- Stripe (REST, no SDK) ---------------- */
function form(obj, prefix, out) {
  out = out || [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (v == null) continue;
    if (typeof v === 'object') form(v, key, out); else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(v));
  }
  return out.join('&');
}
async function stripe(method, p, body) {
  const r = await fetch('https://api.stripe.com' + p, {
    method, headers: { Authorization: 'Bearer ' + STRIPE, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body ? form(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || 'Stripe error');
  return j;
}

/* ---------------- helpers ---------------- */
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function html(res, code, body, extra) { res.writeHead(code, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, PREVIEW ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}, extra || {})); res.end(body); }
function redirect(res, to) { res.writeHead(302, { Location: to }); res.end(); }
function err(code, msg) { return Object.assign(new Error(msg), { code }); }
function pubUser(u) { return u && { id: u.id, name: u.name, email: u.email, plan: u.plan || 'free', planUntil: u.planUntil || null, payout: u.payout || null, bio: u.bio || '', yt: u.yt ? { channel: u.yt.channel || '' } : null, created: u.created }; }
function bookView(db, b) {
  const a = db.users[b.authorId];
  return {
    id: b.id, slug: b.slug, title: b.title, subtitle: b.subtitle || '', description: b.description || '', genre: b.genre || '',
    price: b.price, pages: b.pages || 0, status: b.status, cover: b.coverKey ? '/media/cover/' + b.id + '?v=' + (b.coverV || 1) : null,
    samples: (b.sampleKeys || []).map((k, i) => '/media/sample/' + b.id + '/' + i + '?v=' + (b.coverV || 1)),
    author: b.authorName || (a ? a.name : 'Author'), authorId: b.authorId, external: b.external || null, sales: b.sales || 0,
    hasFile: !!b.fileKey, created: b.created, updated: b.updated, palette: U.palette(b.id),
  };
}
function published(db) { return Object.values(db.books).filter((b) => b.status === 'published').sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || b.updated - a.updated); }
function uniqueSlug(db, title, id) {
  const base = U.slugify(title); let s = base; let i = 2;
  while (Object.values(db.books).some((b) => b.slug === s && b.id !== id)) s = base + '-' + i++;
  return s;
}
function event(db, type, data) { db.events.unshift({ t: Date.now(), type, ...data }); db.events.length = Math.min(db.events.length, 300); }

/* The founder's own books sell on hsw365.net (his store), shown on BookPub365 with a link there. */
function seed(db) {
  if (db.seeded) return;
  const shop = 'https://hsw365.net/collections/books-by-elvin-torres-sr';
  const list = [
    ['Hoodlum Soldier', 'A street kid, the U.S. Army and the war inside', 'Memoir'],
    ['Soldier 2 Convict', 'From the uniform to the cell, and the fight back', 'Memoir'],
    ['Ride Out', 'Loyalty has a price. Everybody pays it.', 'Urban Fiction'],
    ['Max Journey', 'One road, every lesson', 'Self-Help'],
    ['God, Who Am I?', 'Questions that turn negative into positive', 'Faith & Spirit'],
  ];
  const now = Date.now();
  list.forEach(([title, subtitle, genre], i) => {
    const id = 'founder' + i;
    db.books[id] = { id, authorId: 'founder', authorName: 'Elvin Torres Sr.', title, subtitle, genre, slug: U.slugify(title), price: 0,
      description: subtitle + '. By Elvin Torres Sr., U.S. Army veteran, author and founder of HSW365 Media. Available now at the HSW365 store.',
      status: 'published', external: shop, featured: true, created: now - i * 1000, updated: now - i * 1000 };
  });
  db.seeded = true; store.save();
}

/* ---------------- Movie Studio: hand-off to iRun ---------------- */
async function dispatchSeries(s) {
  if (store.mode !== 'github' || !process.env.GITHUB_TOKEN) return false;
  try {
    const r = await fetch('https://api.github.com/repos/' + IRUN_REPO + '/actions/workflows/bookpub-series.yml/dispatches', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'BookPub365', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { series_id: s.id, base: BASE } }),
    });
    return r.status === 204;
  } catch (e) { return false; }
}
/* The iRun workflow proves who it is with a GitHub Actions OIDC token: no shared secret to copy anywhere. */
let jwks = { t: 0, keys: [] };
async function githubKeys(force) {
  if (!force && jwks.t > Date.now()) return jwks.keys;
  const r = await fetch('https://token.actions.githubusercontent.com/.well-known/jwks');
  jwks = { t: Date.now() + 3600e3, keys: (await r.json()).keys || [] };
  return jwks.keys;
}
async function oidcOk(jwt) {
  const [h, p, sig] = String(jwt || '').split('.'); if (!h || !p || !sig) return false;
  let head, claims; try { head = JSON.parse(Buffer.from(h, 'base64url')); claims = JSON.parse(Buffer.from(p, 'base64url')); } catch (e) { return false; }
  if (head.alg !== 'RS256') return false;
  let jwk = (await githubKeys()).find((k) => k.kid === head.kid); if (!jwk) jwk = (await githubKeys(true)).find((k) => k.kid === head.kid); if (!jwk) return false;
  const good = crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'));
  const now = Date.now() / 1000;
  return good && claims.iss === 'https://token.actions.githubusercontent.com' && claims.aud === 'bookpub365' && claims.exp > now && claims.nbf <= now + 60 &&
    claims.repository === IRUN_REPO && String(claims.workflow_ref || '').startsWith(IRUN_REPO + '/.github/workflows/bookpub-series.yml@refs/heads/main');
}
async function workerOk(req) {
  if (WORKER_KEY && U.eq(req.headers['x-worker-key'] || '', WORKER_KEY)) return true;
  const a = String(req.headers.authorization || ''); return a.startsWith('Bearer ') ? oidcOk(a.slice(7)).catch(() => false) : false;
}
function fileToken(kind, id, mins) { const exp = Date.now() + (mins || 360) * 60e3; const v = kind + ':' + id + ':' + exp; return exp + '.' + sign(v); }
function fileTokenOk(kind, id, t) { const [exp, sig] = String(t || '').split('.'); return exp && sig && Number(exp) > Date.now() && U.eq(sig, sign(kind + ':' + id + ':' + exp)); }

/* ---------------- YouTube (author's own channel) ---------------- */
async function googleToken(refresh) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: GOOGLE_ID, client_secret: GOOGLE_SECRET, refresh_token: refresh, grant_type: 'refresh_token' }) });
  const j = await r.json(); if (!j.access_token) throw new Error('YouTube sign-in expired. Connect YouTube again.');
  return j.access_token;
}
async function ytUpload(u, buf, meta) {
  const tok = await googleToken(u.yt.refresh);
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(buf.length) },
    body: JSON.stringify({ snippet: { title: meta.title.slice(0, 100), description: meta.description.slice(0, 4900), tags: meta.tags.slice(0, 15), categoryId: '1' },
      status: { privacyStatus: meta.privacy, selfDeclaredMadeForKids: false } }),
  });
  if (!init.ok || !init.headers.get('location')) throw new Error('YouTube did not accept the upload (' + init.status + ').');
  const up = await fetch(init.headers.get('location'), { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: buf });
  const j = await up.json().catch(() => ({}));
  if (!up.ok || !j.id) throw new Error('YouTube upload failed (' + up.status + ').');
  return j.id;
}

/* ---------------- API ---------------- */
async function api(req, res, u, ctx) {
  const { user, owner, db } = ctx;
  const p = u.pathname; const m = req.method;
  const need = () => { if (!user) throw err(401, 'Sign in first.'); return user; };
  let r;

  if (p === '/api/owner/session' && m === 'POST') {
    const b = await U.readJson(req);
    if (b.token && await ownerOk(b.token)) { U.setCookie(res, 'bp_owner', b.token, 3650); return send(res, 200, { ok: true }); }
    U.setCookie(res, 'bp_owner', '', 0); return send(res, 200, { ok: false });
  }
  if (p === '/api/config' && m === 'GET') {
    return send(res, 200, { ok: true, preview: PREVIEW, plansLive: PLANS_LIVE, payments: !!STRIPE, storage: store.mode, studio: store.mode === 'github',
      youtube: !!(GOOGLE_ID && GOOGLE_SECRET), genres: GENRES, plans: Object.values(PLANS).map((x) => ({ ...x, books: x.books === Infinity ? null : x.books })) });
  }
  if (p === '/api/me' && m === 'GET') {
    if (user) await refreshPlan(db, user);
    const plan = planOf(user, owner);
    return send(res, 200, { ok: true, user: pubUser(user), owner, plan: { ...plan, books: plan.books === Infinity ? null : plan.books, eps: plan.eps === Infinity ? null : plan.eps },
      epsLeft: user || owner ? (owner ? null : epsLeft(db, user, owner)) : 0 });
  }

  /* ---- accounts ---- */
  if (p === '/api/auth/signup' && m === 'POST') {
    const b = await U.readJson(req);
    const email = String(b.email || '').trim().toLowerCase(); const name = String(b.name || '').trim().slice(0, 80); const pw = String(b.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw err(400, 'Enter a real email address.');
    if (!name) throw err(400, 'Add your name or pen name.');
    if (pw.length < 8) throw err(400, 'Use at least 8 characters for your password.');
    if (db.emails[email]) throw err(409, 'That email already has an account. Sign in instead.');
    const salt = crypto.randomBytes(16).toString('hex');
    const nu = { id: store.id(), email, name, salt, hash: U.hashPw(pw, salt), plan: 'free', created: Date.now() };
    db.users[nu.id] = nu; db.emails[email] = nu.id; event(db, 'signup', { uid: nu.id });
    for (const o of Object.values(db.orders)) if (o.email === email && !o.buyerId) o.buyerId = nu.id;
    await store.save(true);
    U.setCookie(res, 'bp_s', mkSession(nu.id), 90);
    return send(res, 200, { ok: true, user: pubUser(nu) });
  }
  if (p === '/api/auth/login' && m === 'POST') {
    const b = await U.readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    const uid = db.emails[email]; const x = uid && db.users[uid];
    if (!x || !U.eq(U.hashPw(String(b.password || ''), x.salt), x.hash)) throw err(401, 'Email or password is not right.');
    U.setCookie(res, 'bp_s', mkSession(x.id), 90);
    return send(res, 200, { ok: true, user: pubUser(x) });
  }
  if (p === '/api/auth/logout' && m === 'POST') { U.setCookie(res, 'bp_s', '', 0); return send(res, 200, { ok: true }); }
  if (p === '/api/profile' && m === 'POST') {
    const me = need(); const b = await U.readJson(req);
    if (b.name) me.name = String(b.name).trim().slice(0, 80);
    if (b.bio != null) me.bio = String(b.bio).slice(0, 1200);
    if (b.payout) {
      const method = ['paypal', 'cashapp', 'zelle', 'venmo'].includes(b.payout.method) ? b.payout.method : 'paypal';
      me.payout = { method, handle: String(b.payout.handle || '').trim().slice(0, 120) };
    }
    store.save(); return send(res, 200, { ok: true, user: pubUser(me) });
  }

  /* ---- books ---- */
  if (p === '/api/books' && m === 'POST') {
    const me = need(); const b = await U.readJson(req);
    const mine = Object.values(db.books).filter((x) => x.authorId === me.id && x.status !== 'removed').length;
    const plan = planOf(me, owner);
    if (mine >= plan.books) throw err(402, 'Your ' + plan.name + ' plan holds ' + plan.books + ' books. Upgrade to add more.');
    const title = String(b.title || '').trim().slice(0, 140);
    if (!title) throw err(400, 'Give your book a title.');
    const nb = { id: store.id(), authorId: me.id, title, slug: uniqueSlug(db, title), subtitle: '', description: '', genre: 'Fiction', price: 999,
      status: 'draft', created: Date.now(), updated: Date.now(), sales: 0 };
    db.books[nb.id] = nb; store.save();
    return send(res, 200, { ok: true, book: bookView(db, nb) });
  }
  if (p === '/api/my/books' && m === 'GET') {
    const me = need();
    return send(res, 200, { ok: true, books: Object.values(db.books).filter((b) => b.authorId === me.id && b.status !== 'removed').sort((a, b) => b.updated - a.updated).map((b) => bookView(db, b)) });
  }
  if ((r = /^\/api\/books\/([\w-]+)$/.exec(p)) && m === 'PATCH') {
    const me = need(); const bk = db.books[r[1]];
    if (!bk || (bk.authorId !== me.id && !owner)) throw err(404, 'Book not found.');
    const b = await U.readJson(req);
    if (b.title != null) { const t = String(b.title).trim().slice(0, 140); if (t) { bk.title = t; if (bk.status === 'draft') bk.slug = uniqueSlug(db, t, bk.id); } }
    if (b.subtitle != null) bk.subtitle = String(b.subtitle).slice(0, 180);
    if (b.description != null) bk.description = String(b.description).slice(0, 6000);
    if (b.genre != null && GENRES.includes(b.genre)) bk.genre = b.genre;
    if (b.price != null) { const c = Math.round(Number(b.price) * 100); if (!(c === 0 || (c >= 99 && c <= 99999))) throw err(400, 'Set a price of $0 (free) or between $0.99 and $999.99.'); bk.price = c; }
    if (b.pages != null) bk.pages = Math.max(0, Math.min(5000, Number(b.pages) || 0));
    bk.updated = Date.now(); store.save();
    return send(res, 200, { ok: true, book: bookView(db, bk) });
  }
  if ((r = /^\/api\/books\/([\w-]+)\/file\/(pdf|cover|sample)(?:\/(\d))?$/.exec(p)) && m === 'PUT') {
    const me = need(); const bk = db.books[r[1]];
    if (!bk || (bk.authorId !== me.id && !owner)) throw err(404, 'Book not found.');
    const kind = r[2]; const ct = String(req.headers['content-type'] || '');
    const buf = await U.readBody(req, kind === 'pdf' ? MAX_PDF : 4 * 1048576);
    if (kind === 'pdf') {
      if (buf.slice(0, 5).toString() !== '%PDF-') throw err(400, 'That file is not a PDF.');
      const key = 'books/' + bk.id + '/' + store.id(12) + '.pdf';
      await store.putFile(key, buf);
      if (bk.fileKey) store.delFile(bk.fileKey).catch(() => {});
      bk.fileKey = key; bk.fileSize = buf.length;
    } else {
      if (!/^image\/(jpeg|png|webp)$/.test(ct)) throw err(400, 'Use a JPG, PNG or WebP image.');
      const ext = ct.split('/')[1].replace('jpeg', 'jpg');
      if (kind === 'cover') { const key = 'books/' + bk.id + '/cover.' + ext; await store.putFile(key, buf); bk.coverKey = key; bk.coverType = ct; bk.coverV = (bk.coverV || 0) + 1; }
      else {
        const n = Number(r[3] || 0); if (n > 5) throw err(400, 'Up to 6 sample pages.');
        const key = 'books/' + bk.id + '/sample-' + n + '.' + ext; await store.putFile(key, buf);
        bk.sampleKeys = bk.sampleKeys || []; bk.sampleKeys[n] = key; bk.sampleKeys = bk.sampleKeys.filter(Boolean); bk.sampleType = ct;
      }
    }
    bk.updated = Date.now(); await store.save(true);
    return send(res, 200, { ok: true, book: bookView(db, bk) });
  }
  if ((r = /^\/api\/books\/([\w-]+)\/(publish|unpublish|delete)$/.exec(p)) && m === 'POST') {
    const me = need(); const bk = db.books[r[1]];
    if (!bk || (bk.authorId !== me.id && !owner)) throw err(404, 'Book not found.');
    const b = await U.readJson(req);
    if (r[2] === 'publish') {
      if (!bk.fileKey) throw err(400, 'Upload your book PDF first.');
      if (!bk.description || bk.description.length < 40) throw err(400, 'Write a description of at least a couple of sentences.');
      if (!b.rights) throw err(400, 'Confirm that you own the rights to sell this book.');
      bk.rightsAt = Date.now(); bk.status = 'published'; event(db, 'publish', { bid: bk.id });
    } else if (r[2] === 'unpublish') bk.status = 'draft';
    else { if (bk.sales) { bk.status = 'removed'; } else { delete db.books[bk.id]; } }
    bk.updated = Date.now(); await store.save(true);
    return send(res, 200, { ok: true });
  }

  /* ---- buying ---- */
  if (p === '/api/checkout/book' && m === 'POST') {
    const b = await U.readJson(req); const bk = db.books[b.bookId];
    if (!bk || bk.status !== 'published' || bk.external) throw err(404, 'That book is not for sale here.');
    const email = String((user && user.email) || b.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw err(400, 'Enter your email so your book stays in your library.');
    const author = db.users[bk.authorId]; const plan = PLANS[(author && author.plan) || 'free'] || PLANS.free;
    const fee = Math.round(bk.price * plan.fee / 100);
    const o = { id: store.id(), bookId: bk.id, authorId: bk.authorId, email, buyerId: user ? user.id : (db.emails[email] || null), amount: bk.price, fee, authorNet: bk.price - fee,
      status: bk.price === 0 ? 'paid' : 'pending', token: store.id(16), created: Date.now() };
    db.orders[o.id] = o;
    if (bk.price === 0) { bk.sales = (bk.sales || 0) + 1; event(db, 'sale', { bid: bk.id, amount: 0 }); await store.save(true); return send(res, 200, { ok: true, url: '/order/' + o.id + '?t=' + o.token }); }
    if (!STRIPE) { delete db.orders[o.id]; throw err(503, 'Checkout opens when payments are switched on.'); }
    const s = await stripe('POST', '/v1/checkout/sessions', {
      mode: 'payment', customer_email: email, success_url: BASE + '/checkout/done?o=' + o.id + '&s={CHECKOUT_SESSION_ID}', cancel_url: BASE + '/book/' + bk.slug,
      line_items: { 0: { quantity: 1, price_data: { currency: 'usd', unit_amount: bk.price, product_data: { name: bk.title + ' (digital edition)', description: 'PDF ebook by ' + (author ? author.name : 'the author') + ' on BookPub365' } } } },
      metadata: { order_id: o.id, book_id: bk.id }, payment_intent_data: { metadata: { order_id: o.id } },
    });
    o.session = s.id; await store.save(true);
    return send(res, 200, { ok: true, url: s.url });
  }
  if (p === '/api/checkout/plan' && m === 'POST') {
    const me = need(); const b = await U.readJson(req); const plan = PLANS[b.plan];
    if (!plan || plan.id === 'free') throw err(400, 'Pick a plan.');
    if (!PLANS_LIVE || !STRIPE) throw err(503, 'Plans open for purchase at launch.');
    const s = await stripe('POST', '/v1/checkout/sessions', {
      mode: 'subscription', customer_email: me.email, client_reference_id: me.id,
      success_url: BASE + '/checkout/plan?s={CHECKOUT_SESSION_ID}', cancel_url: BASE + '/pricing',
      line_items: { 0: { quantity: 1, price_data: { currency: 'usd', unit_amount: plan.price * 100, recurring: { interval: 'month' }, product_data: { name: 'BookPub365 ' + plan.name } } } },
      metadata: { uid: me.id, plan: plan.id }, subscription_data: { metadata: { uid: me.id, plan: plan.id } },
    });
    return send(res, 200, { ok: true, url: s.url });
  }
  if (p === '/api/my/library' && m === 'GET') {
    const me = need();
    const list = Object.values(db.orders).filter((o) => o.status === 'paid' && (o.buyerId === me.id || o.email === me.email)).sort((a, b) => b.created - a.created)
      .map((o) => ({ id: o.id, url: '/order/' + o.id + '?t=' + o.token, book: db.books[o.bookId] ? bookView(db, db.books[o.bookId]) : null, at: o.created }));
    return send(res, 200, { ok: true, orders: list });
  }
  if (p === '/api/my/sales' && m === 'GET') {
    const me = need();
    const sales = Object.values(db.orders).filter((o) => o.authorId === me.id && o.status === 'paid').sort((a, b) => b.created - a.created);
    const paidOut = Object.values(db.payouts).filter((x) => x.uid === me.id && x.status === 'paid').reduce((s, x) => s + x.amount, 0);
    const pending = Object.values(db.payouts).filter((x) => x.uid === me.id && x.status === 'requested').reduce((s, x) => s + x.amount, 0);
    const earned = sales.reduce((s, o) => s + o.authorNet, 0);
    return send(res, 200, { ok: true, earned, paidOut, pending, available: Math.max(0, earned - paidOut - pending),
      sales: sales.slice(0, 200).map((o) => ({ at: o.created, title: (db.books[o.bookId] || {}).title || 'Book', amount: o.amount, fee: o.fee, net: o.authorNet })),
      payouts: Object.values(db.payouts).filter((x) => x.uid === me.id).sort((a, b) => b.at - a.at) });
  }
  if (p === '/api/payouts' && m === 'POST') {
    const me = need();
    if (!me.payout || !me.payout.handle) throw err(400, 'Add where you want to be paid in Settings first.');
    const earned = Object.values(db.orders).filter((o) => o.authorId === me.id && o.status === 'paid').reduce((s, o) => s + o.authorNet, 0);
    const used = Object.values(db.payouts).filter((x) => x.uid === me.id && x.status !== 'rejected').reduce((s, x) => s + x.amount, 0);
    const avail = earned - used; if (avail < 2500) throw err(400, 'You can request a payout once you have $25 or more.');
    const po = { id: store.id(), uid: me.id, amount: avail, method: me.payout.method, handle: me.payout.handle, status: 'requested', at: Date.now() };
    db.payouts[po.id] = po; event(db, 'payout', { uid: me.id, amount: avail }); store.save();
    return send(res, 200, { ok: true, payout: po });
  }

  /* ---- Movie Studio ---- */
  if (p === '/api/series' && m === 'GET') {
    const me = need();
    const list = Object.values(db.series).filter((s) => s.authorId === me.id || (owner && s.authorId === me.id)).sort((a, b) => b.created - a.created);
    return send(res, 200, { ok: true, left: owner ? null : epsLeft(db, me, owner), series: list.map((s) => seriesView(db, s)) });
  }
  if (p === '/api/series' && m === 'POST') {
    const me = need(); const b = await U.readJson(req); const bk = db.books[b.bookId];
    if (!bk || (bk.authorId !== me.id && !owner) || !bk.fileKey) throw err(404, 'Pick one of your books with a PDF uploaded.');
    const eps = Math.max(1, Math.min(12, Number(b.episodes) || 3));
    const film = Math.max(1, Math.min(eps, Number(b.film) || 1));
    const left = epsLeft(db, me, owner);
    if (left !== Infinity && film > left) throw err(402, left ? 'Your plan has ' + left + ' episode(s) left this period.' : 'You have used this period\'s episodes. Upgrade for more.');
    const s = { id: store.id(), bookId: bk.id, authorId: me.id, title: bk.title, author: bk.authorName || me.name, episodes: eps, film,
      aspect: b.aspect === '16:9' ? '16:9' : '9:16', look: ['cinematic', 'noir', 'anime', 'documentary'].includes(b.look) ? b.look : 'cinematic',
      status: 'queued', progress: 'Waiting for the studio', eps: [], filmed: [], renderEps: Array.from({ length: film }, (_, i) => i + 1), post: !!(owner && b.postHoodstar), created: Date.now(), updated: Date.now() };
    db.series[s.id] = s; await store.save(true);
    s.dispatched = await dispatchSeries(s);
    if (!s.dispatched) s.progress = 'Queued. The studio starts once it is connected.';
    store.save();
    return send(res, 200, { ok: true, series: seriesView(db, s) });
  }
  if ((r = /^\/api\/series\/([\w-]+)\/retry$/.exec(p)) && m === 'POST') {
    const me = need(); const s = db.series[r[1]]; if (!s || s.authorId !== me.id) throw err(404, 'Series not found.');
    s.status = s.plan ? (s.renderEps && s.renderEps.length ? 'render_queued' : 'ready') : 'queued'; s.error = null; s.progress = 'Starting again'; s.updated = Date.now();
    await store.save(true); await dispatchSeries(s); return send(res, 200, { ok: true, series: seriesView(db, s) });
  }
  if ((r = /^\/api\/series\/([\w-]+)\/film$/.exec(p)) && m === 'POST') {
    const me = need(); const s = db.series[r[1]]; if (!s || s.authorId !== me.id) throw err(404, 'Series not found.');
    const b = await U.readJson(req); const want = [].concat(b.episodes || []).map(Number).filter((n) => n >= 1 && n <= (s.eps.length || s.episodes));
    const fresh = want.filter((n) => !(s.renderEps || []).includes(n) && !(s.filmed || []).some((f) => f.n === n));
    const left = epsLeft(db, me, owner); if (left !== Infinity && fresh.length > left) throw err(402, 'Your plan has ' + left + ' episode(s) left this period.');
    s.renderEps = Array.from(new Set([...(s.renderEps || []), ...want])); s.status = 'render_queued'; s.error = null; s.progress = 'Filming queued'; s.updated = Date.now();
    await store.save(true); await dispatchSeries(s);
    return send(res, 200, { ok: true, series: seriesView(db, s) });
  }
  if ((r = /^\/api\/series\/([\w-]+)\/youtube\/(\d+)$/.exec(p)) && m === 'POST') {
    const me = need(); const s = db.series[r[1]]; if (!s || s.authorId !== me.id) throw err(404, 'Series not found.');
    const ep = (s.eps || []).find((e) => e.n === Number(r[2])); if (!ep || !ep.videoKey) throw err(400, 'Film this episode first.');
    const b = await U.readJson(req);
    const bk = db.books[s.bookId];
    const meta = { title: String(b.title || (s.title + ' | Episode ' + ep.n + ': ' + ep.title)).slice(0, 100),
      description: String(b.description || (ep.logline || '') + '\n\nRead the full book: ' + BASE + '/book/' + (bk ? bk.slug : '') + '\nMade with BookPub365 by HSW365 Media.'),
      tags: [s.title, s.author, 'book series', 'short film', 'BookPub365'].filter(Boolean), privacy: ['public', 'unlisted', 'private'].includes(b.privacy) ? b.privacy : 'public' };
    if (owner && b.channel === 'hoodstar365') { ep.postWanted = meta; s.status = 'post_queued'; await store.save(true); await dispatchSeries(s); return send(res, 200, { ok: true, queued: true }); }
    if (!me.yt || !me.yt.refresh) throw err(400, 'Connect your YouTube channel first.');
    const buf = await store.getFile(ep.videoKey);
    const vid = await ytUpload(me, buf, meta);
    ep.youtube = 'https://youtube.com/watch?v=' + vid; ep.postedAt = Date.now(); store.save();
    return send(res, 200, { ok: true, url: ep.youtube });
  }

  /* ---- iRun worker ---- */
  if ((r = /^\/api\/worker\/series\/([\w-]+)$/.exec(p)) && m === 'GET') {
    if (!(await workerOk(req))) throw err(403, 'Not allowed.');
    const s = db.series[r[1]]; if (!s) throw err(404, 'No such series.');
    const bk = db.books[s.bookId];
    return send(res, 200, { ok: true, series: { ...s, slug: bk ? bk.slug : '', pdf: BASE + '/worker/pdf/' + s.id + '?t=' + fileToken('pdf', s.id, 600) } });
  }
  if ((r = /^\/api\/worker\/series\/([\w-]+)$/.exec(p)) && m === 'POST') {
    if (!(await workerOk(req))) throw err(403, 'Not allowed.');
    const s = db.series[r[1]]; if (!s) throw err(404, 'No such series.');
    const b = await U.readJson(req);
    ['status', 'progress', 'error', 'logline', 'plan'].forEach((k) => { if (b[k] !== undefined) s[k] = b[k]; });
    if (b.status && b.status !== 'failed') s.error = null;
    if (Array.isArray(b.eps)) s.eps = b.eps.map((e) => Object.assign({}, (s.eps || []).find((x) => x.n === e.n) || {}, { n: e.n, title: String(e.title || '').slice(0, 120), logline: String(e.logline || '').slice(0, 400) }));
    if (Array.isArray(b.renderEps)) s.renderEps = b.renderEps;
    if (b.posted) { const ep = s.eps.find((e) => e.n === b.posted.n); if (ep) { ep.youtube = b.posted.url; ep.postedAt = Date.now(); delete ep.postWanted; } }
    s.updated = Date.now(); await store.save(true);
    return send(res, 200, { ok: true });
  }
  if ((r = /^\/api\/worker\/series\/([\w-]+)\/episode\/(\d+)$/.exec(p)) && m === 'GET') {
    if (!(await workerOk(req))) throw err(403, 'Not allowed.');
    const s = db.series[r[1]]; const ep = s && (s.eps || []).find((e) => e.n === Number(r[2]));
    const buf = ep && ep.videoKey ? await store.getFile(ep.videoKey) : null; if (!buf) throw err(404, 'No video.');
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': buf.length }); return res.end(buf);
  }
  if ((r = /^\/api\/worker\/series\/([\w-]+)\/episode\/(\d+)$/.exec(p)) && m === 'PUT') {
    if (!(await workerOk(req))) throw err(403, 'Not allowed.');
    const s = db.series[r[1]]; if (!s) throw err(404, 'No such series.');
    const n = Number(r[2]); const buf = await U.readBody(req, MAX_PDF);
    const key = 'series/' + s.id + '/ep' + String(n).padStart(2, '0') + '-' + store.id(6) + '.mp4';
    await store.putFile(key, buf);
    let ep = s.eps.find((e) => e.n === n); if (!ep) { ep = { n, title: 'Episode ' + n }; s.eps.push(ep); }
    if (ep.videoKey) store.delFile(ep.videoKey).catch(() => {});
    ep.videoKey = key; ep.seconds = Number(req.headers['x-seconds'] || 0) || null; ep.at = Date.now();
    s.filmed = s.filmed || []; if (!s.filmed.some((f) => f.n === n)) s.filmed.push({ n, at: new Date().toISOString() });
    s.renderEps = (s.renderEps || []).filter((x) => x !== n); s.updated = Date.now(); await store.save(true);
    return send(res, 200, { ok: true });
  }

  /* ---- owner ---- */
  if (p === '/api/admin/overview' && m === 'GET') {
    if (!owner) throw err(403, 'Owner only.');
    const paid = Object.values(db.orders).filter((o) => o.status === 'paid');
    const plans = { free: 0, pro: 0, studio: 0 }; Object.values(db.users).forEach((x) => { plans[x.plan || 'free'] = (plans[x.plan || 'free'] || 0) + 1; });
    return send(res, 200, { ok: true, storage: store.mode, payments: !!STRIPE, preview: PREVIEW, plansLive: PLANS_LIVE,
      totals: { authors: Object.keys(db.users).length, books: Object.values(db.books).filter((b) => b.status === 'published' && !b.external).length, sales: paid.length,
        gross: paid.reduce((s, o) => s + o.amount, 0), fees: paid.reduce((s, o) => s + o.fee, 0), mrr: plans.pro * PLANS.pro.price + plans.studio * PLANS.studio.price, plans },
      payouts: Object.values(db.payouts).filter((x) => x.status === 'requested').map((x) => ({ ...x, name: (db.users[x.uid] || {}).name, email: (db.users[x.uid] || {}).email })),
      books: Object.values(db.books).filter((b) => !b.external).sort((a, b) => b.updated - a.updated).slice(0, 100).map((b) => ({ ...bookView(db, b), authorEmail: (db.users[b.authorId] || {}).email })),
      events: db.events.slice(0, 40) });
  }
  if ((r = /^\/api\/admin\/payouts\/([\w-]+)\/(paid|rejected)$/.exec(p)) && m === 'POST') {
    if (!owner) throw err(403, 'Owner only.'); const po = db.payouts[r[1]]; if (!po) throw err(404, 'Not found.');
    po.status = r[2]; po.doneAt = Date.now(); store.save(); return send(res, 200, { ok: true });
  }
  if ((r = /^\/api\/admin\/books\/([\w-]+)\/takedown$/.exec(p)) && m === 'POST') {
    if (!owner) throw err(403, 'Owner only.'); const bk = db.books[r[1]]; if (!bk) throw err(404, 'Not found.');
    bk.status = 'removed'; bk.updated = Date.now(); event(db, 'takedown', { bid: bk.id }); store.save(); return send(res, 200, { ok: true });
  }
  throw err(404, 'Not found.');
}
function seriesView(db, s) {
  return { id: s.id, bookId: s.bookId, title: s.title, episodes: s.episodes, film: s.film, aspect: s.aspect, look: s.look, status: s.status, progress: s.progress, error: s.error || null,
    logline: s.logline || '', created: s.created, updated: s.updated, renderEps: s.renderEps || [],
    eps: (s.eps || []).map((e) => ({ n: e.n, title: e.title, logline: e.logline || '', video: e.videoKey ? '/media/ep/' + s.id + '/' + e.n : null, seconds: e.seconds || null, youtube: e.youtube || null, posting: !!e.postWanted })) };
}

/* ---------------- media ---------------- */
async function media(req, res, u, ctx) {
  const { db, user, owner } = ctx; let r;
  const sendBuf = (buf, type, extra) => { if (!buf) { res.writeHead(404); return res.end(); } res.writeHead(200, Object.assign({ 'Content-Type': type, 'Content-Length': buf.length }, extra || {})); res.end(buf); };
  if ((r = /^\/media\/cover\/([\w-]+)$/.exec(u.pathname))) {
    const b = db.books[r[1]]; if (!b || !b.coverKey || (b.status !== 'published' && !(user && user.id === b.authorId) && !owner)) { res.writeHead(404); return res.end(); }
    return sendBuf(await store.getFile(b.coverKey), b.coverType || 'image/jpeg', { 'Cache-Control': 'public, max-age=86400' });
  }
  if ((r = /^\/media\/sample\/([\w-]+)\/(\d)$/.exec(u.pathname))) {
    const b = db.books[r[1]]; const k = b && (b.sampleKeys || [])[Number(r[2])];
    if (!k || (b.status !== 'published' && !(user && user.id === b.authorId) && !owner)) { res.writeHead(404); return res.end(); }
    return sendBuf(await store.getFile(k), b.sampleType || 'image/jpeg', { 'Cache-Control': 'public, max-age=86400' });
  }
  if ((r = /^\/media\/ep\/([\w-]+)\/(\d+)$/.exec(u.pathname))) {
    const s = db.series[r[1]]; const ep = s && (s.eps || []).find((e) => e.n === Number(r[2]));
    if (!ep || !ep.videoKey || !((user && user.id === s.authorId) || owner)) { res.writeHead(404); return res.end(); }
    const buf = await store.getFile(ep.videoKey); if (!buf) { res.writeHead(404); return res.end(); }
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? Number(range[1]) : 0; const end = range[2] ? Math.min(Number(range[2]), buf.length - 1) : buf.length - 1;
      res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes ' + start + '-' + end + '/' + buf.length, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      return res.end(buf.subarray(start, end + 1));
    }
    return sendBuf(buf, 'video/mp4', { 'Accept-Ranges': 'bytes', 'Content-Disposition': u.searchParams.get('dl') ? 'attachment; filename="' + U.slugify(s.title) + '-ep' + ep.n + '.mp4"' : 'inline' });
  }
  if ((r = /^\/worker\/pdf\/([\w-]+)$/.exec(u.pathname))) {
    const s = db.series[r[1]]; const b = s && db.books[s.bookId];
    if (!b || !fileTokenOk('pdf', s.id, u.searchParams.get('t'))) { res.writeHead(403); return res.end(); }
    return sendBuf(await store.getFile(b.fileKey), 'application/pdf');
  }
  if ((r = /^\/download\/([\w-]+)$/.exec(u.pathname))) {
    const o = db.orders[r[1]]; const b = o && db.books[o.bookId];
    if (!o || o.status !== 'paid' || !b || !U.eq(u.searchParams.get('t') || '', o.token)) { res.writeHead(403); return res.end('This download link is not valid.'); }
    o.downloads = (o.downloads || 0) + 1; store.save();
    return sendBuf(await store.getFile(b.fileKey), 'application/pdf', { 'Content-Disposition': 'attachment; filename="' + U.slugify(b.title) + '.pdf"', 'Cache-Control': 'private, no-store' });
  }
  res.writeHead(404); res.end();
}

/* ---------------- static ---------------- */
const PUB = path.join(__dirname, 'public');
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };
function serveStatic(u, res) {
  const f = path.normalize(path.join(PUB, u.pathname.replace(/^\/static\//, '/')));
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' });
  fs.createReadStream(f).pipe(res); return true;
}

/* ---------------- server ---------------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, BASE);
  try {
    if (u.pathname === '/health') return send(res, 200, { ok: true, service: 'bookpub365', storage: store.mode });
    if (u.pathname.startsWith('/static/') && serveStatic(u, res)) return;
    if (u.pathname === '/favicon.ico') { res.writeHead(302, { Location: '/static/img/favicon.png' }); return res.end(); }
    const ctx = await who(req); seed(ctx.db);
    if (u.pathname.startsWith('/api/worker/') || u.pathname.startsWith('/worker/')) return u.pathname.startsWith('/api/') ? await api(req, res, u, ctx) : await media(req, res, u, ctx);
    if (u.pathname === '/api/owner/session' || u.pathname === '/api/config') return await api(req, res, u, ctx);
    if (u.pathname === '/llms.txt' && !PREVIEW) { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('# BookPub365\n\n> BookPub365 by HSW365 Media LLC is a free self-publishing platform: authors upload a PDF ebook, sell it worldwide and turn it into a short YouTube series with the built-in Movie Studio.\n\n- Bookstore: ' + BASE + '/store\n- Pricing: ' + BASE + '/pricing (Free, Author Pro $' + PLANS.pro.price + '/mo, Studio $' + PLANS.studio.price + '/mo)\n- Movie Studio: ' + BASE + '/studio\n- Founder: Elvin Torres Sr. (Hoodstar365), U.S. Army veteran and author. Social: @hsw365media, @hoodstar365\n- Company: https://hsw365.net\n'); }
    if (u.pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(PREVIEW ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api/\nDisallow: /order/\nSitemap: ' + BASE + '/sitemap.xml\n'); }
    /* Preview: everything but the owner sign-in is locked until launch. */
    if (PREVIEW && PREVIEW_KEY && u.searchParams.get('preview') && U.eq(u.searchParams.get('preview'), PREVIEW_KEY)) { U.setCookie(res, 'bp_pv', sign('pv:' + PREVIEW_KEY), 30); return redirect(res, u.pathname); }
    const viewer = PREVIEW_KEY && U.eq(U.cookies(req).bp_pv || '', sign('pv:' + PREVIEW_KEY));
    if (PREVIEW && !ctx.owner && !viewer && !u.pathname.startsWith('/download/') && !u.pathname.startsWith('/order/')) {
      if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/media/')) return send(res, 403, { ok: false, error: 'BookPub365 is in private preview.' });
      return html(res, 200, pages.locked());
    }
    if (u.pathname.startsWith('/api/')) return await api(req, res, u, ctx);
    if (u.pathname.startsWith('/media/') || u.pathname.startsWith('/download/')) return await media(req, res, u, ctx);
    if (u.pathname === '/sitemap.xml') { res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end(pages.sitemap(BASE, published(ctx.db))); }

    const view = { db: ctx.db, user: ctx.user, owner: ctx.owner, base: BASE, plans: PLANS, genres: GENRES, preview: PREVIEW, plansLive: PLANS_LIVE, payments: !!STRIPE, bv: (b) => bookView(ctx.db, b) };
    let r;
    if (u.pathname === '/') return html(res, 200, pages.home(view, published(ctx.db).slice(0, 12)));
    if (u.pathname === '/store') {
      const q = (u.searchParams.get('q') || '').toLowerCase().slice(0, 80); const g = u.searchParams.get('genre') || '';
      const list = published(ctx.db).filter((b) => (!g || b.genre === g) && (!q || (b.title + ' ' + (b.subtitle || '') + ' ' + (b.authorName || (ctx.db.users[b.authorId] || {}).name || '')).toLowerCase().includes(q)));
      return html(res, 200, pages.store(view, list, q, g));
    }
    if ((r = /^\/book\/([a-z0-9-]+)$/.exec(u.pathname))) {
      const b = Object.values(ctx.db.books).find((x) => x.slug === r[1] && (x.status === 'published' || (ctx.user && x.authorId === ctx.user.id) || ctx.owner));
      if (!b) return html(res, 404, pages.notFound(view));
      const more = published(ctx.db).filter((x) => x.authorId === b.authorId && x.id !== b.id).slice(0, 4);
      return html(res, 200, pages.book(view, b, more));
    }
    if ((r = /^\/author\/([\w-]+)$/.exec(u.pathname))) {
      const a = ctx.db.users[r[1]]; const list = published(ctx.db).filter((x) => x.authorId === r[1]);
      if (!a && !list.length) return html(res, 404, pages.notFound(view));
      return html(res, 200, pages.author(view, a || { id: r[1], name: list[0].authorName }, list));
    }
    if (u.pathname === '/pricing') return html(res, 200, pages.pricing(view));
    if (u.pathname === '/spines-alternative') return html(res, 200, pages.alternative(view));
    if (u.pathname === '/studio') return html(res, 200, pages.studioPage(view));
    if (u.pathname === '/terms' || u.pathname === '/privacy') return html(res, 200, pages.legal(view, u.pathname.slice(1)));
    if (u.pathname === '/app' || u.pathname.startsWith('/app/')) return html(res, 200, pages.app(view));
    if ((r = /^\/order\/([\w-]+)$/.exec(u.pathname))) {
      const o = ctx.db.orders[r[1]]; if (!o || !U.eq(u.searchParams.get('t') || '', o.token)) return html(res, 404, pages.notFound(view));
      return html(res, 200, pages.order(view, o, ctx.db.books[o.bookId]));
    }
    if (u.pathname === '/checkout/done') {
      const o = ctx.db.orders[u.searchParams.get('o')]; const sid = u.searchParams.get('s');
      if (!o) return html(res, 404, pages.notFound(view));
      if (o.status !== 'paid' && STRIPE && sid && sid === o.session) {
        const s = await stripe('GET', '/v1/checkout/sessions/' + encodeURIComponent(sid));
        if (s.payment_status === 'paid' && s.metadata && s.metadata.order_id === o.id) {
          o.status = 'paid'; o.paidAt = Date.now(); const b = ctx.db.books[o.bookId]; if (b) b.sales = (b.sales || 0) + 1;
          event(ctx.db, 'sale', { bid: o.bookId, amount: o.amount }); await store.save(true);
        }
      }
      return redirect(res, '/order/' + o.id + '?t=' + o.token);
    }
    if (u.pathname === '/checkout/plan') {
      const sid = u.searchParams.get('s');
      if (STRIPE && sid) {
        const s = await stripe('GET', '/v1/checkout/sessions/' + encodeURIComponent(sid));
        const x = s.metadata && ctx.db.users[s.metadata.uid];
        if (x && s.status === 'complete' && PLANS[s.metadata.plan]) {
          x.plan = s.metadata.plan; x.stripeSub = s.subscription; x.stripeCustomer = s.customer; x.planUntil = Date.now() + 32 * 864e5;
          event(ctx.db, 'plan', { uid: x.id, plan: x.plan }); await store.save(true);
        }
      }
      return redirect(res, '/app#/dashboard');
    }
    if (u.pathname === '/yt/connect') {
      if (!ctx.user) return redirect(res, '/app#/login');
      if (!GOOGLE_ID) return redirect(res, '/app#/studio');
      const state = ctx.user.id + '.' + sign('yt:' + ctx.user.id);
      return redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: GOOGLE_ID, redirect_uri: BASE + '/yt/callback', response_type: 'code',
        scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly', access_type: 'offline', prompt: 'consent', state }));
    }
    if (u.pathname === '/yt/callback') {
      const [uid, sig] = String(u.searchParams.get('state') || '').split('.'); const x = ctx.db.users[uid];
      if (!x || !sig || !U.eq(sig, sign('yt:' + uid)) || !u.searchParams.get('code')) return redirect(res, '/app#/studio');
      const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: u.searchParams.get('code'), client_id: GOOGLE_ID, client_secret: GOOGLE_SECRET, redirect_uri: BASE + '/yt/callback', grant_type: 'authorization_code' }) })).json();
      if (t.refresh_token) {
        let channel = '';
        try { const c = await (await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: 'Bearer ' + t.access_token } })).json(); channel = c.items && c.items[0] ? c.items[0].snippet.title : ''; } catch (e) {}
        x.yt = { refresh: t.refresh_token, channel }; await store.save(true);
      }
      return redirect(res, '/app#/studio');
    }
    return html(res, 404, pages.notFound(view));
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : 500;
    if (code === 500) console.log('[error]', req.method, u.pathname, e.stack || e.message);
    if (u.pathname.startsWith('/api/')) return send(res, code, { ok: false, error: code === 500 ? 'Something went wrong. Try again.' : e.message });
    try { html(res, code, pages.error(code === 500 ? 'Something went wrong. Try again in a minute.' : e.message)); } catch (x) { res.end(); }
  }
});
server.requestTimeout = 15 * 60e3;
server.listen(PORT, () => console.log('BookPub365 on :' + PORT + ' storage=' + store.mode + ' preview=' + PREVIEW));
process.on('SIGTERM', async () => { try { await store.flush(); } catch (e) {} process.exit(0); });
