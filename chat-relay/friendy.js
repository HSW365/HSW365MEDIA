/* Friendy (repo FRIENDY) on the free HSW365 helper. Same routes and replies as the old hosted friendy-api, under /friendy/...
 * Accounts and orders are one sealed document (docstore). Each conversation is its own sealed key, friendychat:<user>:<friend>, kept
 * out of the logs and deleted for good when a member clears it. The AI is CallTwin's (POST /ai on the relay in MAIL_RELAY_URL).
 * Payments wait for the owner, on the app's owner panel or on the payments page. */
'use strict';
const crypto = require('crypto');
const { SAFETY, PERSONAS, SAFE_FALLBACK, insight } = require('./friendy-friends');

const U = 'users', O = 'orders', DAY = 864e5, CASHTAG = '$hsw365', SUPPORT = 'info@hsw365.net', APP_URL = 'https://hsw365.github.io/FRIENDY/';
const OWNER_EMAILS = ['hsw365media@gmail.com', 'hoodstarent365@gmail.com'];
const PLANS = {
  basic: { cents: 800, yearCents: 5799, rank: 1, friends: ['Maya', 'Dre'], label: 'Basic' },
  plus: { cents: 1200, yearCents: 8699, rank: 2, friends: ['Maya', 'Dre', 'Sage', 'Kai'], label: 'Plus' },
  premium: { cents: 1500, yearCents: 10799, rank: 3, friends: ['Maya', 'Dre', 'Sage', 'Kai', 'Nova'], label: 'Premium' }
};
const LINKS = { basic: 'https://buy.stripe.com/fZu3cv4L5bEG4keb3Z3VC05', plus: 'https://buy.stripe.com/eVq14n6Td2461823Bx3VC06', premium: 'https://hsw365.net/cart/48029193797793:1' };
const TRIAL_DAYS = 3, TRIAL_CAP = 80, DAY_CAP = 400, MAX_CHARS = 2000, KEEP = 120, CHAT_DAYS = 180;
const DANGER = /suicid|kill (myself|me|him|her|them)|end (my life|it all)|want(ed)? to die|better off dead|hurt(ing)? myself|cut(ting)? myself|self.?harm|overdose|suicidarme|matarme|quiero morir/i;

