/* HSW365 leads on the free HSW365 helper (no dependencies). Replaces three hosted functions; same request and reply shapes:
 *   POST /leads/network   lead sites and partner applications (network/)
 *   POST /leads/funnel    contractor qualification and call booking (agency/contractors.html, booked.html, bookings.html)
 *   POST /leads/signup    agency sign-ups (agency/social-promo.html); shows in bookings.html
 * Owner actions need the owner PIN token in the x-hsw-owner header.
 * Data: one sealed JSON document in Render Key Value. The free Key Value keeps nothing on disk, so every change is also logged as
 * "LEADS_ROW <ciphertext>" and the whole document as "LEADS_BACKUP <ciphertext>" (at most every 10 minutes).
 * To restore, put the newest LEADS_BACKUP text in the LEADS_BACKUP env var.
 */
'use strict';
const crypto = require('crypto');

const SITES = {
  'south-jersey-hvac': { trade: 'hvac', label: 'South Jersey HVAC Help' },
  'south-jersey-roofing': { trade: 'roofing', label: 'South Jersey Roof Help' },
  'south-jersey-tree-service': { trade: 'tree', label: 'South Jersey Tree Help' },
  'south-jersey-plumbing': { trade: 'plumbing', label: 'South Jersey Plumbing Help' },
  'south-jersey-septic': { trade: 'septic', label: 'South Jersey Septic Help' },
  'south-jersey-sandblasting': { trade: 'sandblasting', label: 'South Jersey Sandblasting Help' },
  'south-jersey-epoxy-flooring': { trade: 'epoxy', label: 'South Jersey Epoxy Floor Help' },
  'south-jersey-kitchen-cabinets': { trade: 'cabinets', label: 'South Jersey Cabinet Help' },
  'south-jersey-sewer-line-repair': { trade: 'sewer', label: 'South Jersey Sewer Line Help' },
  'south-jersey-gate-repair': { trade: 'gate', label: 'South Jersey Gate Repair Help' },
  'south-jersey-chimney-repair': { trade: 'chimney', label: 'South Jersey Chimney Help' }
};
const TRADES = { hvac: 'Heating and cooling', roofing: 'Roofing', tree: 'Tree service', plumbing: 'Plumbing', septic: 'Septic', sandblasting: 'Sandblasting', epoxy: 'Epoxy flooring', cabinets: 'Kitchen cabinets', sewer: 'Sewer line repair', gate: 'Electric gate repair', chimney: 'Chimney repair' };
const COUNTIES = ['Atlantic', 'Burlington', 'Camden', 'Cape May', 'Cumberland', 'Gloucester', 'Salem'];
const URGENCY = ['Emergency today', 'This week', 'This month', 'Just getting prices'];
const PLANS = ['per_lead', 'rent', 'commission', 'enterprise'];
const LEAD_STATUS = ['new', 'sent', 'no_partner', 'contacted', 'booked', 'won', 'lost', 'spam'];

const TZ = 'America/New_York', HOURS = [10, 11, 13, 14, 15, 16], DAYS_AHEAD = 10, LEAD_MS = 18 * 3600e3;
const CLOSED = new Set(['01-01', '07-04', '12-24', '12-25', '12-31']);
const F_TRADES = ['HVAC', 'Plumbing', 'HVAC and plumbing', 'Electrical', 'Roofing', 'Other home service', 'Not a contractor'];
const REVENUE = ['Under $500K', '$500K to $1M', '$1M to $3M', '$3M to $5M', '$5M to $10M', '$10M+'];
const F_STATUS = ['new', 'booked', 'qualified', 'nurture', 'showed', 'no_show', 'won', 'lost', 'cancelled'];

const SERVICES = {
  'autopilot': 'Autopilot ($797/mo)', 'autopilot-pro': 'Autopilot Pro ($1,497/mo)', 'front-office': 'AI Front Office ($997/mo)',
  'aeo': 'AEO AI search visibility ($997/mo)', 'infrastructure': 'Business Infrastructure ($15,000)', 'elite-website': 'Elite Website ($4,999)',
  'website': 'AI website QUEENEE ($1,500)', 'agents': 'AI employees and agents (proposal)', 'calltwin': 'CallTwin ($500 + $99/mo)',
  'irun': 'iRun Content Engine (from $99/mo)', 'estimates': 'Estimates365 (from $395)', 'secured365': 'SECURED365 (from $9.99/mo)',
  'maps': 'Google Maps audit (free)', 'partner': 'White-label agency partner (partner keeps 2/3)', 'social-promo': 'Social Promo ($1/day first 30 days)'
};
const TYPES = ['Contractor or home service', 'Shop or e-commerce', 'Restaurant or food', 'Health, beauty or fitness', 'Professional services', 'Creator, artist or coach', 'Nonprofit or church', 'Other'];

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const first = n => n.split(/\s+/)[0];
const isId = v => /^[0-9a-f-]{36}$/i.test(v);
const uniq = a => Array.from(new Set(a));
const list = (v, n) => (Array.isArray(v) ? v : []).map(x => clean(x, n));

