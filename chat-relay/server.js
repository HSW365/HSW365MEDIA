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

const PORT = process.env.PORT || 10000;
const ORIGINS = (process.env.ALLOW_ORIGINS || 'https://hsw365stream.onrender.com,https://stream.hsw365.net,http://localhost:8080').split(',').map(s => s.trim()).filter(Boolean);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const KNOWN_KICK = { hoodstar365: 43161499 };

function cors(req, res) {
  const o = req.headers.origin;
  if (o && ORIGINS.includes(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function body(req) {
  return new Promise((resolve) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 20000) req.destroy(); });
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

/* ---------- Server ---------- */
const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/health' || u.pathname === '/') return send(res, 200, { ok: true, service: 'hsw365-chat' });
    if (u.pathname === '/config') return send(res, 200, { ok: true, twitchClientId: process.env.TWITCH_CLIENT_ID || '', kickClientId: process.env.KICK_CLIENT_ID || '', kickReady: !!(process.env.KICK_CLIENT_ID && process.env.KICK_CLIENT_SECRET), googleClientId: process.env.GOOGLE_CLIENT_ID || '', kickPusherKey: process.env.KICK_PUSHER_KEY || '', kickPusherCluster: process.env.KICK_PUSHER_CLUSTER || '' });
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
