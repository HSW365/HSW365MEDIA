/* HSW365 Stream chat helper (no dependencies, Node 20+).
 * The Multistream page reads Twitch and Kick chat straight from the browser.
 * This service does the parts a browser can't:
 *   GET  /health
 *   GET  /config                  public OAuth client ids (no secrets)
 *   GET  /kick/:slug              Kick chatroom id for a channel
 *   GET  /yt?c=@handle | v=ID [&cont=&key=&ver=]   YouTube live chat, polled
 *   POST /kick/token {code, verifier, redirect}    finish Kick sign-in (needs client secret)
 *   POST /kick/send  {token, text}                 send a Kick chat message as the signed-in user
 */
'use strict';
const http = require('http');
const crypto = require('crypto');
const store = require('./store');
const makeStreamDb = require('./streamdb');
const makeLeads = require('./leads');
const makeOrders = require('./orders');
const makeSales = require('./sales');
const makeAudit = require('./audit');
const makePayments = require('./payments');
const makePromoAi = require('./promoai');
const makeMembers = require('./members');
const makeD365 = require('./d365');
const makeNil = require('./nil');
const makeCapture = require('./capture');
const makeFriendy = require('./friendy');
const makeSpeekzone = require('./speekzone');
const makeTvradio = require('./tvradio');
const makeSites = require('./sites');
const makeClone = require('./clone');
const makeDocStore = require('./docstore');

const PORT = process.env.PORT || 10000;
const ORIGINS = (process.env.ALLOW_ORIGINS || 'https://hsw365stream.onrender.com,https://stream.hsw365.net,http://localhost:8080').split(',').map(s => s.trim()).filter(Boolean);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const KNOWN_KICK = { hoodstar365: 43161499 };

function cors(req, res) {
  const o = req.headers.origin;
  const open = /^\/(owner|dest|queenee|queenee\/site|sales|audit|payments|d365|promo-ai|nil\/.*|capture\/.*|friendy\/.*|speekzone\/.*|tvradio|leads\/(network|funnel|signup))$/.test((req.url || '').split('?')[0]);
  if (o && (open || ORIGINS.includes(o))) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-upsert,cache-control,x-hsw-owner');
  res.setHeader('Access-Control-Max-Age', '600');
}
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function body(req, max) {
  return new Promise((resolve) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > (max || 20000)) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { resolve({}); } });
  });
}
async function get(url, opts) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
  try { return await fetch(url, Object.assign({ signal: ctl.signal, headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } }, opts || {})); }
  finally { clearTimeout(t); }
}