const now = () => new Date().toISOString();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(String(pw), salt, 32, (e, k) => e ? no(e) : ok(k)));
const hash = async pw => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(pw, s)).toString('hex'); };
const matches = async (pw, h) => { const [a, b] = String(h || '00:00').split(':'); return same((await scrypt(pw, Buffer.from(a, 'hex'))).toString('hex'), b); };
const cleanEmail = v => { const e = String(v == null ? '' : v).trim().toLowerCase(); return e.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e) ? e : null; };
const cleanName = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, 40) || null;
const cleanTag = v => { const h = String(v == null ? '' : v).trim().slice(0, 40); return !h ? null : h[0] === '$' ? h : '$' + h; };
const orderCode = () => 'FR-' + Array.from(crypto.randomBytes(6), b => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('');
const fail = (status, error, code) => { throw Object.assign(new Error(error), { status, code, mine: true }); };
const goodPass = p => typeof p === 'string' && p.length >= 8 && p.length <= 200;

module.exports = function makeFriendy({ store, secret, kv, kvGet, seal, open, ownerOk, notify = () => {} }) {
  const users = () => store.all(U), orders = () => store.all(O);
  const byEmail = e => users().find(u => u.email === e);
  const isOwner = u => u.is_owner === true && OWNER_EMAILS.includes(u.email);
  const activePlan = u => isOwner(u) ? 'premium' : u.plan_status === 'active' && own(PLANS, u.plan) && !(u.plan_expires_at && Date.parse(u.plan_expires_at) < Date.now()) ? u.plan : null;
  const onTrial = u => !isOwner(u) && u.payment_method === 'trial';
  const trialAvailable = u => !isOwner(u) && !u.trial_used_at && !own(PLANS, u.plan);
  const pendingOf = u => orders().filter(o => o.user_id === u.id && o.status === 'pending').pop();

  /* ---------- sessions (30 days; a new password signs every other phone out) ---------- */
  const mark = u => crypto.createHash('sha256').update(String(u.pass || 'owner')).digest('base64url').slice(0, 10);
  const mac = b => crypto.createHmac('sha256', 'friendy:' + secret).update(b).digest('base64url');
  const token = u => { const b = Buffer.from(JSON.stringify({ u: u.id, p: mark(u), e: Date.now() + 30 * DAY })).toString('base64url'); return b + '.' + mac(b); };
  function who(req) {
    const [b, s] = String(req.headers.authorization || '').replace(/^Bearer /, '').split('.'); if (!b || !s || !same(mac(b), s)) return null;
    try { const d = JSON.parse(Buffer.from(b, 'base64url')); const u = d.e > Date.now() && store.find(U, d.u); return u && d.p === mark(u) ? u : null; } catch (e) { return null; }
  }
  const tries = new Map();
  function limit(key, max, ms, msg) {
    if (tries.size > 5000) for (const [k, l] of tries) if (Date.now() - l[l.length - 1] > DAY) tries.delete(k);
    const l = (tries.get(key) || []).filter(x => Date.now() - x < ms); if (l.length >= max) fail(429, msg || 'Too many attempts. Try again in a few minutes.', 'LOCKED'); l.push(Date.now()); tries.set(key, l);
  }

  /* ---------- plans and orders ---------- */
  function orderView(o) {
    const d = (o.amount_cents / 100).toFixed(o.amount_cents % 100 ? 2 : 0);
    return { id: o.id, plan: o.plan, amount: o.amount_cents / 100, method: o.method, code: o.order_code, payerHandle: o.payer_handle || null, status: o.status, createdAt: o.created_at, billing: o.billing, cashapp: { cashtag: CASHTAG, note: o.order_code, url: 'https://cash.app/' + CASHTAG + '/' + d } };
  }
  function publicUser(u) {
    const plan = activePlan(u), had = own(PLANS, u.plan), expired = !plan && had && !!u.plan_expires_at && Date.parse(u.plan_expires_at) < Date.now(), p = pendingOf(u);
    return { id: u.id, email: u.email, name: u.display_name || null, plan, planStatus: plan ? 'active' : expired ? 'expired' : 'inactive', lastPlan: had ? u.plan : null, planExpiresAt: isOwner(u) ? null : u.plan_expires_at || null, paymentMethod: u.payment_method || null, isOwner: isOwner(u),
      friends: plan ? PLANS[plan].friends : [], pendingOrder: p ? orderView(p) : null, onTrial: !!plan && onTrial(u), trialAvailable: trialAvailable(u), trialDays: TRIAL_DAYS };
  }
  async function grant(u, plan, method, days) {
    const end = Date.parse(u.plan_expires_at) || 0, base = u.plan_status === 'active' && u.plan === plan && end > Date.now() ? end : Date.now();
    Object.assign(u, { plan, plan_status: 'active', plan_expires_at: new Date(base + days * DAY).toISOString(), payment_method: method }); await store.save(U, u); return u.plan_expires_at;
  }
  async function decide(o, yes, by) {
    if (o.status !== 'pending') fail(409, 'Order is already ' + o.status + '.');
    const u = store.find(U, o.user_id); let expires;
    if (yes) { if (!u) fail(404, "That member's account no longer exists."); o.status = 'approved'; expires = await grant(u, o.plan, o.method, o.billing === 'annual' ? 365 : 30); } // status first, so two taps can't add the days twice
    else { o.status = 'rejected'; o.note = 'payment not found'; }
    o.reviewed_at = now(); o.reviewed_by = by; await store.save(O, o); return expires;
  }

  /* ---------- conversations ---------- */
  const chats = new Map(), ckey = (uid, f) => 'friendychat:' + uid + ':' + f, sentAt = new Map();
  async function chat(uid, f) {
    const k = ckey(uid, f); if (chats.has(k)) return chats.get(k);
    const raw = await kvGet(k); if (chats.has(k)) return chats.get(k);
    let l = []; if (raw) { try { l = open(raw) || []; } catch (e) { console.log('[friendy] unreadable conversation'); } }
    if (chats.size > 300) chats.delete(chats.keys().next().value);
    chats.set(k, l); return l;
  }
  async function keep(uid, f, l) { const k = ckey(uid, f); if (l.length > KEEP) l.splice(0, l.length - KEEP); chats.set(k, l); await kv(['SET', k, seal(l), 'EX', String(CHAT_DAYS * 86400)]).catch(e => console.log('[friendy] conversation not saved: ' + e.message)); }
  async function wipe(uid, f) { const k = ckey(uid, f); await kv(['DEL', k]); chats.set(k, []); }
  const sent = uid => { const l = (sentAt.get(uid) || []).filter(t => Date.now() - t < DAY); sentAt.set(uid, l); return l; };

  function turns(rows) {
    const out = [];
    for (const r of rows) { const l = out[out.length - 1]; if (!out.length && r.role !== 'user') continue; if (l && l.role === r.role) l.content += '\n\n' + r.content; else out.push({ role: r.role, content: r.content }); }
    return out;
  }
  async function ai(system, messages, max) {
    const url = (process.env.MAIL_RELAY_URL || '').replace(/\/+$/, ''), key = process.env.MAIL_RELAY_TOKEN || '';
    const r = await fetch(url + '/ai', { method: 'POST', signal: AbortSignal.timeout(50000), headers: { 'Content-Type': 'application/json', 'x-relay-token': key }, body: JSON.stringify({ system, messages, max_tokens: max + 900, temperature: 0.8, timeout_ms: 45000 }) });
    const d = await r.json().catch(() => ({})); if (!r.ok || !d.text) throw new Error('AI ' + r.status); return String(d.text).trim();
  }
  const aiReady = () => !!(process.env.MAIL_RELAY_URL && process.env.MAIL_RELAY_TOKEN);

  /* ---------- routes ---------- */
  async function route(method, path, b, req, url, ip) {
    if (path === '/health') return { status: 'ok', app: 'Friendy', version: 6, chatReady: aiReady() };
    if (path === '/config') return { cashtag: CASHTAG, supportEmail: SUPPORT, chatReady: aiReady(), trialDays: TRIAL_DAYS, trialPlan: 'plus', cardAutoActivation: false, plans: Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, { price: v.cents / 100, friends: v.friends, label: v.label, yearPrice: v.yearCents / 100 }])) };
    await store.load();
    if (path === '/auth/signup' && method === 'POST') {
      const email = cleanEmail(b.email); if (!email) fail(400, 'Enter a valid email address.');
      if (OWNER_EMAILS.includes(email)) fail(403, 'The owner signs in with the owner PIN. Use the Owner login tab.', 'OWNER_PIN_ONLY');
      if (!goodPass(b.password)) fail(400, 'Password must be at least 8 characters.'); if (b.adult !== true) fail(400, 'You must confirm you are 18 or older.');
      const taken = () => { if (byEmail(email)) fail(409, 'An account with this email already exists. Sign in instead.', 'EXISTS'); };
      taken(); limit('new:' + ip, 6, DAY, 'Too many new accounts from here today. Try again tomorrow.'); const pass = await hash(b.password); taken();
      const u = await store.add(U, { email, pass, display_name: cleanName(b.name), plan: 'none', plan_status: 'inactive', plan_expires_at: null, last_seen_at: now() });
      return { token: token(u), user: publicUser(u) };
    }
    if (path === '/auth/login' && method === 'POST') {
      const email = cleanEmail(b.email), pw = String(b.password || ''); if (!email || !pw || pw.length > 200) fail(400, 'Enter your email and password.');
      if (OWNER_EMAILS.includes(email)) fail(403, 'The owner signs in with the owner PIN. Use the Owner login tab.', 'OWNER_PIN_ONLY');
      limit('in:' + email, 8, 6e5); limit('in:' + ip, 40, 6e5); const u = byEmail(email);
      if (!await matches(pw, u && u.pass) || !u) fail(401, 'Wrong email or password.');
      tries.delete('in:' + email); u.last_seen_at = now(); await store.save(U, u); return { token: token(u), user: publicUser(u) };
    }
    if (path === '/auth/owner' && method === 'POST') {
      if (ownerOk(String(req.headers['x-hsw-owner'] || '')) !== true) fail(401, 'Owner sign in needed. Use the Owner login tab.', 'OWNER_PIN_REQUIRED');
      const u = byEmail(OWNER_EMAILS[0]) || await store.add(U, { email: OWNER_EMAILS[0], plan: 'none', plan_status: 'inactive', is_owner: true, display_name: null });
      return { token: token(u), user: publicUser(u) };
    }
    const u = who(req); if (!u) fail(401, 'Session expired. Please sign in again.', 'UNAUTHORIZED');
    if (path === '/auth/me' && method === 'GET') { if (!(Date.now() - Date.parse(u.last_seen_at) < 6 * 36e5)) { u.last_seen_at = now(); await store.save(U, u); } return publicUser(u); }
    if (path === '/auth/profile' && method === 'POST') { u.display_name = cleanName(b.name); await store.save(U, u); return publicUser(u); }
    if (path === '/auth/password' && method === 'POST') {
      if (!goodPass(b.next)) fail(400, 'New password must be at least 8 characters.'); limit('pw:' + u.id, 8, 6e5);
      if (!u.pass || !await matches(String(b.current || '').slice(0, 200), u.pass)) fail(401, 'Current password is wrong.');
      u.pass = await hash(b.next); await store.save(U, u); return { ok: true, token: token(u) };
    }
    if (path === '/account' && method === 'DELETE') {
      if (isOwner(u)) fail(400, "Owner accounts can't be deleted from the app."); limit('pw:' + u.id, 8, 6e5);
      if (!await matches(String(b.password || '').slice(0, 200), u.pass)) fail(401, 'Password is wrong.');
      for (const f of Object.keys(PERSONAS)) await wipe(u.id, f);
      const l = users(), i = l.indexOf(u); if (i >= 0) l.splice(i, 1); orders().filter(o => o.user_id === u.id && o.status === 'pending').forEach(o => { o.status = 'rejected'; o.note = 'account deleted'; }); await store.save(); return { ok: true };
    }
    if (path === '/trial' && method === 'POST') {
      if (isOwner(u)) fail(400, 'Owner accounts already have full access.'); if (activePlan(u)) fail(400, 'You already have an active plan.');
      if (!trialAvailable(u)) fail(409, 'Your free days have already been used. Pick a plan to keep talking.', 'TRIAL_USED');
      u.trial_used_at = now(); await grant(u, 'plus', 'trial', TRIAL_DAYS); return { user: publicUser(u) };
    }
    if (path === '/orders' && method === 'POST') {
      const plan = String(b.plan || ''), billing = b.billing === 'annual' ? 'annual' : 'monthly'; if (!own(PLANS, plan)) fail(400, 'Unknown plan.');
      if (b.method !== 'cashapp' && b.method !== 'card') fail(400, 'Choose Cash App or card.'); if (billing === 'annual' && b.method === 'card') fail(400, 'Yearly plans are paid with Cash App for now. Pick Cash App, or choose monthly to pay by card.');
      if (isOwner(u)) fail(400, 'Owner accounts already have full access.'); limit('order:' + u.id, 20, DAY, 'Too many orders today. Try again tomorrow.');
      for (const o of orders()) if (o.user_id === u.id && o.status === 'pending') Object.assign(o, { status: 'rejected', note: 'superseded by a newer order', reviewed_at: now(), reviewed_by: 'system' });
      const o = await store.add(O, { user_id: u.id, email: u.email, plan, amount_cents: PLANS[plan][billing === 'annual' ? 'yearCents' : 'cents'], billing, method: b.method, order_code: orderCode(), payer_handle: cleanTag(b.payerHandle), status: 'pending', note: null });
      const e = encodeURIComponent(u.email), L = LINKS[plan];
      if (b.method === 'card') notify('website', 'CARD ORDER STARTED - Friendy', u.email + ' went to pay $' + o.amount_cents / 100 + ' for ' + PLANS[plan].label + ' by card. Approve it once the money shows.', APP_URL);
      return { order: orderView(o), cardUrl: b.method !== 'card' ? null : L.includes('hsw365.net/') ? L + '?checkout[email]=' + e + '&attributes[friendy_order]=' + o.id : L + '?prefilled_email=' + e + '&client_reference_id=' + o.id, cardAutoActivation: false };
    }
    let m = /^\/orders\/([0-9a-f-]{36})\/(sent|cancel)$/.exec(path);
    if (m && method === 'POST') {
      const o = store.find(O, m[1]); if (!o || o.user_id !== u.id || o.status !== 'pending') fail(404, 'Order not found.');
      if (m[2] === 'cancel') Object.assign(o, { status: 'rejected', note: 'cancelled by member', reviewed_at: now(), reviewed_by: 'member' });
      else { const first = o.note !== 'member marked as sent'; o.payer_handle = cleanTag(b.payerHandle) || o.payer_handle; o.note = 'member marked as sent'; if (first) notify('website', 'PAYMENT SENT - Friendy', u.email + ' says they sent $' + o.amount_cents / 100 + ' for ' + PLANS[o.plan].label + '. Note: ' + o.order_code, APP_URL); }
      await store.save(O, o); return { ok: true };
    }
    if (path === '/chat/history') {
      const f = url.searchParams.get('friend') || ''; if (!own(PERSONAS, f)) fail(400, 'Unknown friend.');
      if (method === 'DELETE') { await wipe(u.id, f); return { ok: true }; }
      return { messages: await chat(u.id, f) };
    }
    if (path === '/chat' && method === 'POST') {
      const plan = activePlan(u); if (!plan) fail(403, 'You need an active plan to chat.', 'SUBSCRIPTION_REQUIRED');
      const f = String(b.friend || ''), text = String(b.message == null ? '' : b.message).trim(); if (!own(PERSONAS, f)) fail(400, 'Unknown friend.');
      if (!PLANS[plan].friends.includes(f)) fail(403, f + ' is not on your ' + PLANS[plan].label + ' plan. Upgrade to unlock.', 'UPGRADE_REQUIRED');
      if (!text) fail(400, 'Say something first.'); if (text.length > MAX_CHARS) fail(400, 'Keep messages under ' + MAX_CHARS + ' characters.');
      const n = sent(u.id), danger = DANGER.test(text);
      if (!danger && onTrial(u) && n.length >= TRIAL_CAP) fail(429, "That's today's limit on your free days. Pick a plan to keep the conversation going, or come back tomorrow.", 'TRIAL_LIMIT');
      if (!danger && n.length >= DAY_CAP) fail(429, "You've hit today's message limit. It resets on a rolling 24 hours.", 'RATE_LIMIT');
      const l = await chat(u.id, f), mem = PLANS[plan].rank >= 2, prior = mem ? l.slice(-60) : l.filter(x => Date.parse(x.created_at) > Date.now() - DAY).slice(-16);
      // The AI takes 26 turns at a time, so what came before them goes in with the instructions.
      const older = prior.slice(0, -24).map(x => (x.role === 'user' ? 'Them: ' : f + ': ') + x.content.slice(0, 500)).join('\n').slice(-14000);
      const system = PERSONAS[f] + (u.display_name ? '\nThe person you are talking with goes by ' + u.display_name + '.' : '') + '\n' + SAFETY + (older ? '\n\nEARLIER IN YOUR CONVERSATION (for memory only)\n' + older : '');
      const at = now(); n.push(Date.now()); let reply;
      try { reply = await ai(system, turns(prior.slice(-24).concat({ role: 'user', content: text })), 600); }
      catch (e) { console.log('[friendy] chat failed: ' + e.message); if (danger) reply = SAFE_FALLBACK; else { n.pop(); fail(502, "Your friend couldn't reply just now. Try again.", 'AI_ERROR'); } }
      if (store.find(U, u.id)) { const cur = await chat(u.id, f); cur.push({ role: 'user', content: text, created_at: at }, { role: 'assistant', content: reply, created_at: now() }); await keep(u.id, f, cur); }
      return { reply };
    }
    if (path === '/insights' && method === 'POST') {
      const plan = activePlan(u), type = b.type === 'plan' ? 'plan' : 'checkin'; if (!plan) fail(403, 'You need an active plan.', 'SUBSCRIPTION_REQUIRED');
      if (type === 'checkin' && PLANS[plan].rank < 2) fail(403, 'Weekly check-ins are part of Plus.', 'UPGRADE_REQUIRED'); if (type === 'plan' && PLANS[plan].rank < 3) fail(403, 'Growth plans are part of Premium.', 'UPGRADE_REQUIRED');
      let rows = []; for (const f of Object.keys(PERSONAS)) rows = rows.concat((await chat(u.id, f)).map(x => Object.assign({ friend: f }, x)));
      rows = rows.filter(x => Date.parse(x.created_at) > Date.now() - (type === 'plan' ? 30 : 7) * DAY).sort((x, y) => x.created_at.localeCompare(y.created_at)).slice(-160);
      if (rows.filter(x => x.role === 'user').length < 3) return { type, thin: true, text: type === 'plan' ? "There isn't enough here yet to build a plan that's actually about you. Talk with your friends a few more times this month and come back." : "There isn't enough from this week to reflect on yet. Have a couple of conversations and check in again." };
      limit('ins:' + u.id, 12, DAY, "That's enough check-ins for today. Come back tomorrow.");
      const t = rows.map(r => '[' + r.created_at.slice(0, 10) + '] ' + (r.role === 'user' ? 'Member' : r.friend) + ': ' + r.content).join('\n').slice(-24000);
      try { return { type, text: await ai(insight(type), [{ role: 'user', content: 'Here are my conversations:\n\n' + t }], 700) }; }
      catch (e) { console.log('[friendy] insight failed: ' + e.message); fail(502, "Couldn't put that together just now. Try again.", 'AI_ERROR'); }
    }
    if (path.startsWith('/admin')) {
      if (!isOwner(u)) fail(403, 'Not allowed.');
      if (path === '/admin/overview' && method === 'GET') {
        const os = orders().slice().reverse(), ms = users().slice().reverse().map(x => ({ id: x.id, email: x.email, name: x.display_name || null, plan: activePlan(x), lastPlan: own(PLANS, x.plan) ? x.plan : null, expiresAt: isOwner(x) ? null : x.plan_expires_at || null, method: x.payment_method || null, isOwner: isOwner(x), createdAt: x.created_at, lastSeenAt: x.last_seen_at || null }));
        const on = ms.filter(x => x.plan && !x.isOwner), paying = on.filter(x => x.method !== 'trial' && x.method !== 'comp'); let day = 0; for (const id of sentAt.keys()) day += sent(id).length;
        return { health: { chatReady: aiReady(), cardAutoActivation: false, cashtag: CASHTAG }, stats: { members: ms.length, paying: paying.length, trialing: on.filter(x => x.method === 'trial').length, monthlyRevenue: paying.reduce((s, x) => s + PLANS[x.plan].cents, 0) / 100, collected: os.filter(o => o.status === 'approved').reduce((s, o) => s + o.amount_cents, 0) / 100, pending: os.filter(o => o.status === 'pending').length, messages24h: day },
          orders: os.slice(0, 200).map(o => Object.assign(orderView(o), { email: o.email, reviewedAt: o.reviewed_at || null, note: o.note })), members: ms.slice(0, 500) };
      }
      if ((m = /^\/admin\/orders\/([0-9a-f-]{36})\/(approve|reject)$/.exec(path)) && method === 'POST') { const o = store.find(O, m[1]); if (!o) fail(404, 'Order not found.'); return { ok: true, expiresAt: await decide(o, m[2] === 'approve', 'owner') }; }
      if ((m = /^\/admin\/members\/([0-9a-f-]{36})\/(grant|revoke)$/.exec(path)) && method === 'POST') {
        const x = store.find(U, m[1]); if (!x) fail(404, 'Member not found.'); if (isOwner(x)) fail(400, 'Owner accounts always have full access.');
        if (m[2] === 'grant') { if (!own(PLANS, String(b.plan))) fail(400, 'Unknown plan.'); return { ok: true, expiresAt: await grant(x, b.plan, x.payment_method && x.payment_method !== 'trial' ? x.payment_method : 'comp', Math.min(Math.max(Number(b.days) || 30, 1), 366)) }; }
        x.plan_status = 'inactive'; await store.save(U, x); return { ok: true };
      }
    }
    fail(404, 'Not found');
  }
  async function handle(req, res, url, ip, body) {
    let code = 200, out;
    try { out = await route(req.method, url.pathname.replace(/^\/friendy/, '').replace(/\/+$/, '') || '/', body && typeof body === 'object' ? body : {}, req, url, ip); }
    catch (e) { if (!e.mine) console.log('[friendy] ' + e.message); code = e.mine ? e.status : 500; out = { error: e.mine ? e.message : 'Something went wrong on our side. Try again.', code: e.code }; }
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(out));
  }
  /* ---------- the owner's payments page ---------- */
  const row = o => ({ id: 'friendy:' + o.id, app: 'friendy', handle: PLANS[o.plan].label + (o.billing === 'annual' ? ' (1 year)' : ''), email: o.email, method: o.method, reference: [o.order_code, o.payer_handle].filter(Boolean).join(' '), amount_cents: o.amount_cents, created_at: o.created_at, status: o.status, decided_at: o.reviewed_at || null });
  const source = {
    list: async () => { await store.load(); return orders().filter(o => o.status !== 'rejected' || o.note === 'payment not found').map(row); },
    decide: async (id, yes) => { await store.load(); const o = store.find(O, id); if (!o) return [404, { error: 'Payment not found.' }]; try { await decide(o, yes, 'owner'); } catch (e) { if (!e.mine) throw e; return [e.status, { error: e.message }]; } return [200, { payment: row(o) }]; }
  };
  return { handle, source };
};
module.exports.TABLES = [U, O];
