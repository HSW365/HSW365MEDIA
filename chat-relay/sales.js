/* HSW365 Sales Desk on the free HSW365 helper. Same requests and replies as the old hosted "sales-desk" function (POST /sales {a: ...}).
 * Pages: agency/sales-desk.html (owner PIN), agency/start.html (client portal), agency/book.html (lead books a call).
 * Public:  portal, sign, pay, pay_check, pay_sent, onboard, slots, book, lead_get, lead_book
 * Owner:   state, create, send_welcome, mark_paid, set_status, settings, test_alert, delete_test
 * Differences from the old one: cards use one Stripe link where the client enters the invoice amount (the owner marks it paid);
 * emails need MAIL_RELAY_URL and MAIL_RELAY_TOKEN; Maya's callbacks are not available here.
 * Records live in the same sealed document as the leads (docstore.js), with the same backups.
 */
'use strict';
const crypto = require('crypto');

const SITE = 'https://hsw365.github.io/HSW365MEDIA/agency/';
const FOOTER = 'HSE LLC / HSW365.NET, 377 Valley Rd, Unit #2747, Clifton, NJ 07013';
const PAY = { card: process.env.SALES_STRIPE || 'https://buy.stripe.com/9B6eVdb9taAC5oigoj3VC0A', cardMax: 1000000, cashapp: process.env.PAY_CASHTAG || '$hsw365', zelle: process.env.PAY_ZELLE || '856-796-8081', payee: 'HSW365 Media LLC' };
const OWNER_EMAILS = ['book@hoodstar365.com', 'hsw365media@gmail.com', 'info@hsw365.net']; // never emailed
const FIRST_INVOICE = 2001; // starts fresh, clear of the older HSW-1xxx style numbers
const SERVICES = {
  "front-office": "AI Front Office ($997/mo)",
  "autopilot": "Autopilot ($797/mo)",
  "autopilot-pro": "Autopilot Pro ($1,497/mo)",
  "aeo": "AEO AI search visibility ($997/mo)",
  "infrastructure": "Business Infrastructure ($15,000)",
  "elite-website": "Elite Website ($4,999)",
  "website": "AI website QUEENEE ($1,500)",
  "calltwin": "CallTwin ($500 setup + $99/mo)",
  "irun": "iRun Content Engine (from $99/mo)",
  "estimates": "Estimates365 (from $395)",
  "secured365": "SECURED365 (from $9.99)",
  "social-promo": "Social Promo ($1/day first 30 days)",
  "agents": "AI employees and agents (custom)",
  "maps": "Google Maps ranking",
  "custom": "Custom project",
};
const TERMS = ["Due on receipt", "Net 7", "Net 15", "Net 30", "50% deposit now, 50% on delivery", "Monthly, billed each month in advance"];
const LENGTHS = ["One-time project", "Month to month", "3 months", "6 months", "12 months"];
const CLIENT_STATUSES = ["draft", "sent", "viewed", "signed", "paid", "onboarded", "call_booked", "active", "cancelled"];
const KINDS = {
  website: { tag: 'house', pri: '4' },
  new_lead: { tag: "bell", pri: "default" }, qualified: { tag: "fire", pri: "high" }, booked: { tag: "calendar", pri: "high" },
  client_created: { tag: "memo", pri: "default" }, viewed: { tag: "eyes", pri: "low" }, signed: { tag: "writing_hand", pri: "high" },
  payment_sent: { tag: "money_with_wings", pri: "high" }, paid: { tag: "moneybag", pri: "urgent" }, onboarded: { tag: "white_check_mark", pri: "default" },
  call_booked: { tag: "calendar", pri: "high" }, ai_call: { tag: "telephone_receiver", pri: "high" }, test: { tag: "test_tube", pri: "default" },
};
const REV_RANK = { "Under $500K": 1, "$500K to $1M": 2, "$1M to $3M": 3, "$3M to $5M": 4, "$5M to $10M": 4, "$10M+": 4 };
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, n);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = c => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const svcName = k => SERVICES[k] || k;
const whenET = iso => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' Eastern';
const rankOf = s => Math.max(0, CLIENT_STATUSES.indexOf(s));
const advance = (cur, next) => (rankOf(next) > rankOf(cur) && cur !== 'cancelled' ? next : cur);