/* ---------- Kick ---------- */
async function kickRoom(slug) {
  slug = String(slug || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!slug) throw new Error('Missing channel');
  if (KNOWN_KICK[slug]) return { slug, chatroomId: KNOWN_KICK[slug] };
  const r = await get('https://kick.com/api/v2/channels/' + slug + '/chatroom', { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!r.ok) throw new Error('Kick lookup failed (' + r.status + ')');
  const j = await r.json();
  if (!j || !j.id) throw new Error('Kick channel not found');
  KNOWN_KICK[slug] = j.id;
  return { slug, chatroomId: j.id };
}
async function kickToken(b) {
  const id = process.env.KICK_CLIENT_ID, secret = process.env.KICK_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Kick replies are not set up yet');
  const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: id, client_secret: secret, redirect_uri: String(b.redirect || ''), code_verifier: String(b.verifier || ''), code: String(b.code || '') });
  const r = await get('https://id.kick.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, body: form });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.message || ('Kick sign-in failed (' + r.status + ')'));
  let user = null;
  try {
    const u = await get('https://api.kick.com/public/v1/users', { headers: { Authorization: 'Bearer ' + j.access_token, Accept: 'application/json', 'User-Agent': UA } });
    const uj = await u.json(); user = uj && uj.data && uj.data[0] ? { id: uj.data[0].user_id, name: uj.data[0].name } : null;
  } catch (e) {}
  return { token: j.access_token, expiresIn: j.expires_in || 0, user };
}
async function kickSend(b) {
  const text = String(b.text || '').slice(0, 500).trim();
  if (!b.token || !text) throw new Error('Missing message');
  const payload = { content: text, type: 'user' };
  if (b.broadcasterId) payload.broadcaster_user_id = Number(b.broadcasterId);
  const r = await get('https://api.kick.com/public/v1/chat', { method: 'POST', headers: { Authorization: 'Bearer ' + b.token, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || ('Kick refused the message (' + r.status + ')'));
  return { sent: true };
}


/* Kick's public chat socket key changes now and then: read it from kick.com's own scripts. */
let kickPusherCache = null;
async function kickPusher(debug) {
  if (kickPusherCache && Date.now() - kickPusherCache.at < 6 * 3600e3 && !debug) return kickPusherCache;
  const r = await get('https://kick.com/hoodstar365');
  const html = await r.text();
  const srcs = Array.from(new Set((html.match(/<script[^>]+src="([^"]+)"/g) || []).map(t => /src="([^"]+)"/.exec(t)[1])))
    .map(u => u.startsWith('http') ? u : 'https://kick.com' + u).filter(u => /kick\.com|kick\.cdn|\.js/.test(u)).slice(0, 60);
  const tried = []; let found = null;
  const scan = (txt, where) => {
    const m = /(?:PUSHER_APP_KEY|pusherKey|pusher_key|NEXT_PUBLIC_PUSHER_KEY|PUSHER_KEY)["']?\s*[:=,]\s*["']([0-9a-f]{20})["']/i.exec(txt)
      || /new\s+\w+\(\s*["']([0-9a-f]{20})["']\s*,\s*\{[^}]{0,200}cluster/i.exec(txt)
      || /["']([0-9a-f]{20})["'][^"']{0,80}cluster\s*:\s*["']([a-z0-9]+)["']/i.exec(txt);
    if (!m) return null;
    const cl = /cluster["']?\s*:\s*["']([a-z]{2,3}\d?)["']/.exec(txt.slice(Math.max(0, m.index - 300), m.index + 400));
    return { key: m[1], cluster: (cl && cl[1]) || m[2] || 'us2', where };
  };
  const hints = [];
  const hint = (txt, where) => {
    const re = /(wss:\/\/[^"'`\s\\]{4,80}|pusher[^"'`]{0,40}|reverb[^"'`]{0,40}|soketi[^"'`]{0,40})/gi; let m, n = 0;
    while ((m = re.exec(txt)) && n < 6) { n++; hints.push(where.slice(-30) + ': ' + txt.slice(Math.max(0, m.index - 120), m.index + 160).replace(/\s+/g, ' ')); }
  };
  found = scan(html, 'html'); if (debug) hint(html, 'html');
  for (const u of srcs) {
    if (found && !debug) break;
    try { const jr = await get(u); const t = await jr.text(); tried.push(u.slice(-60) + ' ' + t.length); found = scan(t, u); if (debug && hints.length < 30) hint(t, u); } catch (e) { tried.push(u.slice(-60) + ' err'); }
  }
  kickPusherCache = Object.assign({ at: Date.now() }, found || { key: null, cluster: null });
  if (debug) kickPusherCache.debug = { status: r.status, len: html.length, scripts: srcs.length, hints: hints.slice(0, 30) };
  return kickPusherCache;
}

/* ---------- YouTube live chat (public web client, no API key needed) ---------- */
function pick(re, s) { const m = re.exec(s); return m ? m[1] : null; }
async function ytFindLive(c) {
  c = String(c || '').trim();
  let url;
  if (/^UC[\w-]{20,}$/.test(c)) url = 'https://www.youtube.com/channel/' + c + '/live';
  else url = 'https://www.youtube.com/' + (c.startsWith('@') ? c : '@' + c) + '/live';
  const r = await get(url);
  const html = await r.text();
  const vid = pick(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/, html)
    || pick(/"videoDetails":\{"videoId":"([\w-]{11})"/, html)
    || pick(/<meta property="og:url" content="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/, html);
  const live = /"isLiveNow":true/.test(html) || /"isLive":true/.test(html) || /"isLiveContent":true/.test(html) && /"liveBroadcastDetails"/.test(html);
  return { videoId: vid, live: !!(vid && live), dbg: { status: r.status, url: r.url, len: html.length, title: pick(/<title>([^<]*)<\/title>/, html), bot: /confirm you.re not a bot|consent\.youtube/i.test(html) } };
}
function runsText(runs) {
  return (runs || []).map(x => x.text != null ? x.text : (x.emoji ? ((x.emoji.shortcuts && x.emoji.shortcuts[0]) || (x.emoji.emojiId || '')) : '')).join('');
}
function parseActions(actions) {
  const out = [];
  (actions || []).forEach(a => {
    const it = a.addChatItemAction && a.addChatItemAction.item;
    const m = it && (it.liveChatTextMessageRenderer || it.liveChatPaidMessageRenderer);
    if (!m) return;
    out.push({
      id: m.id,
      user: (m.authorName && m.authorName.simpleText) || 'Viewer',
      text: runsText(m.message && m.message.runs),
      amount: m.purchaseAmountText ? m.purchaseAmountText.simpleText : undefined,
      ts: m.timestampUsec ? Math.floor(Number(m.timestampUsec) / 1000) : Date.now()
    });
  });
  return out;
}
function nextCont(conts) {
  const c = (conts || [])[0] || {};
  const d = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData || {};
  return { cont: d.continuation || null, wait: Math.min(Math.max(Number(d.timeoutMs) || 4000, 2000), 10000) };
}
async function ytStart(videoId) {
  const r = await get('https://www.youtube.com/live_chat?is_popout=1&v=' + videoId);
  const html = await r.text();
  const key = pick(/"INNERTUBE_API_KEY":"([^"]+)"/, html);
  const ver = pick(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/, html) || '2.20241201.00.00';
  const raw = pick(/(?:window\["ytInitialData"\]|var ytInitialData)\s*=\s*(\{.+?\});\s*<\/script>/s, html);
  if (!raw) throw new Error('This stream has no live chat');
  const data = JSON.parse(raw);
  const lcr = data.contents && data.contents.liveChatRenderer;
  if (!lcr) throw new Error('This stream has no live chat');
  const n = nextCont(lcr.continuations);
  return { key, ver, cont: n.cont, wait: n.wait, msgs: parseActions(lcr.actions).slice(-30) };
}
async function ytPoll(key, ver, cont) {
  const r = await get('https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?prettyPrint=false' + (key ? '&key=' + encodeURIComponent(key) : ''), {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Origin: 'https://www.youtube.com' },
    body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: ver, hl: 'en', gl: 'US' } }, continuation: cont })
  });
  if (!r.ok) throw new Error('YouTube chat ' + r.status);
  const j = await r.json();
  const lc = j.continuationContents && j.continuationContents.liveChatContinuation;
  if (!lc) return { cont: null, wait: 5000, msgs: [], ended: true };
  const n = nextCont(lc.continuations);
  return { cont: n.cont, wait: n.wait, msgs: parseActions(lc.actions) };
}
async function yt(q) {
  if (q.cont && q.v) {
    const p = await ytPoll(q.key, q.ver || '2.20241201.00.00', q.cont);
    return Object.assign({ videoId: q.v, key: q.key, ver: q.ver }, p);
  }
  let videoId = q.v && /^[\w-]{11}$/.test(q.v) ? q.v : null;
  if (!videoId) {
    const f = await ytFindLive(q.c || '@HOODSTAR365');
    if (!f.live) return { live: false, videoId: f.videoId || null, msgs: [], wait: 30000, dbg: q.debug ? f.dbg : undefined };
    videoId = f.videoId;
  }
  const s = await ytStart(videoId);
  return Object.assign({ live: true, videoId }, s);
}


/* ---------- Owner PIN (replaces the old owner-pin function; same request shapes) ---------- */
const TOKEN_SECRET = process.env.TOKEN_SECRET || '';
const SETUP_CODE = process.env.SETUP_CODE || '';
const RELAY_SECRET = process.env.RELAY_SECRET || '';
const TOKEN_DAYS = 3650;
const fails = new Map(); let globalFails = []; 
function eq(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
function hmac(v) { return crypto.createHmac('sha256', TOKEN_SECRET).update(String(v)).digest('base64url'); }
function mkToken() { const exp = String(Date.now() + TOKEN_DAYS * 864e5); return exp + '.' + hmac(exp); }
function okToken(t) { const [exp, sig] = String(t || '').split('.'); return !!(TOKEN_SECRET && exp && sig && Number(exp) > Date.now() && eq(sig, hmac(exp))); }
function hashPin(pin, salt) { return crypto.scryptSync(String(pin), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'); }
function ip(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(); }
function locked(who) {
  const now = Date.now();
  globalFails = globalFails.filter(t => now - t < 3600e3);
  if (globalFails.length >= 40) return 'Too many wrong tries. Wait an hour and try again.';
  const f = fails.get(who); if (f && f.n >= 6 && now - f.t < 15 * 60e3) return 'Too many wrong tries. Wait 15 minutes and try again.';
  return null;
}
function fail(who) { const now = Date.now(); const f = fails.get(who); const n = f && now - f.t < 15 * 60e3 ? f.n + 1 : 1; fails.set(who, { n, t: now }); globalFails.push(now); }
async function ownerApi(b, req) {
  const st = await store.load();
  const a = b.a || b.action;
  if (a === 'status') return { ok: true, set: !!st.pinHash };
  if (a === 'verify') return okToken(b.token) ? { ok: true } : { ok: false };
  const who = ip(req); const l = locked(who); if (l) return { ok: false, error: l };
  const pin = String(b.pin || '');
  if (!/^\d{6,10}$/.test(pin)) return { ok: false, error: 'PIN is 6 to 10 digits.' };
  if (a === 'setup') {
    if (st.pinHash) return { ok: false, error: 'Your PIN is already saved. Sign in with it.' };
    if (!SETUP_CODE || !eq(String(b.code || '').trim().toUpperCase(), SETUP_CODE.trim().toUpperCase())) { fail(who); return { ok: false, error: 'That setup code is not right.' }; }
    st.pinSalt = crypto.randomBytes(16).toString('hex'); st.pinHash = hashPin(pin, st.pinSalt); st.pinSetAt = Date.now();
    await store.save(); fails.delete(who);
    return { ok: true, token: mkToken() };
  }
  if (a === 'login') {
    if (!st.pinHash) console.log('[owner] login: no PIN saved yet');
    if (!st.pinHash) return { ok: false, needSetup: true, error: 'Create your PIN first with your setup code.' };
    if (!eq(hashPin(pin, st.pinSalt), st.pinHash)) { fail(who); console.log('[owner] login: wrong PIN'); return { ok: false, error: 'Wrong PIN.' }; }
    fails.delete(who); console.log('[owner] login: ok');
    return { ok: true, token: mkToken() };
  }
  return { ok: false, error: 'Unknown action.' };
}

/* ---------- Stream destinations (replaces the old stream-dest function; same request shapes) ---------- */
const IDS = ['youtube', 'twitch', 'kick', 'custom'];
const LABELS = { youtube: 'YouTube', twitch: 'Twitch', kick: 'Kick', custom: 'Other (custom RTMP)' };
const DEFAULT_SERVER = { youtube: 'rtmp://a.rtmp.youtube.com/live2', twitch: 'rtmp://live.twitch.tv/app', kick: '', custom: '' };
const mask = k => (k ? '•••• ' + k.slice(-4) : '');
const okServer = s => s === '' || /^rtmps?:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s|\[\]]*)?$/i.test(s);
// Kick (Amazon IVS) needs the /app path; people often paste the server without it.
function fixServer(id, s) {
  s = String(s || '').trim().replace(/\/+$/, '');
  if (/^rtmps?:\/\/[^/]+\.live-video\.net(:\d+)?$/i.test(s)) s += '/app';
  return s;
}
function dest(st, id) { const d = st.dests[id] || {}; return { id, label: LABELS[id], server: fixServer(id, d.server != null ? d.server : DEFAULT_SERVER[id]), key: d.key || '', enabled: !!d.enabled, updated_at: d.updated_at || null }; }
async function destApi(b) {
  const st = await store.load();
  const a = b.a || b.action;
  if (a === 'relay') {
    if (!RELAY_SECRET || !eq(String(b.secret || ''), RELAY_SECRET)) return [403, { ok: false, error: 'Not allowed.' }];
    return [200, { ok: true, destinations: IDS.map(id => dest(st, id)).filter(d => d.enabled && d.key && d.server).map(d => ({ id: d.id, label: d.label, server: d.server, key: d.key, enabled: true })) }];
  }
  if (!okToken(b.token)) return [401, { ok: false, auth: false, error: 'Sign in with your owner PIN.' }];
  if (a === 'list') return [200, { ok: true, destinations: IDS.map(id => { const d = dest(st, id); return { id, label: d.label, server: d.server, hasKey: !!d.key, keyHint: mask(d.key), enabled: d.enabled, updated_at: d.updated_at }; }) }];
  const id = String(b.id || '');
  if (!IDS.includes(id)) return [400, { ok: false, error: 'Unknown destination.' }];
  const cur = dest(st, id);
  if (a === 'clear') { st.dests[id] = { server: cur.server, key: '', enabled: false, updated_at: new Date().toISOString() }; await store.save(); return [200, { ok: true }]; }
  if (a === 'save') {
    const server = String(b.server || '').trim().replace(/\s+/g, '');
    if (!okServer(server)) return [400, { ok: false, error: 'Server URL must start with rtmp:// or rtmps://' }];
    if (id === 'kick' && server && !/^rtmps:\/\//i.test(server)) return [400, { ok: false, error: "Kick needs the rtmps:// server URL from your Kick dashboard." }];
    const key = String(b.key || '').trim();
    if (key && (key.length > 300 || /[\s|\[\]\\]/.test(key))) return [400, { ok: false, error: "That stream key has characters it shouldn't. Copy it again." }];
    const enabled = !!b.enabled;
    if (enabled && !(key || cur.key)) return [400, { ok: false, error: 'Add the stream key first.' }];
    if (enabled && !server) return [400, { ok: false, error: 'Add the server URL first.' }];
    st.dests[id] = { server, key: key || cur.key, enabled, updated_at: new Date().toISOString() };
    await store.save();
    return [200, { ok: true }];
  }
  return [400, { ok: false, error: 'Unknown action.' }];
}

const sdb = makeStreamDb({ otherBytes: async () => nil.bytes() + speekzone.bytes(), kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, ownerOk: (t) => okToken(t) });

const leads = makeLeads({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, ownerOk: (t) => okToken(t) });
const sales = makeSales({ store: leads.store, openSlots: leads.openSlots, ownerOk: (t) => okToken(t) });
const orders = makeOrders({ store: leads.store, ownerOk: (t) => okToken(t), notify: sales.notify, mail: sales.mail });
const promoAi = makePromoAi({ ownerOk: (t) => okToken(t) });
const members = makeMembers({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365tbt:db', name: 'members', tables: ['tbt'] }) });
const audit = makeAudit({ store: leads.store });
const d365 = makeD365({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365d365:db', name: 'd365', tables: ['members', 'rounds'] }), ownerOk: (t) => okToken(t), notify: sales.notify, mail: sales.mail });
const nil = makeNil({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365nil:db', name: 'nil', tables: makeNil.TABLES }), secret: TOKEN_SECRET, kv: store.kv, ownerOk: (t) => okToken(t), notify: sales.notify, mail: sales.mail, otherBytes: async () => { await sdb.load(); return sdb.bytes() + speekzone.bytes(); } });
const capture = makeCapture({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365capture:db', name: 'capture', tables: makeCapture.TABLES }), secret: TOKEN_SECRET, ownerOk: (t) => okToken(t), notify: sales.notify });
const friendy = makeFriendy({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365friendy:db', name: 'friendy', tables: makeFriendy.TABLES }), secret: TOKEN_SECRET, kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, ownerOk: (t) => okToken(t), notify: sales.notify });
const speekzone = makeSpeekzone({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365speekzone:db', name: 'speekzone', tables: makeSpeekzone.TABLES }), secret: TOKEN_SECRET, kv: store.kv, ownerOk: (t) => okToken(t), notify: sales.notify, otherBytes: async () => { await sdb.load(); return sdb.bytes() + nil.bytes(); } });
const tvradio = makeTvradio({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365tvradio:db', name: 'tvradio', tables: ['orders'] }), ownerOk: (t) => okToken(t), notify: sales.notify });
const payments = makePayments({ store: leads.store, ownerOk: (t) => okToken(t), onClientPaid: (c) => sales.markPaid(c), onOrderPaid: (o) => orders.paid(o), sources: { dispute365: d365.source, nil: nil.source, yogo: capture.source, friendy: friendy.source, speekzone: speekzone.source, tvradio: tvradio.source } });
const sites = makeSites({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365sites:db', name: 'sites', tables: ['sites', 'site_leads'] }), orders: leads.store, secret: TOKEN_SECRET, ownerOk: (t) => okToken(t), notify: (k, title, text) => sales.notify(k, title, text, 'https://hsw365.github.io/queenee/finder.html') });
const clone = makeClone({ store: makeDocStore({ kv: store.kv, kvGet: store.kvGet, seal: store.seal, open: store.open, key: 'hsw365clone:db', name: 'clone', tables: ['projects', 'facts', 'memories'] }) });

/* ---------- Server ---------- */
const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/health' || u.pathname === '/') return send(res, 200, { ok: true, service: 'hsw365-chat', owner: !!TOKEN_SECRET, setupReady: !!SETUP_CODE, store: u.searchParams.get('kv') ? await store.ping() : undefined });
    if (u.pathname === '/config') return send(res, 200, { ok: true, twitchClientId: process.env.TWITCH_CLIENT_ID || '', kickClientId: process.env.KICK_CLIENT_ID || '', kickReady: !!(process.env.KICK_CLIENT_ID && process.env.KICK_CLIENT_SECRET), googleClientId: process.env.GOOGLE_CLIENT_ID || '', kickPusherKey: process.env.KICK_PUSHER_KEY || '', kickPusherCluster: process.env.KICK_PUSHER_CLUSTER || '' });
    if (u.pathname.startsWith('/sdb/')) return await sdb.handle(req, res, u, ip(req));
    if (u.pathname.startsWith('/speekzone/')) return await speekzone.handle(req, res, u, ip(req));
    if (u.pathname.startsWith('/friendy/')) return await friendy.handle(req, res, u, ip(req), await body(req));
    if (u.pathname.startsWith('/capture/')) return await capture.handle(req, res, u, ip(req));
    if (u.pathname.startsWith('/nil/')) return await nil.handle(req, res, u, ip(req));
    if (u.pathname === '/owner' && req.method === 'POST') return send(res, 200, await ownerApi(await body(req), req));
    if (u.pathname === '/queenee' && req.method === 'GET') return send(res, 200, orders.info());
    if (u.pathname === '/queenee' && req.method === 'POST') { const [c, o] = await orders.handle(await body(req), ip(req), req.headers['x-hsw-owner'], req.headers['user-agent']); return send(res, c, o); }
    if (u.pathname === '/queenee/site' && req.method === 'GET') return send(res, 200, { ok: true });
    if (u.pathname === '/queenee/site' && req.method === 'POST') { const [c, o] = await sites.handle(await body(req, 40000), ip(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/sales' && req.method === 'POST') { const [c, o] = await sales.handle(await body(req, 60000), ip(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/audit' && req.method === 'POST') { const [c, o] = await audit.handle(await body(req, 60000), ip(req)); return send(res, c, o); }
    if (u.pathname === '/promo-ai' && req.method === 'POST') { const [c, o] = await promoAi.handle(await body(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/tvradio' && req.method === 'POST') { const [c, o] = await tvradio.handle(await body(req), ip(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/d365' && req.method === 'POST') { const [c, o] = await d365.handle(await body(req), ip(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/members' && req.method === 'POST') { const [c, o] = await members.handle(await body(req), req.headers['x-relay-token']); return send(res, c, o); }
    if (u.pathname === '/payments' && req.method === 'POST') { const [c, o] = await payments.handle(await body(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/clone' && req.method === 'POST') { const [c, o] = await clone.handle(await body(req, 120000), req.headers['x-clone-key']); return send(res, c, o); }
    if (u.pathname.startsWith('/leads/') && req.method === 'POST') { const [c, o] = await leads.handle(u.pathname, await body(req), ip(req), req.headers['x-hsw-owner']); return send(res, c, o); }
    if (u.pathname === '/dest' && req.method === 'POST') { const [c, o] = await destApi(await body(req)); return send(res, c, o); }
    if (u.pathname === '/kick-socket') return send(res, 200, Object.assign({ ok: true }, await kickPusher(u.searchParams.get('debug'))));
    let m;
    if ((m = /^\/kick\/([\w-]+)$/.exec(u.pathname)) && req.method === 'GET' && m[1] !== 'token' && m[1] !== 'send') return send(res, 200, Object.assign({ ok: true }, await kickRoom(m[1])));
    if (u.pathname === '/yt' && req.method === 'GET') {
      const q = Object.fromEntries(u.searchParams.entries());
      return send(res, 200, Object.assign({ ok: true }, await yt(q)));
    }
    if (u.pathname === '/kick/token' && req.method === 'POST') return send(res, 200, Object.assign({ ok: true }, await kickToken(await body(req))));
    if (u.pathname === '/kick/send' && req.method === 'POST') return send(res, 200, Object.assign({ ok: true }, await kickSend(await body(req))));
    send(res, 404, { ok: false, error: 'Not found' });
  } catch (e) {
    send(res, 200, { ok: false, error: String(e && e.message || e) });
  }
});
server.listen(PORT, () => console.log('hsw365-chat listening on ' + PORT));
leads.load().catch(() => {});
store.load().catch(() => {}); // logs at start-up whether the owner PIN is saved
