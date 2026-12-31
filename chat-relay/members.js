/* Truth Be Told memberships and question counts (repo truth-be-told). POST /members {a, email, day, ...} from its server only: header
 * x-relay-token must equal env MEMBERS_KEY. a: status | consume | grant {plan, days, credits}. Same replies as the old hosted "tbt-quota".
 * A question uses the day's allowance first, then extra questions. Paid plans run out at plan_until. */
'use strict';
const crypto = require('crypto');
const CAPS = { free: [3, 30], standard: [20, 600], plus: [40, 1200], premium: [80, 2400], face: [150, 4500], unlimited: [null, null] };
module.exports = function makeMembers({ store }) {
  const T = 'tbt';
  const ok = t => { const w = Buffer.from(process.env.MEMBERS_KEY || ''), g = Buffer.from(String(t || '')); return w.length > 0 && w.length === g.length && crypto.timingSafeEqual(w, g); };
  function view(m) {
    const plan = m.plan !== 'free' && m.plan_until && Date.parse(m.plan_until) > Date.now() ? m.plan : 'free', [d, mo] = CAPS[plan];
    return { plan, planUntil: plan === 'free' ? null : m.plan_until, dailyCap: d, monthlyCap: mo, usedToday: m.used_day, usedMonth: m.used_month, leftToday: d == null ? null : Math.max(0, Math.min(d - m.used_day, mo - m.used_month)), credits: m.credits };
  }
  async function run(b) {
    const email = String(b.email || '').trim().toLowerCase().slice(0, 160);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return [400, { error: 'email required' }];
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), month = day.slice(0, 7);
    let m = store.all(T).find(x => x.email === email), fresh = !m;
    if (fresh) m = { email, plan: 'free', plan_until: null, credits: 0, day, month, used_day: 0, used_month: 0 };
    if (m.month !== month) { m.month = month; m.used_month = 0; }
    if (m.day !== day) { m.day = day; m.used_day = 0; }
    const keep = async () => { if (fresh) { fresh = false; await store.add(T, m); } else { m.updated_at = new Date().toISOString(); await store.save(T, m); } };
    if (b.a === 'status') return [200, view(m)];
    if (b.a === 'consume') {
      const v = view(m);
      if (v.leftToday === null || v.leftToday > 0) { m.used_day++; m.used_month++; await keep(); return [200, { ...view(m), ok: true }]; }
      if (m.credits > 0) { m.credits--; await keep(); return [200, { ...view(m), ok: true, usedCredit: true }]; }
      return [200, { ...v, ok: false, reason: m.used_month >= v.monthlyCap ? 'month' : 'day' }];
    }
    if (b.a === 'grant') {
      const days = Math.max(0, Math.min(400, parseInt(b.days, 10) || 0)), credits = Math.max(0, Math.min(10000, parseInt(b.credits, 10) || 0));
      if (b.plan && !Object.prototype.hasOwnProperty.call(CAPS, b.plan)) return [400, { error: 'Unknown plan' }];
      if (b.plan === 'free') { m.plan = 'free'; m.plan_until = null; }
      else if (b.plan) { const from = m.plan === b.plan ? Math.max(Date.now(), Date.parse(m.plan_until) || 0) : Date.now(); m.plan = b.plan; m.plan_until = new Date(from + (days || 30) * 864e5).toISOString(); } // renewing early adds on
      m.credits += credits; await keep();
      return [200, { ...view(m), ok: true }];
    }
    return [400, { error: 'Unknown action' }];
  }
  async function handle(b, token) {
    if (!ok(token)) return [401, { error: 'unauthorized' }];
    try { await store.load(); return await run(b && typeof b === 'object' ? b : {}); }
    catch (e) { console.log('[members] ' + e.message); return [500, { error: 'Try again.' }]; }
  }
  return { handle };
};
