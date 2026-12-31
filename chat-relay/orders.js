/* QUEENEE orders on the free HSW365 helper. Same request and reply shapes as the old hosted "queenee" function:
 *   GET  /queenee                      prices
 *   POST /queenee {action: order|pay}  sign-up, then how they paid (card, Cash App, Zelle)
 *   POST /queenee {action: admin_list|admin_update}  owner PIN token needed (admin.html)
 *   POST /queenee {action: product, product, email}  digital product order (Offer Forge, $47, repo FORGE); the PDF link is emailed
 *                                    to the buyer when the owner confirms the payment
 * Orders are saved in the same sealed document as the leads (leads.js), with the same backups.
 */
'use strict';
const crypto = require('crypto'), web = require('./webfetch');

const PRICES = { website: 500, addon: 99, addonMonths: 5, voice: 997, voiceMinutes: 5000, video: 146 };
const PAY = {
  stripe: process.env.QUEENEE_STRIPE || 'https://buy.stripe.com/6oU7sL4L5dMO182b3Z3VC0o', stripeVoice: process.env.QUEENEE_STRIPE_VOICE || 'https://buy.stripe.com/bJecN5fpJ2469Ey5JF3VC0s', stripeVideo: process.env.QUEENEE_STRIPE_VIDEO || 'https://buy.stripe.com/00wbJ10uP9wy7wqc833VC0t',
  cashtag: process.env.PAY_CASHTAG || '$hsw365', zelle: process.env.PAY_ZELLE || '856-796-8081', payee: 'HSW365 Media LLC'
};
const PRODUCTS = { 'offer-forge': { title: 'HSW365 Offer Forge', price: 47, prefix: 'OF-', file: process.env.FORGE_FILE || 'https://hsw365.github.io/FORGE/HSW365_Offer_Forge_System%20(1).pdf' } };
const STATUSES = ['new', 'checkout_started', 'payment_reported', 'paid', 'in_progress', 'delivered', 'canceled'];
const METHODS = ['card', 'cashapp', 'zelle'], T = 'queenee_orders', OWNER_EMAIL = 'hsw365media@gmail.com';

