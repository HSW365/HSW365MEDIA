/* QUEENEE customer websites on the free HSW365 helper. POST /queenee/site {a: ...}
 *   buyer:  signup (from an emailed preview), open, lead, login, dash, save, leadset, report, approve, addon, out
 *   owner:  sold, mark, addphoto (owner PIN token needed, used by finder.html)
 * Orders go in the shared order list (orders.js), so Orders and Payments show them. Sites and customer requests have their own document.
 * Nothing here sends email.
 */
'use strict';
const crypto = require('crypto');
const S = 'sites', L = 'site_leads', T = 'queenee_orders';
const PLANS = { website: 750, full: 1750 }; // deposits: $1,500 website, $3,500 Full Bundle
const LOOKS = ['stone', 'green', 'handy', 'sky', 'coast', 'tree', 'haul', 'wash'], PAID = ['paid', 'in_progress', 'delivered'];
const DEMOS = process.env.DEMO_BASE || 'https://raw.githubusercontent.com/HSW365/queenee/main/demos/';
const PAY = { cash: process.env.PAY_CASHTAG || '$hsw365', zelle: process.env.PAY_ZELLE || '856-796-8081' };
const PHOTO = /^https:\/\/(hsw365\.github\.io\/queenee|cdn\.shopify\.com)\/[\w./%?=&-]+$/;

const bad = (m, s) => Object.assign(new Error(m), { user: true, status: s || 400 });
const line = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const para = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f<>]/g, ' ').trim().slice(0, max);
const list = (v, n, max) => [...new Set((Array.isArray(v) ? v : String(v == null ? '' : v).split(/[|,\n]/)).map(x => line(x, max)).filter(Boolean))].slice(0, n);
const phoneOk = p => { const n = p.replace(/\D/g, '').length; return n >= 10 && n <= 15; };
const emailOk = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const hashPin = (pin, salt) => new Promise((y, n) => crypto.scrypt(String(pin), salt, 32, (e, k) => e ? n(e) : y(k.toString('hex'))));

/* Everything the public site shows. Unknown fields are dropped. */
function tidy(d, was) {
  d = d && typeof d === 'object' ? d : {}; was = was || {};
  const pick = k => d[k] === undefined ? was[k] : d[k];
  const services = (Array.isArray(pick('services')) ? pick('services') : list(pick('services'), 8, 40).map(name => ({ name })))
    .map(s => ({ name: line(s && s.name, 40), text: para(s && s.text, 400) })).filter(s => s.name).slice(0, 8);
  const out = {
    business: line(pick('business'), 100), headline: line(pick('headline'), 120), sub: line(pick('sub'), 200), services,
    area: line(pick('area'), 120), towns: list(pick('towns'), 40, 40), phone: line(pick('phone'), 30), email: line(pick('email'), 160).toLowerCase(),
    hours: line(pick('hours'), 120), license: line(pick('license'), 120), years: line(pick('years'), 4).replace(/\D/g, ''), about: para(pick('about'), 1500),
    look: LOOKS.includes(pick('look')) ? pick('look') : 'stone', hero: line(pick('hero'), 20), free: pick('free') !== false,
    photos: (Array.isArray(pick('photos')) ? pick('photos') : []).map(p => ({ url: String((p && p.url) || ''), caption: line(p && p.caption, 90) })).filter(p => PHOTO.test(p.url)).slice(0, 24)
  };
  if (out.business.length < 2 || out.headline.length < 2 || out.area.length < 2 || !services.length) throw bad('Your business name, headline, area and at least one service are needed.');
  if (!phoneOk(out.phone)) throw bad('Check the phone number.');
  if (!emailOk(out.email)) throw bad('Enter a valid email address.');
  return out;
}