function tzOffsetMin(at) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const g = t => Number(p.find(x => x.type === t).value);
  return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - at.getTime()) / 60000);
}
function etInstant(y, m, d, h) { const guess = new Date(Date.UTC(y, m, d, h)); return new Date(guess.getTime() - tzOffsetMin(guess) * 60000); }
function allSlots(now) {
  const out = [], parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const g = t => Number(parts.find(x => x.type === t).value);
  const day = new Date(Date.UTC(g('year'), g('month') - 1, g('day')));
  let added = 0;
  while (added < DAYS_AHEAD) {
    day.setUTCDate(day.getUTCDate() + 1);
    const wd = day.getUTCDay(), md = day.toISOString().slice(5, 10);
    if (wd === 0 || wd === 6 || CLOSED.has(md)) continue;
    added++;
    HOURS.forEach(h => { const t = etInstant(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h); if (t - now >= LEAD_MS) out.push(t.toISOString()); });
  }
  return out;
}

module.exports = function makeLeads({ kv, kvGet, seal, open, ownerOk }) {
  const KEY = 'hsw365leads:db', TABLES = ['network_leads', 'network_partners', 'agency_leads', 'queenee_orders'];
  let db = null, loading = null, lastBackup = 0;

  function load() {
    if (db) return Promise.resolve(db);
    if (!loading) loading = (async () => {
      let d = null;
      // A failed read must stop here, so an empty document is never saved over the real one.
      try { const raw = await kvGet(KEY); if (raw) d = open(raw); }
      catch (e) { console.log('[leads] kv read failed: ' + e.message); throw new Error('Waking up. Try again in a minute.'); }
      if (!d && process.env.LEADS_BACKUP) { try { d = open(process.env.LEADS_BACKUP); console.log('[leads] restored from LEADS_BACKUP'); } catch (e) { console.log('[leads] backup unreadable'); } }
      d = d || { v: 1 };
      TABLES.forEach(t => { if (!Array.isArray(d[t])) d[t] = []; });
      db = d;
      console.log('[leads] loaded: ' + TABLES.map(t => t + ' ' + db[t].length).join(', '));
      return db;
    })().finally(() => { loading = null; });
    return loading;
  }
  async function save(table, row) {
    const sealed = seal(db);
    if (row) console.log('LEADS_ROW ' + seal({ table, row }));
    if (Date.now() - lastBackup > 10 * 60e3) { lastBackup = Date.now(); console.log('LEADS_BACKUP ' + sealed); }
    try { await kv(['SET', KEY, sealed]); } catch (e) { console.log('[leads] kv write failed: ' + e.message); }
  }
  // If the free Key Value restarts empty while this service is up, put the data back.
  setInterval(async () => { if (!db) return; try { if (String(await kv(['EXISTS', KEY])) === '0') await save(); } catch (e) {} }, 5 * 60e3).unref();

  const add = async (table, row) => { const r = Object.assign({ id: crypto.randomUUID(), created_at: new Date().toISOString() }, row); db[table].push(r); await save(table, r); return r; };
  const find = (table, id) => db[table].find(r => r.id === id);
  const recent = (table, hours, test) => db[table].filter(r => Date.parse(r.created_at) >= Date.now() - hours * 3600e3 && (!test || test(r))).length;
  const newest = (table, n) => db[table].slice(-n).reverse().map(r => { const o = Object.assign({}, r); delete o.ip; return o; });

  async function route(lead) {
    const p = db.network_partners.filter(x => x.active && x.agreed && x.trades.includes(lead.trade) && x.counties.includes(lead.county))
      .sort((a, b) => String(a.last_routed_at || '').localeCompare(String(b.last_routed_at || '')))[0];
    const url = (process.env.MAIL_RELAY_URL || '').replace(/\/+$/, ''), token = process.env.MAIL_RELAY_TOKEN || '';
    const done = async (patch, out) => { Object.assign(lead, patch); await save('network_leads', lead); return out; };
    if (!p) return done({ status: 'no_partner', route_note: 'No active partner for this trade and county yet.' }, { status: 'no_partner', note: 'no partner' });
    if (!url || !token) return done({ status: 'new', route_note: 'Email to partners is not set up yet. Call or email ' + p.business + ' with this lead.' }, { status: 'new', note: 'relay missing' });
    const trade = TRADES[lead.trade] || lead.trade, where = lead.town || lead.county || 'South Jersey';
    const rows = [['Job', lead.job || 'Not given'], ['Urgency', lead.urgency || 'Not given'], ['Town', [lead.town, lead.county ? lead.county + ' County' : ''].filter(Boolean).join(', ')],
      ['Name', lead.name], ['Phone', lead.phone], ['Email', lead.email || 'Not given'], ['Best time to call', lead.best_time || 'Any time']];
    const foot = 'The homeowner agreed to be contacted by one independent local contractor. Reply to this email to report a bad lead or to pause leads. Lead ID ' + lead.id.slice(0, 8) + '.';
    const html = `<div style="font:15px/1.55 Arial,sans-serif;color:#111;max-width:560px"><h2 style="margin:0 0 14px;font:600 22px/1.25 Arial,sans-serif">New ${esc(trade.toLowerCase())} request in ${esc(where)}</h2>
<p>Hi ${esc(first(p.contact))}, this homeowner asked to be contacted by a local ${esc(trade.toLowerCase())} pro. The lead is yours alone. Please call them as soon as you can.</p>
<table style="border-collapse:collapse;width:100%">${rows.map(([k, v]) => `<tr><td style="padding:8px 10px;border-bottom:1px solid #eee;color:#666;width:150px">${esc(k)}</td><td style="padding:8px 10px;border-bottom:1px solid #eee;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>
<p style="margin:22px 0 0;font-size:12px;color:#888">Sent through ${esc((SITES[lead.site] || {}).label || 'the HSW365 Lead Network')}, a referral service run by HSW365 Media LLC. ${esc(foot)}</p></div>`;
    try {
      const r = await fetch(url + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-relay-token': token }, signal: AbortSignal.timeout(45000),
        body: JSON.stringify({ to: p.email, subject: `New ${trade.toLowerCase()} lead: ${where} (${lead.urgency || 'request'})`, html, text: rows.map(r2 => r2.join(': ')).join('\n') + '\n\n' + foot, fromName: 'HSW365 Lead Network' }) });
      if (!r.ok) throw new Error('relay ' + r.status);
    } catch (e) {
      console.log('[leads] partner email failed: ' + e.message);
      return done({ status: 'new', partner_id: p.id, route_note: 'Email to partner failed, try again from the owner page.' }, { status: 'new', note: 'send failed' });
    }
    const now = new Date().toISOString();
    p.last_routed_at = now; p.leads_sent = (p.leads_sent || 0) + 1;
    return done({ status: 'sent', partner_id: p.id, routed_at: now, route_note: 'Emailed to ' + p.business }, { status: 'sent', note: p.business });
  }

  async function network(b, ip, owner) {
    const action = clean(b.action, 20), id = clean(b.id, 40);
    if (action === 'lead') {
      const site = clean(b.site, 60), name = clean(b.name, 80), phone = clean(b.phone, 30), digits = phone.replace(/\D/g, ''), email = clean(b.email, 160).toLowerCase(), county = clean(b.county, 30);
      if (!has(SITES, site)) return [400, { error: 'Unknown site.' }];
      if (clean(b.website, 200)) return [200, { ok: true, first: first(name) }];
      if (!name) return [400, { error: 'Add your name.' }];
      if (digits.length < 10 || digits.length > 11) return [400, { error: 'Add a phone number we can reach you at.' }];
      if (email && !okEmail(email)) return [400, { error: "That email doesn't look right." }];
      if (b.consent !== true) return [400, { error: 'Check the box so a local pro can contact you.' }];
      if (!COUNTIES.includes(county)) return [400, { error: 'Pick your county.' }];
      if (recent('network_leads', 24, r => ip && r.ip === ip) >= 5 || recent('network_leads', 24, r => r.phone.replace(/\D/g, '').slice(-10) === digits.slice(-10)) >= 2 || recent('network_leads', 1) >= 60)
        return [429, { error: 'We already have your request. A local pro will reach out soon.' }];
      const urgency = clean(b.urgency, 30);
      const lead = await add('network_leads', { site, trade: SITES[site].trade, name, phone, email: email || null, town: clean(b.town, 60) || null, county, job: clean(b.job, 1200) || null,
        urgency: URGENCY.includes(urgency) ? urgency : null, best_time: clean(b.best_time, 60) || null, consent: true, status: 'new', partner_id: null, routed_at: null, route_note: null, job_value: null, ip });
      const out = await route(lead);
      return [200, { ok: true, first: first(name), matched: out.status === 'sent' }];
    }
    if (action === 'partner') {
      const business = clean(b.business, 120), contact = clean(b.contact, 80), email = clean(b.email, 160).toLowerCase(), plan = clean(b.plan, 20);
      if (clean(b.website, 200)) return [200, { ok: true }];
      if (!business || !contact) return [400, { error: 'Add your business and your name.' }];
      if (!okEmail(email)) return [400, { error: 'Add a valid email. Leads are sent there.' }];
      const trades = uniq(list(b.trades, 20).filter(t => has(TRADES, t))), counties = uniq(list(b.counties, 30).filter(c => COUNTIES.includes(c)));
      if (!trades.length) return [400, { error: 'Pick at least one trade.' }];
      if (!counties.length) return [400, { error: 'Pick the counties you cover.' }];
      if (b.agree !== true) return [400, { error: 'Check the box to accept the partner terms.' }];
      if (recent('network_partners', 24, r => ip && r.ip === ip) >= 4 || recent('network_partners', 24, r => r.email === email) >= 2) return [429, { error: "We already have your application. We'll be in touch." }];
      await add('network_partners', { business, contact, email, phone: clean(b.phone, 30) || null, trades, counties, plan: PLANS.includes(plan) ? plan : 'per_lead', license: clean(b.license, 80) || null,
        agreed: true, agreed_at: new Date().toISOString(), active: false, last_routed_at: null, leads_sent: 0, notes: clean(b.message, 1000) || null, ip });
      return [200, { ok: true, first: first(contact) }];
    }
    if (!owner) return [401, { error: 'Owner login needed.' }];
    if (action === 'list') return [200, { ok: true, leads: newest('network_leads', 400), partners: newest('network_partners', 300), sites: SITES }];
    if (action === 'partner_update') {
      const p = find('network_partners', id), patch = {};
      if (typeof b.active === 'boolean') patch.active = b.active;
      if (PLANS.includes(clean(b.plan, 20))) patch.plan = clean(b.plan, 20);
      if (typeof b.notes === 'string') patch.notes = clean(b.notes, 1000);
      if (!p || !Object.keys(patch).length) return [400, { error: 'Nothing to change.' }];
      Object.assign(p, patch); await save('network_partners', p); return [200, { ok: true }];
    }
    const lead = find('network_leads', id);
    if (action === 'lead_update') {
      const patch = {};
      if (LEAD_STATUS.includes(clean(b.status, 20))) patch.status = clean(b.status, 20);
      if (b.job_value !== undefined) { const v = b.job_value === null ? NaN : Number(b.job_value); patch.job_value = Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null; }
      if (!lead || !Object.keys(patch).length) return [400, { error: 'Nothing to change.' }];
      Object.assign(lead, patch); await save('network_leads', lead); return [200, { ok: true }];
    }
    if (action === 'route') {
      if (!lead) return [404, { error: 'Lead not found.' }];
      if (lead.status === 'sent') return [400, { error: 'Already sent to a partner.' }];
      return [200, Object.assign({ ok: true }, await route(lead))];
    }
    return [400, { error: 'Unknown action.' }];
  }

  function openSlots() {
    const taken = new Set(db.agency_leads.filter(r => r.slot && r.status !== 'cancelled').map(r => r.slot));
    return allSlots(new Date()).filter(s => !taken.has(s));
  }
  async function funnel(b, ip, owner) {
    const a = String(b.a || ''), id = clean(b.id, 40);
    if (a === 'slots') return [200, { tz: TZ, slots: openSlots() }];
    if (a === 'get') {
      const r = isId(id) && find('agency_leads', id);
      return r ? [200, { first: first(r.name), business: r.business, slot: r.slot, status: r.status, qualified: r.qualified }] : [404, { error: 'Not found.' }];
    }
    if (a === 'book') {
      if (clean(b.website, 200)) return [200, { ok: true, id: crypto.randomUUID(), qualified: false, booked: false }];
      const name = clean(b.name, 80), business = clean(b.business, 120), email = clean(b.email, 160).toLowerCase(), phone = clean(b.phone, 30), trade = clean(b.trade, 40), revenue = clean(b.revenue, 30), consent = b.consent === true;
      if (!name || !business) return [400, { error: 'Add your name and business.' }];
      if (!okEmail(email)) return [400, { error: 'Add a valid email.' }];
      if (!F_TRADES.includes(trade)) return [400, { error: 'Pick your trade.' }];
      if (!REVENUE.includes(revenue)) return [400, { error: 'Pick your yearly revenue.' }];
      if (recent('agency_leads', 24) >= 300 || recent('agency_leads', 24, r => ip && r.ip === ip) >= 6 || recent('agency_leads', 24, r => r.email === email) >= 3)
        return [429, { error: 'We already have your request. Email hsw365media@gmail.com if you need to change it.' }];
      const qualified = trade !== 'Not a contractor' && revenue !== REVENUE[0];
      let slot = null, status = qualified ? 'qualified' : 'nurture';
      if (qualified && b.slot) {
        if (phone.replace(/\D/g, '').length < 10 || !consent) return [400, { error: 'Add your phone number and allow us to call you.' }];
        const want = new Date(String(b.slot));
        if (isNaN(want)) return [400, { error: 'Pick a call time.' }];
        if (!openSlots().includes(want.toISOString())) return [409, { error: 'That time was just taken. Pick another.', taken: true }];
        slot = want.toISOString(); status = 'booked';
      }
      const r = await add('agency_leads', { name, business, email, phone: phone || null, city: clean(b.city, 80) || null, trade, revenue, marketing_spend: clean(b.spend, 60) || null, notes: clean(b.notes, 1000) || null,
        consent, qualified, slot, status, ip, source: clean(b.source, 40) || 'contractors' });
      return [200, { ok: true, id: r.id, qualified, booked: status === 'booked', slot }];
    }
    if (a !== 'list' && a !== 'status') return [400, { error: 'Unknown action.' }];
    if (!owner) return [401, { error: 'Owner login needed.' }];
    if (a === 'list') return [200, { leads: newest('agency_leads', 300) }];
    const r = find('agency_leads', id), st = clean(b.status, 20);
    if (!r || !F_STATUS.includes(st)) return [400, { error: 'Bad request.' }];
    r.status = st; await save('agency_leads', r); return [200, { ok: true }];
  }

  async function signup(b, ip) {
    const name = clean(b.name, 80), business = clean(b.business, 120), email = clean(b.email, 160).toLowerCase(), site = clean(b.site, 200), social = clean(b.social, 200), btype = clean(b.btype, 40), src = clean(b.source, 40);
    if (clean(b.website, 200)) return [200, { ok: true, first: first(name) }];
    const picked = uniq(list(b.services, 30).filter(s => has(SERVICES, s)));
    if (!picked.length) return [400, { error: 'Pick at least one service.' }];
    if (!name || !business) return [400, { error: 'Add your name and business name.' }];
    if (!okEmail(email)) return [400, { error: 'Add a valid email.' }];
    if (b.consent !== true) return [400, { error: 'Check the box so we can send your plan.' }];
    const mine = t => r => String(r.source).startsWith('signup') && t(r);
    if (recent('agency_leads', 24, mine(() => true)) >= 300 || recent('agency_leads', 24, mine(r => ip && r.ip === ip)) >= 6 || recent('agency_leads', 24, mine(r => r.email === email)) >= 3)
      return [429, { error: 'We already have your sign-up. Email hsw365media@gmail.com if you need to change it.' }];
    const notes = ['Signed up for: ' + picked.map(k => SERVICES[k]).join('; '), site && 'Website: ' + site, social && 'Social: ' + social, clean(b.message, 1500)].filter(Boolean).join('\n');
    const r = await add('agency_leads', { name, business, email, phone: clean(b.phone, 30) || null, city: null, trade: TYPES.includes(btype) ? btype : 'Not given', revenue: 'Sign-up', marketing_spend: null, notes,
      consent: true, qualified: true, slot: null, status: 'new', ip, source: src.startsWith('signup') ? src : 'signup' });
    return [200, { ok: true, id: r.id, first: first(name) }];
  }

  const FN = { '/leads/network': network, '/leads/funnel': funnel, '/leads/signup': signup };
  async function handle(path, b, ip, token) {
    if (!has(FN, path)) return [404, { error: 'Not found.' }];
    try { await load(); return await FN[path](b && typeof b === 'object' ? b : {}, clean(ip, 64) || null, ownerOk(token)); }
    catch (e) { console.log('[leads] ' + (e && e.message)); return [500, { error: 'Something went wrong. Try again in a minute, or email hsw365media@gmail.com.' }]; }
  }
  return { handle, load, store: { load, save, add, find, recent, newest } };
};