const clean = (v, n = 500) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n);
const bad = (m, s) => Object.assign(new Error(m), { user: true, status: s || 400 });
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ---------- current-site check for rebuild orders ---------- */
const strip = s => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
async function analyze(raw) {
  const page = await web.get(raw, { agent: 'QUEENEE website check' }), u = page.url, html = page.text;
  if (page.status !== 200) throw new Error('Website returned HTTP ' + page.status);
  if (!html) throw new Error('Could not read the site');
  const title = strip((html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').slice(0, 200);
  const meta = (html.match(/<meta\b[^>]*name=["']?description["']?[^>]*>/i) || [])[0] || '';
  const description = strip((meta.match(/content=(?:"([^"]*)"|'([^']*)')/i) || []).slice(1).find(Boolean) || '').slice(0, 300);
  const mobile = /<meta\b[^>]*name=["']?viewport/i.test(html), heads = (html.match(/<h[1-3][\s>]/gi) || []).length, findings = [];
  if (!title) findings.push('No page title.');
  if (!description) findings.push('No search description.');
  if (!mobile) findings.push('Not set up for phones.');
  if (u.protocol !== 'https:') findings.push('Not served over HTTPS.');
  if (heads < 3) findings.push('Thin page structure.');
  if (!/<(a|button)\b[^>]*>[^<]*(book|quote|contact|call|schedule|start|buy|shop|appointment|listen|stream|tickets|merch|subscribe)/i.test(html)) findings.push('No clear call to action.');
  return { url: u.toString(), domain: u.hostname.replace(/^www\./, ''), title, description, mobile, https: u.protocol === 'https:', findings };
}

module.exports = function makeOrders({ store, ownerOk, notify = () => {}, mail = async () => ({ ok: false, why: 'no mail' }) }) {
  async function product(b, ip, ua) {
    const p = Object.prototype.hasOwnProperty.call(PRODUCTS, b.product) && PRODUCTS[b.product], email = clean(b.email, 160).toLowerCase();
    if (!p) throw bad('Unknown product.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email address.');
    if (store.recent(T, 1, r => ip && r.ip === ip) >= 6 || store.recent(T, 1) >= 60) throw bad('Too many orders right now. Email ' + OWNER_EMAIL + '.', 429);
    const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let id;
    do { id = p.prefix; for (let i = 0; i < 5; i++) id += abc[crypto.randomInt(abc.length)]; } while (store.find(T, id));
    const o = await store.add(T, { id, token: crypto.randomBytes(16).toString('hex'), status: 'new', plan: b.product, client_type: 'other', site_type: 'product', amount_due: p.price, comp: false, name: email, email,
      phone: null, project_name: p.title, pay_method: null, ip, user_agent: clean(ua, 200) || null });
    console.log('[orders] new order ' + o.id + ' ' + b.product);
    notify('website', 'ORDER STARTED - $' + p.price + ' ' + p.title, email + ' is paying with code ' + o.id + '. Watch Cash App for it.');
    return { ok: true, order_code: o.id, token: o.token, amount: p.price, payment: { cashtag: PAY.cashtag, zelle: PAY.zelle, payee: PAY.payee } };
  }
  // Runs once when the owner confirms the money came in.
  async function paid(o) {
    const p = PRODUCTS[o.plan]; if (!p || o.delivered_at) return;
    const r = await mail(o.email, 'Your ' + p.title + ' is ready', '<p>Thank you for your order. Your payment came in and your copy is ready.</p><p style="margin:22px 0"><a href="' + p.file + '" style="background:#ff3b30;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:999px;display:inline-block">Download your PDF</a></p><p>Order ' + o.id + '. Questions? Just reply to this email.</p>');
    o.delivery = r.ok ? 'emailed' : 'not emailed: ' + r.why; if (r.ok) { o.delivered_at = new Date().toISOString(); o.status = 'delivered'; }
    else notify('website', 'SEND THE PDF YOURSELF - ' + o.id, 'The email to ' + o.email + ' did not go out (' + r.why + '). Send them: ' + p.file);
    o.updated_at = new Date().toISOString(); await store.save(T, o);
  }
  function mine(b) {
    const o = store.find(T, clean(b.id, 20));
    if (!o || !safeEqual(o.token, clean(b.token, 64))) throw bad('We could not find that order.');
    return o;
  }
  async function order(b, ip, owner, ua) {
    if (clean(b.company_website)) return { id: 'Q-0000000', token: 'x', amountDue: 0, comp: false, payment: PAY, prices: PRICES }; // bot trap
    const name = clean(b.name, 120), project = clean(b.projectName, 160), email = clean(b.email, 160).toLowerCase();
    if (!name || !email || !project) throw bad('Your name, email and the name for the site are required.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email address.');
    const plan = ['bundle', 'voice', 'video'].includes(b.plan) ? b.plan : 'website';
    const siteType = b.siteType === 'rebuild' && plan !== 'voice' && plan !== 'video' ? 'rebuild' : 'new';
    let url = siteType === 'rebuild' ? clean(b.currentUrl, 300) : '';
    if (siteType === 'rebuild' && !url) throw bad('Enter your current website address, or choose "I need a new website".');
    if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
    if (store.recent(T, 1, r => ip && r.ip === ip) >= 6 || store.recent(T, 1) >= 60) throw bad('Too many sign-ups right now. Email hsw365media@gmail.com and we will get you started.', 429);
    let analysis = null;
    if (url) { try { analysis = await analyze(url); } catch (e) { if (e.user) throw e; analysis = { url, error: String(e.message || e).slice(0, 200) }; } }
    // Free orders need the owner PIN. Typing the owner's email is not enough.
    const comp = owner, amount = comp ? 0 : plan === 'voice' ? PRICES.voice : plan === 'video' ? PRICES.video : PRICES.website + (plan === 'bundle' ? PRICES.addon : 0);
    const o = await store.add(T, {
      id: 'Q-' + crypto.randomBytes(4).toString('hex').toUpperCase(), token: crypto.randomBytes(16).toString('hex'), status: comp ? 'paid' : 'new',
      client_type: ['artist', 'business', 'other'].includes(b.clientType) ? b.clientType : 'business', site_type: siteType, plan, amount_due: amount, comp, name, email: comp ? OWNER_EMAIL : email,
      phone: clean(b.phone, 40) || null, project_name: project, category: clean(b.category, 160) || null, location: clean(b.location, 160) || null, links: clean(b.links, 1000) || null,
      current_url: url || null, goal: clean(b.goal, 500) || null, notes: clean(b.notes, 2000) || null, analysis, pay_method: null, ip, user_agent: clean(ua, 200) || null
    });
    console.log('[orders] new order ' + o.id + ' ' + plan);
    return { id: o.id, token: o.token, amountDue: amount, comp, plan, payment: comp ? null : PAY, prices: PRICES };
  }
  async function pay(b) {
    const o = mine(b);
    if (!METHODS.includes(b.method)) throw bad('Choose card, Cash App or Zelle.');
    const next = b.reported ? 'payment_reported' : 'checkout_started';
    o.pay_method = b.method; o.updated_at = new Date().toISOString();
    const told = o.status !== next && next === 'payment_reported' && ['new', 'checkout_started'].includes(o.status);
    if (o.status === 'new' || (o.status === 'checkout_started' && next === 'payment_reported')) o.status = next;
    if (told && PRODUCTS[o.plan]) notify('website', 'PAYMENT SENT - $' + o.amount_due + ' ' + o.project_name, o.email + ' says they paid by ' + b.method + '. Code ' + o.id + '. Check it came in, then confirm it on your payments page and the PDF goes out by itself.', 'https://hsw365.github.io/HSW365MEDIA/promo/payments.html');
    await store.save(T, o);
    return { ok: true, status: o.status };
  }
  async function run(b, ip, owner, ua) {
    const a = b.action;
    if (a === 'order') return [201, await order(b, ip, owner, ua)];
    if (a === 'pay') return [200, await pay(b)];
    if (a === 'product') return [201, await product(b, ip, ua)];
    if (a === 'voice_list') { mine(b); return [200, { files: [] }]; }
    if (a === 'voice_upload_url') { const o = mine(b); throw bad('Recordings cannot be uploaded here right now. Email your recording to hsw365media@gmail.com with order number ' + o.id + '.'); }
    if (a !== 'admin_list' && a !== 'admin_update') throw bad('Unknown action');
    if (!owner) throw bad('Owner PIN required. Sign in with your owner PIN.', 401);
    if (a === 'admin_list') return [200, { orders: store.newest(T, 500).map(o => { delete o.token; return o; }) }];
    if (!STATUSES.includes(b.status)) throw bad('Unknown status.');
    const o = store.find(T, clean(b.id, 20)); if (!o) throw bad('Order not found.');
    o.status = b.status; o.updated_at = new Date().toISOString(); await store.save(T, o);
    if (o.status === 'paid') await paid(o);
    return [200, { ok: true, status: o.status, delivery: o.delivery }];
  }
  async function handle(b, ip, token, ua) {
    b = b && typeof b === 'object' ? b : {};
    try { await store.load(); return await run(b, clean(ip, 64) || null, ownerOk(token || clean(b.ownerToken, 1024)) === true, ua); }
    catch (e) {
      if (e.user) return [e.status, { error: e.message }];
      console.log('[orders] ' + e.message); return [500, { error: 'Something went wrong saving that. Try again, or email hsw365media@gmail.com.' }];
    }
  }
  return { handle, paid, info: () => ({ ok: true, service: 'QUEENEE', prices: PRICES }) };
};