function ruleScore(l) {
  let s = 3;
  if (l.phone) s += 1;
  if (l.qualified) s += 2;
  s += (REV_RANK[l.revenue] ?? 0);
  if (/Signed up for/.test(l.notes ?? "")) s += 1;
  if (/\$(997|1,497|4,999|15,000)/.test(l.notes ?? "")) s += 1;
  return Math.min(10, s);
}
function scoreLead(l) {
  const r = ruleScore(l);
  return { score: r, tier: r >= 8 ? 'hot' : r >= 5 ? 'warm' : 'cold', reason: 'Scored from revenue, contact info and what they asked for.', next_step: l.phone ? 'Call them today.' : 'Email them a booking link.', by: 'rules' };
}

function agreement(c) {
  const svc = (c.services ?? []).map((k) => SERVICES[k] ?? k).join("; ") || "As listed in the deliverables";
  const start = c.start_date ? new Date(c.start_date + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "the date this agreement is signed";
  return [
    `SERVICE AGREEMENT · Invoice ${c.invoice_no}`,
    `This agreement is between HSW365 Media LLC ("HSW365 Media", ${FOOTER}) and ${c.business}${c.address ? ", " + c.address : ""} ("Client"), represented by ${[c.first_name, c.last_name].filter(Boolean).join(" ")}.`,
    `1. SERVICES. HSW365 Media will provide: ${svc}.`,
    `Deliverables: ${c.deliverables || "As agreed on the sales call."}`,
    `2. TERM. Work starts on ${start}. Length: ${c.contract_length || "One-time project"}. After the term, the agreement continues month to month only if both sides agree in writing.`,
    `3. FEES AND PAYMENT. Client pays ${money(c.amount_cents)} (US dollars). Payment terms: ${c.terms || "Due on receipt"}. Work begins once the first payment is received. HSW365 Media never charges Client's card automatically; every payment is started by Client.`,
    `4. CLIENT RESPONSIBILITIES. Client provides the logins, brand files, content and approvals listed in the onboarding form, and answers questions within a reasonable time. Delays on Client's side move delivery dates by the same amount of time.`,
    `5. OWNERSHIP. Once paid in full, Client owns the final deliverables made for Client. HSW365 Media keeps its own tools, software, templates and know-how, and may show the finished work in its portfolio unless Client asks it not to in writing.`,
    `6. CANCELLATION. Either side may end this agreement with 30 days' written notice by email. Fees for work already done or for the current billing period are not refunded.`,
    `7. CONFIDENTIALITY. Each side keeps the other's private business information confidential and uses it only for this work.`,
    `8. LIMITS. HSW365 Media does not guarantee specific sales, rankings or results. Its total liability under this agreement is limited to the fees Client paid in the 3 months before the claim.`,
    `9. GOVERNING LAW. New Jersey law governs this agreement.`,
    `10. ELECTRONIC SIGNATURE. Typing your full name and checking "I agree" below is your electronic signature and has the same effect as a handwritten one.`,
  ].join("\n\n");
}

/* ---------- emails ---------- */
const wrap = inner => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;max-width:560px"><p style="margin:0 0 18px"><img src="${SITE}logo.png" width="88" alt="HSW365 Media" style="display:block"></p>${inner}<p style="font-size:12px;color:#888;border-top:1px solid #eee;padding-top:10px;margin-top:22px">HSW365 Media &middot; ${FOOTER}. Questions? Reply to this email or write info@hsw365.net.</p></div>`;
const btn = (href, label) => `<p style="margin:22px 0"><a href="${esc(href)}" style="background:#ff3b30;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:999px;display:inline-block">${esc(label)}</a></p>`;
const toText = h => h.replace(/<br\s*\/?>/g, '\n').replace(/<\/p>/g, '\n\n').replace(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g, '$2: $1').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&middot;/g, '\u00b7').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
const mailReady = () => !!(process.env.MAIL_RELAY_URL && process.env.MAIL_RELAY_TOKEN);
const NO_MAIL = 'Email sending is not connected yet. Copy the link and text or email it yourself.';
async function mail(to, subject, inner) {
  to = String(to || '').trim().toLowerCase();
  if (!isEmail(to)) return { ok: false, why: 'no valid email' };
  if (OWNER_EMAILS.includes(to)) return { ok: false, why: 'owner address (never emailed)' };
  if (!mailReady()) return { ok: false, why: NO_MAIL };
  const html = wrap(inner);
  try {
    const r = await fetch(process.env.MAIL_RELAY_URL.replace(/\/+$/, '') + '/send', { method: 'POST', signal: AbortSignal.timeout(45000), headers: { 'x-relay-token': process.env.MAIL_RELAY_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ to, subject, html, text: toText(html) }) });
    return r.ok ? { ok: true } : { ok: false, why: 'mail relay ' + r.status };
  } catch (e) { return { ok: false, why: String(e.message || e).slice(0, 80) }; }
}

