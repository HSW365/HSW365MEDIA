/* NIL365 on the free HSW365 helper: rules for profiles, deals, applications, agreements, highlights and memberships.
 * Accounts, queries and files come from appdb.js. Payments are confirmed on the owner's payments page (payments.js).
 */
'use strict';
const crypto = require('crypto');
const makeAppDb = require('./appdb');
const { bad, sha } = makeAppDb;
const SITE = 'https://hsw365.github.io/NIL365/', OWNER = 'owner', DAY = 864e5, PRICE = { talent: 9, brand: 49 };
const ROLES = ['athlete', 'student', 'creator', 'brand'], TALENT = ['athlete', 'student', 'creator'];
const TEXT = ['full_name', 'school', 'level', 'sport', 'position', 'state', 'city', 'guardian_name', 'guardian_email', 'instagram', 'tiktok', 'youtube', 'x_handle', 'bio', 'company', 'website', 'industry', 'budget_range', 'terms_signed_name', 'terms_version'];
const EDIT = ['full_name', 'school', 'level', 'sport', 'position', 'state', 'city', 'instagram', 'tiktok', 'youtube', 'x_handle', 'bio', 'company', 'website', 'industry', 'budget_range', 'grad_year', 'followers', 'niches', 'recruit_visible'];
const PUBLIC = ['id', 'role', 'full_name', 'school', 'level', 'sport', 'position', 'grad_year', 'state', 'bio', 'instagram', 'tiktok', 'youtube', 'x_handle', 'followers', 'is_verified', 'recruit_visible', 'created_at'];
const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n), now = () => new Date().toISOString(), norm = v => s(v, 200).toLowerCase().replace(/\s+/g, ' ');
const int = v => { const n = parseInt(v, 10); return isFinite(n) ? n : null; };
const pick = (r, cols) => { const o = {}; cols.forEach(c => { o[c] = r[c] === undefined ? null : r[c]; }); return o; };