module.exports = function makeSites({ store, orders, secret, ownerOk, notify }) {
  const now = () => new Date().toISOString(), busy = new Set();
  const bySlug = s => /^[a-z0-9-]{3,70}$/.test(String(s || '')) ? store.all(S).find(x => x.slug === s) : null;
  const need = s => { const x = bySlug(s); if (!x) throw bad("We couldn't find that website."); return x; };
  const orderOf = s => orders.find(T, s.order_id) || { id: s.order_id, status: 'canceled', plan: s.plan };
  const touch = async s => { s.updated_at = now(); await store.save(S, s); return s; };
  const sign = (s, exp) => crypto.createHmac('sha256', secret).update('qnsite|' + s.slug + '|' + s.ver + '|' + exp).digest('hex');
  const session = s => { const exp = Date.now() + 60 * 864e5; return s.slug + '.' + exp + '.' + sign(s, exp); };
  function mine(token) {
    const [slug, exp, sig] = String(token || '').split('.'), s = bySlug(slug);
    if (!secret || !s || !(Number(exp) > Date.now()) || !same(sig || '', sign(s, exp))) throw bad('Sign in with your PIN.', 401);
    return s;
  }
  function dash(s) {
    const o = orderOf(s), owes = ['new', 'checkout_started'].includes(o.status);
    return { slug: s.slug, data: s.data, private: s.private, approved: !!s.approved_at, live: o.status === 'delivered',
      order: { id: o.id, status: owes ? 'new' : o.status, plan: o.plan, amount: o.amount_due, method: o.pay_method || null, pay: owes ? PAY : null },
      leads: store.all(L).filter(l => l.slug === s.slug).slice(-200).reverse().map(({ ip, slug, ...l }) => l) };
  }
  async function demo(invite) {
    if (!/^[a-f0-9]{48}$/.test(String(invite))) throw bad('Open the private link from your email.');
    const r = await fetch(DEMOS + invite + '.json', { signal: AbortSignal.timeout(10000) });
    if (r.status === 404) throw bad('Open the private link from your email.');
    if (!r.ok) throw new Error('demo file ' + r.status);
    return r.json();
  }

  const ACTIONS = {
    /* The order is created and the finished site comes back in the same answer. */
    async signup(b, ip) {
      const d = await demo(b.invite), f = b.fields && typeof b.fields === 'object' ? b.fields : {}, had = store.all(S).find(s => s.invite === b.invite);
      if (had) throw Object.assign(bad('This preview already has a website. Use Owner Login on it with your PIN.', 409), { slug: had.slug });
      if (b.terms !== 'yes') throw bad('Please accept the price and deposit.');
      const owner = line(f.owner, 120), pin = String(b.pin || ''), plan = b.plan === 'full' ? 'full' : 'website';
      if (owner.length < 2) throw bad('Please add your name.');
      if (!/^\d{8,12}$/.test(pin)) throw bad('Your PIN needs 8 to 12 digits.');
      const services = list(f.services, 8, 40), area = line(f.area, 120);
      const data = tidy(Object.assign({}, f, { services: services.map(name => ({ name })), area, sub: d.area === area ? d.sub : services.slice(0, 3).join(', ') + ' in ' + area, look: d.look, hero: d.hero, photos: [], free: true }));
      if (store.recent(S, 1, s => ip && s.ip === ip) >= 5 || store.recent(S, 1) >= 40) throw bad('Too many sign-ups right now. Email hsw365media@gmail.com and we will get you started.', 429);
      if (busy.has(b.invite)) throw bad('Your website is being built. Give it a few seconds.', 409);
      busy.add(b.invite);
      try {
        const salt = crypto.randomBytes(16).toString('hex'), pin_hash = await hashPin(pin, salt);
        const base = data.business.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').slice(0, 50).replace(/^-|-$/g, '') || 'site', slug = base + '-' + crypto.randomBytes(3).toString('hex');
        const o = await orders.add(T, { id: 'Q-' + crypto.randomBytes(4).toString('hex').toUpperCase(), token: crypto.randomBytes(16).toString('hex'), status: 'new', client_type: 'business', site_type: 'new', plan, amount_due: PLANS[plan], comp: false,
          name: owner, email: data.email, phone: data.phone, project_name: data.business, category: services.join(', ').slice(0, 160), location: area, links: null, current_url: null, goal: null, notes: 'Website: https://hsw365.github.io/queenee/site.html?s=' + slug, analysis: null, pay_method: null, ip, user_agent: null });
        const s = await store.add(S, { slug, invite: b.invite, order_id: o.id, plan, data, private: { owner, address: line(f.address, 160), domain: line(f.domain, 120) }, pin_salt: salt, pin_hash, ver: 1, tries: 0, approved_at: null, ip });
        console.log('[sites] built for order ' + o.id);
        notify('website', 'WEBSITE ORDER - ' + data.business, owner + ' signed up for the ' + (plan === 'full' ? '$3,500 Full Bundle' : '$1,500 website') + '. Order ' + o.id + ', $' + PLANS[plan] + ' deposit due. Phone: ' + data.phone);
        return Object.assign({ token: session(s) }, dash(s));
      } finally { busy.delete(b.invite); }
    },
    async open(b) { const s = need(b.s); return { slug: s.slug, data: s.data, live: orderOf(s).status === 'delivered' }; },
    async lead(b, ip) {
      if (b.company) return { ok: true }; // bot trap
      const s = need(b.s), l = { slug: s.slug, name: line(b.name, 100), phone: line(b.phone, 30), email: line(b.email, 160), town: line(b.town, 120), service: line(b.service, 60), soon: line(b.soon, 40), day: line(b.day, 20), details: para(b.details, 1500), status: 'new', ip };
      if (l.name.length < 2 || !phoneOk(l.phone)) throw bad('Please add your name and a phone number we can call.');
      if (store.recent(L, 1, r => r.slug === s.slug) >= 60 || store.recent(L, 1, r => r.slug === s.slug && ip && r.ip === ip) >= 5) throw bad('Please call ' + s.data.phone + ' instead.', 429);
      await store.add(L, l);
      return { ok: true };
    },
    async login(b) {
      const s = need(b.s), wait = 15 * 60e3, no = "That PIN didn't work. After 5 tries it locks for 15 minutes.";
      if (s.tries >= 5 && Date.now() - s.tried_at < wait) throw bad(no, 401);
      if (Date.now() - (s.tried_at || 0) >= wait) s.tries = 0;
      s.tries++; s.tried_at = Date.now(); // counted before the check, so parallel guesses can't slip past
      const ok = /^\d{8,12}$/.test(String(b.pin || '')) && same(await hashPin(b.pin, s.pin_salt), s.pin_hash);
      if (ok) s.tries = 0;
      await touch(s);
      if (!ok) throw bad(no, 401);
      return Object.assign({ token: session(s) }, dash(s));
    },
    async dash(b) { return dash(mine(b.token)); },
    async save(b) {
      const s = mine(b.token), d = Object.assign({}, b.data);
      if (Array.isArray(d.photos)) d.photos = d.photos.filter(p => p && s.data.photos.some(x => x.url === p.url)); // captions and removals; new photos come from us
      if (d.email !== undefined && !emailOk(line(d.email, 160))) delete d.email;
      s.data = tidy(d, s.data);
      if (b.domain !== undefined) s.private.domain = line(b.domain, 120);
      return dash(await touch(s));
    },
    async leadset(b) {
      const s = mine(b.token), l = store.find(L, String(b.id));
      if (!l || l.slug !== s.slug || !['new', 'called', 'booked', 'done', 'closed'].includes(b.status)) throw bad('Try that again.');
      l.status = b.status; await store.save(L, l); return dash(s);
    },
    async report(b) {
      const s = mine(b.token), o = orderOf(s);
      if (!['card', 'cashapp', 'zelle'].includes(b.method)) throw bad('Pick how you paid.');
      if (['new', 'checkout_started'].includes(o.status)) {
        o.status = 'payment_reported'; o.pay_method = b.method; o.updated_at = now(); await orders.save(T, o);
        notify('website', 'PAYMENT SENT - $' + o.amount_due, s.data.business + ' says they paid the $' + o.amount_due + ' deposit by ' + b.method + '. Order ' + o.id + '. Check it came in, then confirm it.');
      }
      return dash(s);
    },
    async approve(b) {
      const s = mine(b.token);
      if (!PAID.includes(orderOf(s).status)) throw bad('Your deposit comes first.');
      if (!s.approved_at) { s.approved_at = now(); await touch(s); notify('website', 'WEBSITE APPROVED - ' + s.data.business, 'They approved their website. Collect the balance, then set it live.'); }
      return dash(s);
    },
    async addon(b) {
      const s = mine(b.token);
      if (!['calltwin', 'secured365', 'estimates365'].includes(b.which)) throw bad('Try that again.');
      const had = s.private.addons || [];
      if (!had.includes(b.which)) { s.private.addons = had.concat(b.which); await touch(s); notify('website', 'ADD-ON - ' + s.data.business, 'They want ' + b.which + '. Phone: ' + s.data.phone); }
      return dash(s);
    },
    async out(b) { const s = mine(b.token); s.ver++; await touch(s); return { ok: true }; }
  };
  const sold = () => ({ sites: store.all(S).slice(-300).reverse().map(s => {
    const o = orderOf(s), n = store.all(L).filter(l => l.slug === s.slug).length;
    return { slug: s.slug, business: s.data.business, phone: s.data.phone, email: s.data.email, private: s.private, approved_at: s.approved_at, created_at: s.created_at, photos: s.data.photos.length, requests: n, order: { id: o.id, name: o.name, status: o.status, plan: o.plan, amount_due: o.amount_due, pay_method: o.pay_method } };
  }) });
  const OWNER = {
    async sold() { return sold(); },
    async mark(b) {
      const o = orderOf(need(b.s)), from = { paid: ['new', 'checkout_started', 'payment_reported'], delivered: ['paid', 'in_progress'] }[b.status];
      if (!from) throw bad('Unknown status.');
      if (!from.includes(o.status)) throw bad('That one already moved. Refresh to see it.', 409);
      o.status = b.status; o.updated_at = now(); if (b.status === 'paid') o.decided_at = now();
      await orders.save(T, o); return sold();
    },
    async addphoto(b) {
      const s = need(b.s), url = String(b.url || '').trim();
      if (!PHOTO.test(url)) throw bad('Use an image link from your Shopify Files (it starts with https://cdn.shopify.com/).');
      if (s.data.photos.length >= 24) throw bad('This website already has 24 photos.');
      if (!s.data.photos.some(p => p.url === url)) { s.data.photos.push({ url, caption: line(b.caption, 90) }); await touch(s); }
      return sold();
    }
  };
  async function handle(b, ip, token) {
    b = b && typeof b === 'object' ? b : {};
    try {
      await Promise.all([store.load(), orders.load()]);
      if (Object.hasOwn(OWNER, b.a)) { if (ownerOk(token) !== true) throw bad('Owner PIN required. Sign in with your owner PIN.', 401); return [200, await OWNER[b.a](b)]; }
      if (!Object.hasOwn(ACTIONS, b.a)) throw bad('Unknown request');
      return [200, await ACTIONS[b.a](b, line(ip, 64) || null)];
    } catch (e) {
      if (e.user) return [e.status, { error: e.message, slug: e.slug }];
      console.log('[sites] ' + e.message); return [500, { error: "That didn't go through. Please try again." }];
    }
  }
  return { handle };
};