module.exports = function makeSales({ store, openSlots, ownerOk }) {
  const C = 'sales_clients', E = 'sales_events', S = 'sales_settings', A = 'sales_ai', L = 'agency_leads';
  const nowISO = () => new Date().toISOString();
  const OUT = ['client_emails', 'auto_reply', 'ai_callback', 'alerts', 'alert_topic'];
  const get = key => { const r = store.all(S).find(x => x.key === key); return r ? r.value : ''; };
  async function set(key, value) {
    let r = store.all(S).find(x => x.key === key);
    if (r) r.value = value; else store.all(S).push(r = { key, value });
    await store.save(S, r);
  }
  const newTopic = () => 'hsw365-sales-' + crypto.randomBytes(12).toString('hex');
  async function ready() {
    await store.load();
    if (!get('alert_topic')) { await set('alerts', 'on'); await set('client_emails', 'off'); await set('auto_reply', 'off'); await set('ai_callback', 'off'); await set('alert_topic', newTopic()); }
  }
  const settingsView = () => Object.fromEntries(OUT.map(k => [k, get(k)]));

  async function alert(kind, title, text, ref, click) {
    const ev = await store.add(E, Object.assign({ at: nowISO(), kind, title, body: text, pushed: false }, ref || {}));
    if (get('alerts') === 'off') return false;
    try {
      const k = KINDS[kind] || KINDS.test;
      const r = await fetch((process.env.NTFY_URL || 'https://ntfy.sh') + '/' + encodeURIComponent(get('alert_topic')), { method: 'POST', signal: AbortSignal.timeout(6000), headers: { Title: title.replace(/[^\x20-\x7e]/g, '').replace(/ {2,}/g, ' '), Tags: k.tag, Priority: k.pri, Click: click || SITE + 'sales-desk.html' }, body: String(text).slice(0, 900) });
      if (r.ok) { ev.pushed = true; await store.save(E, ev); }
      return r.ok;
    } catch (e) { console.log('[sales] alert not pushed: ' + e.message); return false; }
  }

  /* ---------- leads ---------- */
  const leadSig = id => crypto.createHmac('sha256', String(process.env.TOKEN_SECRET || crypto.randomBytes(32))).update('lead-book:' + id).digest('hex').slice(0, 24);
  const bookLink = id => `${SITE}book.html?l=${id}&k=${leadSig(id)}`;
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const booked = l => alert('booked', `BOOKED \u00b7 ${l.business}`, `${l.name} booked a call for ${whenET(l.slot)}.${l.phone ? '\nPhone: ' + l.phone : ''}`, { lead_id: l.id });
  async function onNewLead(l) {
    await ready();
    if (store.all(A).some(x => x.lead_id === l.id)) return;
    const sc = await store.add(A, Object.assign({ lead_id: l.id }, scoreLead(l)));
    const hot = sc.tier === 'hot' || l.status === 'booked';
    await alert(hot ? 'qualified' : 'new_lead', `${hot ? 'QUALIFIED LEAD' : 'NEW LEAD'} \u00b7 ${l.business}`, `${l.name} \u00b7 ${l.trade || ''}${l.revenue ? ' \u00b7 ' + l.revenue : ''}\nScore ${sc.score}/10 (${sc.tier})\nNext: ${sc.next_step}`, { lead_id: l.id });
    if (l.slot) return void await booked(l);
    if (get('auto_reply') === 'on' && l.consent !== false) {
      const r = await mail(l.email, `${l.business}: pick a time to talk`, `<p>Hi ${esc(String(l.name || '').split(/\s+/)[0] || 'there')},</p><p>Thanks for reaching out to HSW365 Media. I read your request for ${esc(l.business)} and I'd like to walk you through how we'd set this up for you.</p><p>Pick any open time for a 20-minute call. It's free and there's no pressure.</p>` + btn(bookLink(l.id), 'Pick a call time') + `<p>Elvin Torres Sr.<br>HSW365 Media</p><p style="font-size:12px;color:#888">Don't want these emails? Reply "unsubscribe".</p>`);
      sc.replied_at = r.ok ? nowISO() : null; sc.call_outcome = r.ok ? null : 'email: ' + r.why; await store.save(A, sc);
    }
  }
  store.onAdd = (table, row) => { if (table === L) onNewLead(row).catch(e => console.log('[sales] lead: ' + e.message)); };

  async function leadCall(a, b) {
    const id = clean(b.l, 40), l = store.find(L, id);
    if (!same(clean(b.k, 40), leadSig(id)) || !l) return [404, { error: "This link isn't valid. Email info@hsw365.net and we'll book you by hand." }];
    if (a === 'lead_get') return [200, { first: String(l.name).split(/\s+/)[0], business: l.business, slot: l.slot, slots: l.slot ? [] : openSlots() }];
    if (l.slot) return [200, { ok: true, slot: l.slot }];
    const want = new Date(String(b.slot));
    if (isNaN(want) || !openSlots().includes(want.toISOString())) return [409, { error: 'That time was just taken. Pick another.', taken: true }];
    l.slot = want.toISOString(); l.status = 'booked'; if (clean(b.phone, 30)) l.phone = clean(b.phone, 30);
    await store.save(L, l); booked(l).catch(() => {});
    return [200, { ok: true, slot: l.slot }];
  }

  /* ---------- client portal ---------- */
  const cardOk = c => !!PAY.card && c.amount_cents <= PAY.cardMax;
  const portalView = c => ({
    business: c.business, first: c.first_name, invoice_no: c.invoice_no, amount: money(c.amount_cents), amount_cents: c.amount_cents, services: (c.services || []).map(svcName), deliverables: c.deliverables, terms: c.terms, length: c.contract_length,
    start_date: c.start_date, status: c.status, agreement: c.agreement_text || agreement(c), signed_name: c.signed_name, signed_at: c.signed_at, paid_at: c.paid_at, pay_method: c.pay_method, pay_claimed_at: c.pay_claimed_at, onboarded_at: c.onboarded_at, call_slot: c.call_slot,
    pay: { card: cardOk(c), zelle: { name: PAY.payee, phone: PAY.zelle }, cashapp: PAY.cashapp }
  });
  async function update(c, patch, step) { Object.assign(c, patch, { status: step ? advance(c.status, step) : c.status, updated_at: nowISO() }); await store.save(C, c); }
  const startLink = c => `${SITE}start.html?c=${c.token}`;
  const ping = (...a) => { alert(...a).catch(e => console.log('[sales] alert: ' + e.message)); };

  async function portal(a, b, ip) {
    const tok = clean(b.c, 64), c = /^[0-9a-f]{36}$/.test(tok) ? store.all(C).find(x => same(x.token, tok)) : null;
    if (!c) return [404, { error: "This onboarding link isn't valid. Email info@hsw365.net and we'll sort it out." }];
    if (c.status === 'cancelled') return [410, { error: 'This onboarding link is closed. Email info@hsw365.net.' }];
    const now = nowISO(), ref = { client_id: c.id }, view = () => [200, portalView(c)];
    if (a === 'portal' || a === 'pay_check') {
      if (!c.viewed_at) { await update(c, { viewed_at: now }, 'viewed'); if (!c.test) ping('viewed', `OPENED \u00b7 ${c.business}`, `${c.first_name || c.business} opened their onboarding page.`, ref); }
      return view();
    }
    if (a === 'sign') {
      if (c.signed_at) return view();
      const name = clean(b.name, 120);
      if (name.split(/\s+/).filter(Boolean).length < 2) return [400, { error: 'Type your full name (first and last) to sign.' }];
      if (b.agree !== true) return [400, { error: 'Check "I agree" to sign.' }];
      await update(c, { signed_name: name, signed_at: now, signed_ip: ip, agreement_text: agreement(c) }, 'signed');
      ping('signed', `SIGNED \u00b7 ${c.business}`, `${name} signed the service agreement for ${money(c.amount_cents)} (invoice ${c.invoice_no}).`, ref);
      return view();
    }
    if (a === 'slots') return [200, { tz: 'America/New_York', slots: c.call_slot ? [] : openSlots() }];
    if (!c.signed_at) return [400, { error: 'Sign the agreement first.' }];
    if (a === 'pay') {
      if (c.paid_at) return [200, { paid: true }];
      if (!cardOk(c)) return [503, { error: 'Card payments are not available for this invoice. Use Zelle or Cash App below.' }];
      return [200, { url: PAY.card + '?' + new URLSearchParams({ client_reference_id: c.invoice_no, prefilled_email: c.email }), amount: money(c.amount_cents) }];
    }
    if (a === 'pay_sent') {
      if (c.paid_at || c.pay_claimed_at) return view();
      const how = ['Zelle', 'Cash App', 'Card'].includes(String(b.how)) ? String(b.how) : 'Zelle', r = clean(b.ref, 120);
      await update(c, { pay_claimed_at: now, pay_rejected_at: null, pay_method: how, pay_ref: r || null });
      ping('payment_sent', `PAYMENT SENT \u00b7 ${money(c.amount_cents)}`, `${c.business} says they sent ${money(c.amount_cents)} by ${how} for invoice ${c.invoice_no}${r ? ' (' + r + ')' : ''}. Check it came in, then tap Mark paid.`, ref);
      return view();
    }
    if (a === 'onboard') {
      const f = b.form && typeof b.form === 'object' ? b.form : {}, keep = {};
      ['goals', 'customers', 'competitors', 'brand', 'socials', 'access', 'assets', 'contact', 'notes'].forEach(k => { keep[k] = clean(f[k], 2000); });
      if (!keep.goals) return [400, { error: 'Tell us your main goal so we can plan your first wins.' }];
      if (/\b(password|passcode|pin)\s*[:=]/i.test(Object.values(keep).join(' '))) return [400, { error: "Please don't type passwords here. We'll set up access safely on the onboarding call." }];
      await update(c, { onboarding: keep, onboarded_at: now }, 'onboarded');
      ping('onboarded', `ONBOARDING FORM \u00b7 ${c.business}`, `Goal: ${keep.goals.slice(0, 300)}`, ref);
      return view();
    }
    // book
    if (c.call_slot) return view();
    const want = new Date(String(b.slot));
    if (isNaN(want) || !openSlots().includes(want.toISOString())) return [409, { error: 'That time was just taken. Pick another.', taken: true }];
    const slot = want.toISOString();
    await update(c, { call_slot: slot }, 'call_booked');
    ping('call_booked', `ONBOARDING CALL \u00b7 ${c.business}`, `${c.first_name || c.business} booked their onboarding call for ${whenET(slot)}.${c.phone ? '\nPhone: ' + c.phone : ''}`, ref);
    if (get('client_emails') === 'on' && !c.test) mail(c.email, `You're booked: onboarding call ${whenET(slot)}`, `<p>Hi ${esc(c.first_name || 'there')},</p><p>Your onboarding call is set for <b>${esc(whenET(slot))}</b>. Elvin will call you${c.phone ? ' at ' + esc(c.phone) : ''}.</p><p>On the call we'll cover your goals and priorities, how we'll work together, and your next steps to get started.</p>` + btn(startLink(c), 'Open your onboarding page') + `<p>Talk soon,<br>Elvin Torres Sr.<br>HSW365 Media</p>`);
    return view();
  }

  /* ---------- owner ---------- */
  async function sendWelcome(c) {
    const svc = (c.services || []).map(k => esc(svcName(k))).join(', ');
    const r = await mail(c.email, `Welcome to HSW365 Media, ${c.first_name || c.business}`, `<p>Hi ${esc(c.first_name || 'there')},</p><p>Welcome aboard. We're excited to start on ${esc(c.business)}${svc ? ` (${svc})` : ''}.</p><p>Everything you need is on one page. It takes about 5 minutes:</p><p>1. Read and sign your service agreement<br>2. Pay invoice ${esc(c.invoice_no)} (${money(c.amount_cents)}, ${esc(c.terms || 'due on receipt')})<br>3. Fill in the short onboarding form<br>4. Book your onboarding call</p>` + btn(startLink(c), 'Start onboarding') + `<p>On the onboarding call we'll go over your goals, how we'll work together, and your first wins.</p><p>Talk soon,<br>Elvin Torres Sr.<br>HSW365 Media</p>`);
    if (r.ok) await update(c, { welcome_sent_at: nowISO() }, 'sent');
    return r;
  }
  async function markPaid(c, method, note) {
    if (c.paid_at) return;
    await update(c, { paid_at: nowISO(), pay_rejected_at: null, pay_method: method || c.pay_method || 'manual', pay_ref: note || c.pay_ref || 'marked by owner' }, 'paid');
    ping('paid', `ORDER PLACED \u00b7 ${money(c.amount_cents)}`, `${c.business} paid invoice ${c.invoice_no} by ${c.pay_method}.`, { client_id: c.id });
  }
  async function nextInvoice() {
    const used = store.all(C).map(c => Number(String(c.invoice_no).replace(/\D/g, '')) || 0);
    const n = Math.max(FIRST_INVOICE - 1, Number(get('invoice_seq')) || 0, ...used) + 1;
    await set('invoice_seq', String(n)); return 'HSW-' + n;
  }
  async function owner(a, b) {
    if (a === 'state') {
      const ai = Object.fromEntries(store.all(A).map(r => [r.lead_id, r]));
      return [200, {
        clients: store.newest(C, 200).map(c => { const o = Object.assign({}, c, { link: startLink(c), amount: money(c.amount_cents) }); delete o.token; delete o.agreement_text; return o; }),
        events: store.newest(E, 80), leads: store.newest(L, 150).map(l => Object.assign(l, { ai: ai[l.id] || null })), settings: settingsView(), services: SERVICES, terms: TERMS, lengths: LENGTHS, statuses: CLIENT_STATUSES, card: !!PAY.card, mail: mailReady()
      }];
    }
    if (a === 'create') {
      const business = clean(b.business, 120), first = clean(b.first_name, 60), email = clean(b.email, 160).toLowerCase();
      const amount = Math.round(Number(String(b.amount == null ? '' : b.amount).replace(/[$,\s]/g, '')) * 100);
      const services = Array.from(new Set((Array.isArray(b.services) ? b.services : []).map(s => clean(s, 30)).filter(s => Object.prototype.hasOwnProperty.call(SERVICES, s))));
      if (!business || !first) return [400, { error: "Add the client's business name and first name." }];
      if (!isEmail(email)) return [400, { error: "Add the client's email." }];
      if (OWNER_EMAILS.includes(email)) return [400, { error: "That's one of your own addresses. Use the client's email." }];
      if (!services.length) return [400, { error: 'Pick at least one service.' }];
      if (!Number.isFinite(amount) || amount < 100 || amount > 1e8) return [400, { error: 'Enter the invoice amount in dollars.' }];
      const terms = clean(b.terms, 60), length = clean(b.contract_length, 40), sd = clean(b.start_date, 10), lead = store.find(L, clean(b.lead_id, 40));
      const c = await store.add(C, {
        token: crypto.randomBytes(18).toString('hex'), status: 'draft', closer: clean(b.closer, 60) || 'Elvin Torres Sr.', lead_source: clean(b.lead_source, 60) || null, lead_id: lead ? lead.id : null, business, first_name: first, last_name: clean(b.last_name, 60) || null,
        email, phone: clean(b.phone, 30) || null, website: clean(b.website, 200) || null, address: clean(b.address, 200) || null, services, deliverables: clean(b.deliverables, 3000) || null, amount_cents: amount,
        terms: TERMS.includes(terms) ? terms : TERMS[0], contract_length: LENGTHS.includes(length) ? length : LENGTHS[0], start_date: /^\d{4}-\d{2}-\d{2}$/.test(sd) && !isNaN(new Date(sd)) ? sd : null, notes: clean(b.notes, 1500) || null, invoice_no: await nextInvoice(), test: b.test === true
      });
      if (lead && !c.test) { lead.status = 'won'; await store.save(L, lead); }
      ping('client_created', `DEAL CLOSED \u00b7 ${money(amount)}`, `${c.closer} closed ${business} (${services.map(svcName).join(', ')}). Invoice ${c.invoice_no}.`, { client_id: c.id });
      const welcome = c.test || b.send === false || get('client_emails') !== 'on' ? { ok: false, why: 'client emails are off' } : await sendWelcome(c);
      return [200, { ok: true, id: c.id, invoice_no: c.invoice_no, link: startLink(c), welcome }];
    }
    if (a === 'settings') {
      if ((b.client_emails === 'on' || b.auto_reply === 'on') && !mailReady()) return [400, { error: NO_MAIL }];
      if (b.ai_callback === 'on') return [400, { error: "Maya's callbacks are not connected to the free version yet. Leads still show here and on your phone." }];
      for (const k of ['client_emails', 'auto_reply', 'ai_callback', 'alerts']) if (b[k] === 'on' || b[k] === 'off') await set(k, b[k]);
      if (b.new_topic === true) await set('alert_topic', newTopic());
      return [200, { ok: true, settings: settingsView() }];
    }
    if (a === 'test_alert') return await alert('test', 'HSW365 Sales Desk', 'Test alert. Your phone alerts are working.') ? [200, { ok: true }] : [200, { error: get('alerts') === 'off' ? 'Phone alerts are off. Turn them on first.' : 'The alert did not go through. Try again in a minute.' }];
    if (a === 'delete_test') {
      const all = store.all(C), keep = all.filter(c => !c.test), deleted = all.length - keep.length;
      all.splice(0, all.length, ...keep); await store.save(); return [200, { ok: true, deleted }];
    }
    if (!['send_welcome', 'mark_paid', 'set_status'].includes(a)) return [400, { error: 'Unknown action.' }];
    const c = store.find(C, clean(b.id, 40));
    if (!c) return [404, { error: 'Client not found.' }];
    if (a === 'send_welcome') return get('client_emails') !== 'on' ? [400, { error: mailReady() ? 'Client emails are off. Turn them on in Settings first.' : NO_MAIL }] : [200, await sendWelcome(c)];
    if (a === 'mark_paid') {
      await markPaid(c, clean(b.method, 30), clean(b.ref, 120));
      return [200, { ok: true }];
    }
    const st = clean(b.status, 20);
    if (!CLIENT_STATUSES.includes(st)) return [400, { error: 'Bad request.' }];
    c.status = st; await update(c, {}); return [200, { ok: true }];
  }

  async function handle(b, ip, token) {
    b = b && typeof b === 'object' ? b : {};
    const a = String(b.a || '');
    try {
      await ready();
      if (a === 'lead_get' || a === 'lead_book') return await leadCall(a, b);
      if (['portal', 'sign', 'pay', 'pay_check', 'pay_sent', 'onboard', 'slots', 'book'].includes(a)) return await portal(a, b, clean(ip, 64) || null);
      if (ownerOk(token) !== true) return [401, { error: 'Sign in with your owner PIN.' }];
      return await owner(a, b);
    } catch (e) { console.log('[sales] ' + e.message); return [500, { error: "Something went wrong. Try again in a minute, or email info@hsw365.net and we'll help right away." }]; }
  }
  const notify = (kind, title, text, click) => { ready().then(() => alert(kind, title, text, null, click)).catch(e => console.log('[sales] alert: ' + e.message)); };
  return { handle, bookLink, markPaid, notify, mail };
};