module.exports = function makeNil({ store, secret, kv, ownerOk, notify = () => {}, mail, otherBytes = async () => 0 }) {
  const P = 'nil_profiles', D = 'nil_deals', A = 'nil_applications', G = 'nil_agreements', H = 'nil_highlights';
  const get = (t, id) => store.find(t, id), all = t => store.all(t);
  const member = p => !!p && (p.id === OWNER || Date.parse(p.paid_until) > Date.now());
  const need = me => { const p = me && get(P, me.id); if (!p) throw bad('Sign in first.', 401); return p; };
  const secretCols = p => { const o = Object.assign({}, p); delete o.claim; return o; };
  function clean(k, v) {
    if (k === 'grad_year') { v = int(v); return v && v > 1950 && v < 2100 ? v : null; }
    if (k === 'followers') return Math.min(1e9, Math.max(0, int(v) || 0));
    if (k === 'niches') return (Array.isArray(v) ? v : []).filter(x => typeof x === 'string').slice(0, 16).map(x => x.slice(0, 40));
    if (k === 'recruit_visible') return v === true;
    v = s(v, k === 'bio' ? 600 : 120); return k === 'state' ? v.toUpperCase().slice(0, 2) : v;
  }

  const rules = {
    [P]: {
      many: { [H]: 'athlete_id' },
      see: (p, me) => {
        if (me && (me.admin || me.id === p.id)) return secretCols(p);
        // a brand sees contact and guardian details only for people who applied to its deals
        if (me && all(A).some(a => a.applicant_id === p.id && (get(D, a.deal_id) || {}).brand_id === me.id)) return secretCols(p);
        if (p.role === 'brand') return me ? pick(p, ['id', 'role', 'full_name', 'company', 'website', 'industry', 'is_verified']) : null;
        return p.recruit_visible ? pick(p, PUBLIC) : null;
      },
      update: (p, me) => (me.admin || me.id === p.id) && EDIT,
      fix: patch => { Object.keys(patch).forEach(k => { patch[k] = clean(k, patch[k]); }); if ('full_name' in patch && patch.full_name.length < 2) throw bad('Enter your full name.'); }
    },
    [D]: {
      fk: { [P]: 'brand_id' },
      see: (d, me) => me && (d.status === 'open' || d.brand_id === me.id || me.admin || all(A).some(a => a.deal_id === d.id && a.applicant_id === me.id)) ? d : null,
      insert: (v, me) => {
        const p = need(me); if (!me.admin && (p.role !== 'brand' || !member(p))) throw bad('Activate your brand membership to post deals.', 402);
        const roles = (Array.isArray(v.eligible_roles) ? v.eligible_roles : []).filter(r => TALENT.includes(r)), title = s(v.title, 90), comp = s(v.compensation, 60), desc = s(v.description, 2000);
        if (!title || !comp || !desc) throw bad('Title, compensation and description are required.'); if (!roles.length) throw bad('Pick who can apply.');
        if (all(D).filter(d => d.brand_id === me.id).length >= 200) throw bad('You have reached the deal limit.');
        return { brand_id: me.id, title, category: s(v.category, 40) || 'Other', compensation: comp, description: desc, deliverables: s(v.deliverables, 1200), eligible_roles: roles, min_followers: Math.max(0, int(v.min_followers) || 0), state: s(v.state, 2).toUpperCase() || null, deadline: /^\d{4}-\d\d-\d\d$/.test(v.deadline || '') ? v.deadline : null, status: 'open' };
      },
      update: (d, me) => (me.admin || d.brand_id === me.id) && ['status'],
      fix: patch => { if ('status' in patch && !['open', 'closed'].includes(patch.status)) throw bad('Unknown status.'); }
    },
    [A]: {
      fk: { [D]: 'deal_id', [P]: 'applicant_id' },
      see: (a, me) => me && (a.applicant_id === me.id || me.admin || (get(D, a.deal_id) || {}).brand_id === me.id) ? a : null,
      insert: (v, me) => {
        const p = need(me), d = get(D, v.deal_id); if (!TALENT.includes(p.role) || !member(p)) throw bad('Activate your membership to apply.', 402);
        if (!d || d.status !== 'open' || (d.deadline && Date.now() > Date.parse(d.deadline) + 2 * DAY)) throw bad('This deal is closed.'); if (!d.eligible_roles.includes(p.role)) throw bad('This deal is not open to your account type.');
        if (all(A).some(a => a.deal_id === d.id && a.applicant_id === me.id)) throw bad('You already applied to this deal.', 409);
        return { deal_id: d.id, applicant_id: me.id, pitch: s(v.pitch, 800), status: 'pending' };
      },
      update: (a, me) => (me.admin || (get(D, a.deal_id) || {}).brand_id === me.id) && ['status'],
      fix: patch => { if ('status' in patch && !['accepted', 'rejected'].includes(patch.status)) throw bad('Unknown status.'); }
    },
    [G]: {
      see: (g, me) => me && (g.brand_id === me.id || g.talent_id === me.id || me.admin) ? g : null,
      insert: (v, me) => {
        const a = get(A, v.application_id), d = a && get(D, a.deal_id), t = a && get(P, a.applicant_id);
        if (!d || !t || d.brand_id !== me.id) throw bad('Not allowed', 403); if (a.status !== 'accepted') throw bad('Accept the applicant first.');
        if (all(G).some(g => g.application_id === a.id && g.status !== 'void')) throw bad('There is already an agreement for this applicant.', 409);
        const body = s(v.body, 20000), terms = v.terms && typeof v.terms === 'object' ? v.terms : {}; if (body.length < 100) throw bad('The agreement text is missing.');
        const keep = {}; ['deal_id', 'deal_title', 'category', 'compensation', 'deliverables', 'brand_name', 'brand_email', 'talent_name', 'talent_email', 'talent_school', 'guardian_name', 'guardian_email'].forEach(k => { keep[k] = terms[k] == null ? null : s(terms[k], 1200); });
        return { application_id: a.id, deal_id: d.id, brand_id: me.id, talent_id: t.id, terms: keep, body, doc_hash: sha(body), status: 'awaiting_brand', requires_guardian: !!t.is_minor, guardian_name: t.is_minor ? t.guardian_name : null, guardian_email: t.is_minor ? t.guardian_email : null, guardian_token: t.is_minor ? crypto.randomBytes(24).toString('hex') : null };
      }
    },
    [H]: {
      fk: { [P]: 'athlete_id' },
      see: (h, me) => (me && (me.admin || h.athlete_id === me.id)) || (get(P, h.athlete_id) || {}).recruit_visible ? h : null,
      insert: (v, me) => {
        const p = need(me), mine = x => { x = String(x || ''); return all('files').some(f => f.path === x && f.owner === me.id) ? x : null; };
        if (v.athlete_id !== me.id || p.role === 'brand') throw bad('Not allowed', 403); const vp = mine(v.video_path); if (!vp) throw bad('The clip did not upload. Try again.');
        if (all(H).filter(h => h.athlete_id === me.id).length >= 40) throw bad('Your page is full. Remove an older clip first.');
        const num = x => x == null || !isFinite(x) ? null : Math.round(Number(x) * 10) / 10;
        return { athlete_id: me.id, title: s(v.title, 80) || 'Highlight', video_path: vp, thumb_path: mine(v.thumb_path), clip_start: num(v.clip_start), clip_end: num(v.clip_end), duration: num(v.duration), score: num(v.score) };
      },
      remove: (h, me) => me.admin || h.athlete_id === me.id
    }
  };

  /* ---------- signatures and membership ---------- */
  function sig(a) { const name = s(a.p_name, 80), img = String(a.p_image || ''); if (name.length < 2) throw bad('Type your full legal name.'); if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 90000) throw bad('Draw your signature again.'); return [name, img]; }
  async function put(g, who, name, img, next) { g[who + '_sig_name'] = name; g[who + '_sig_image'] = img; g[who + '_signed_at'] = now(); g.status = next; if (next === 'executed') g.executed_at = now(); await store.save(G, g); return { ok: true, status: next }; }
  const byToken = t => all(G).find(g => g.guardian_token && g.guardian_token === String(t || ''));
  const status = p => ({ member: member(p), pending: !!(p.claim && p.claim.status === 'pending'), paid_until: p.paid_until || null, plan: p.role === 'brand' ? 'brand' : 'talent' });
  const grant = p => { p.paid_until = new Date(Math.max(Date.now(), Date.parse(p.paid_until) || 0) + 30 * DAY).toISOString(); };
  const rpcs = {
    nil_stats: () => ({ talent: all(P).filter(p => p.role !== 'brand').length, brands: all(P).filter(p => p.role === 'brand' && p.id !== OWNER).length, deals: all(D).filter(d => d.status === 'open').length }),
    nil_pay_status: (a, me) => { const p = me && get(P, me.id); return p ? status(p) : null; },
    nil_pay_claim: async (a, me) => {
      const p = need(me); if (p.id === OWNER || (p.claim && p.claim.status === 'pending')) return status(p);
      const plan = p.role === 'brand' ? 'brand' : 'talent', method = ['zelle', 'card'].includes(a.p_method) ? a.p_method : 'cashapp';
      const again = !!(p.claim && p.claim.status === 'rejected'); // a payment that never came: access waits for the owner this time
      p.claim = { status: 'pending', plan, method, amount: PRICE[plan], at: now(), before: p.paid_until || null, held: again }; if (!again) grant(p);
      await store.save(P, p); notify('website', 'PAYMENT SENT - $' + PRICE[plan] + ' NIL365', p.email + ' says they paid by ' + method + '. Check it came in, then confirm it on your payments page.', 'https://hsw365.github.io/HSW365MEDIA/promo/payments.html');
      return status(p);
    },
    nil_sign_agreement: async (a, me) => {
      const g = get(G, a.p_id), [name, img] = sig(a); if (!g || !me) throw bad('Agreement not found', 404);
      if (g.status === 'awaiting_brand' && g.brand_id === me.id) return put(g, 'brand', name, img, 'awaiting_talent');
      if (g.status === 'awaiting_talent' && g.talent_id === me.id) return put(g, 'talent', name, img, g.requires_guardian ? 'awaiting_guardian' : 'executed');
      throw bad('It is not your turn to sign.', 403);
    },
    nil_void_agreement: async (a, me) => { const g = get(G, a.p_id); if (!g || !me || !(g.brand_id === me.id || me.admin)) throw bad('Not allowed', 403); if (g.status === 'executed') throw bad('A signed agreement cannot be voided here.'); g.status = 'void'; await store.save(G, g); return { ok: true }; },
    nil_agreement_for_guardian: (a, me, x) => { x.limit('g' + x.ip, 60, 9e5); const g = byToken(a.p_token); if (!g) return null; const o = pick(g, ['status', 'body', 'doc_hash', 'brand_sig_name', 'brand_sig_image', 'brand_signed_at', 'talent_sig_name', 'talent_sig_image', 'talent_signed_at', 'guardian_sig_name', 'guardian_sig_image', 'guardian_signed_at']); o.brand_name = g.terms.brand_name; o.talent_name = g.terms.talent_name; return o; },
    nil_guardian_sign: async (a, me, x) => { x.limit('g' + x.ip, 60, 9e5); const g = byToken(a.p_token), [name, img] = sig(a); if (!g || g.status !== 'awaiting_guardian') throw bad('This agreement is not waiting on a guardian signature.'); if (norm(name) === norm(g.terms.talent_name)) throw bad('A parent or guardian must sign with their own name.'); return put(g, 'guardian', name, img, 'executed'); }
  };

  const app = makeAppDb({
    base: '/nil', store, secret, kv, ownerOk, mail, rules, rpcs,
    owner: { id: OWNER, email: 'hsw365media@gmail.com', emails: ['hsw365media@gmail.com', 'hoodstarent365@gmail.com'], create: () => store.add(P, { id: OWNER, email: 'hsw365media@gmail.com', role: 'brand', full_name: 'HSW365 Media', company: 'HSW365 Media', is_verified: true, recruit_visible: false }) },
    reset: { subject: 'Set a new NIL365 password', link: c => SITE + '?code=' + c + '#/reset' },
    files: { prefix: 'nilfile:', types: /^(video\/(mp4|webm|quicktime)|image\/jpeg)$/, max: 3 * 1024 * 1024, perUser: 6 * 1024 * 1024, budget: 14 * 1024 * 1024, otherBytes, tooBig: 'Clips can be up to 3 MB for now. Pick a shorter clip length.' },
    onSignup: (m, email) => {
      if (!ROLES.includes(m.role)) throw bad('Pick who you are.'); const name = s(m.full_name, 81); if (name.length < 2 || name.length > 80) throw bad('Enter your full name.');
      if (norm(m.terms_signed_name) !== norm(name)) throw bad('Type your full name to sign the terms.');
      if (m.is_minor && (!m.guardian_name || !/^\S+@\S+\.\S+$/.test(m.guardian_email || '') || !m.guardian_consent)) throw bad('Members under 18 need a parent or guardian name, email and consent.');
      const p = { email, role: m.role, is_minor: !!m.is_minor, guardian_consent: !!m.guardian_consent, is_verified: false, recruit_visible: false, paid_until: null, claim: null, terms_signed_at: now() };
      TEXT.concat('grad_year', 'followers', 'niches').forEach(k => { if (m[k] != null && m[k] !== '') p[k] = clean(k, m[k]); });
      return async u => { await store.add(P, Object.assign({ id: u.id }, p)); notify('website', 'NEW NIL365 MEMBER', name + ' joined as ' + m.role + '.', SITE); };
    }
  });

  // Shown and decided on the owner's payments page (payments.js).
  const row = p => ({ id: 'nil:' + p.id, app: 'nil', handle: 'NIL365 ' + p.claim.plan + ' - ' + p.full_name, email: p.email, method: p.claim.method, reference: p.full_name, amount_cents: p.claim.amount * 100, created_at: p.claim.at, status: p.claim.status });
  const source = {
    list: async () => { await store.load(); return all(P).filter(p => p.claim).map(row); },
    decide: async (id, yes) => {
      await store.load(); const p = get(P, id); if (!p || !p.claim) return [404, { error: 'Payment not found.' }];
      if (p.claim.status !== 'pending') return [409, { error: 'That payment was already handled. Refresh to see it.' }];
      if (yes) { if (p.claim.held) grant(p); p.claim.status = 'approved'; } else { p.paid_until = p.claim.before; p.claim.status = 'rejected'; }
      p.claim.decided_at = now(); await store.save(P, p); return [200, { payment: row(p) }];
    }
  };
  return { handle: app.handle, bytes: app.bytes, source };
};
module.exports.TABLES = ['users', 'files', 'nil_profiles', 'nil_deals', 'nil_applications', 'nil_agreements', 'nil_highlights'];
