/* CaptureItLive on the free HSW365 helper: profiles, classes, bookings, community, messages, live rooms, gifts and pay.
 * Accounts and queries come from appdb.js. Students pay instructors directly and the instructor confirms it; the $99 instructor
 * plan and coin packs are paid to HSW365 and confirmed on the owner's payments page (payments.js).
 */
'use strict';
const crypto = require('crypto');
const makeAppDb = require('./appdb');
const { bad, sha } = makeAppDb;
const OWNER = 'owner', DAY = 864e5, SUB_CENTS = 800, PLAN_CENTS = 9900, CASHOUT_MIN = 2000;
const GIFTS = { lotus: 10, namaste: 50, sun: 100, gem: 500, crown: 1000, galaxy: 5000 }; // coins; must match src/lib/gifts.ts
const PACKS = { p5: [500, 5], p10: [1000, 10], p25: [2600, 25], p50: [5300, 50], p100: [11000, 100] };
const METHODS = { stripe: 'pay_stripe', cashapp: 'pay_cashapp', venmo: 'pay_venmo', paypal: 'pay_paypal', zelle: 'pay_zelle' };
const PAY = Object.values(METHODS).concat('pay_stripe_sub');
const CARD = ['id', 'role', 'full_name', 'avatar_url', 'headline', 'created_at'];
const OPEN = CARD.concat('bio', 'location', 'specialties', 'experience_level', 'website', 'instagram', 'energy_points', 'updated_at');
const EDIT = ['full_name', 'headline', 'bio', 'location', 'website', 'instagram', 'specialties'].concat(PAY);
const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n), now = () => new Date().toISOString();
const later = t => Date.parse(t) > Date.now(), plus = (from, days) => new Date(from + days * DAY).toISOString();
const pick = (r, cols) => { const o = {}; cols.forEach(c => { o[c] = r[c] === undefined ? null : r[c]; }); return o; };
const link = v => { v = s(v, 300); return !v || /^https?:\/\/[^\s]+$/i.test(v) ? v || null : 'https://' + v.replace(/^[a-z]+:\/*/i, ''); };

module.exports = function makeCapture({ store, secret, ownerOk, notify = () => {} }) {
  const P = 'yogo_profiles', C = 'yogo_classes', R = 'yogo_class_rsvps', PO = 'yogo_posts', L = 'yogo_post_likes', CM = 'yogo_post_comments', F = 'yogo_follows',
    SU = 'yogo_subscriptions', CP = 'yogo_class_payments', M = 'yogo_messages', CV = 'yogo_conversation_members', G = 'yogo_gifts', OUT = 'yogo_payouts', CR = 'yogo_change_requests', ORD = 'orders', INV = 'invites';
  const all = t => store.all(t), get = (t, id) => store.find(t, id), sum = (a, k) => a.reduce((t, x) => t + x[k], 0);
  const need = me => { const p = me && get(P, me.id); if (!p) throw bad('Sign in first.', 401); return p; };
  const adm = me => !!me && (me.admin || !!(get(P, me.id) || {}).co_owner);
  const teaches = me => adm(me) || (!!me && later((get(P, me.id) || {}).instructor_until));
  const current = x => !!x && x.active && (!x.paid_until || later(x.paid_until));
  const subOf = (student, instructor) => all(SU).find(x => x.student_id === student && x.instructor_id === instructor);
  const member = me => teaches(me) || (!!me && all(SU).some(x => x.student_id === me.id && current(x)));
  const booked = (c, me) => !!me && all(R).some(r => r.class_id === c.id && r.student_id === me.id);
  const seats = c => all(R).filter(r => r.class_id === c.id).length;
  const isLive = c => !!c.live_key && Date.now() - c.live_at < 6 * 36e5;
  const allowed = (c, me) => !!me && (c.instructor_id === me.id || adm(me) || (booked(c, me) && (c.price_cents > 0 || current(subOf(me.id, c.instructor_id)))));
  const inRoom = (id, me) => !!me && all(CV).some(x => x.conversation_id === id && x.profile_id === me.id);
  const twice = (t, test, m) => { if (all(t).some(test)) throw bad(m, 409); };
  const crowd = (t, col, me, hours, max) => { if (all(t).filter(x => x[col] === me.id && Date.parse(x.created_at) > Date.now() - hours * 36e5).length >= max) throw bad('You are going fast. Take a short break and try again.', 429); };

  const rules = {
    [P]: {
      see: (p, me) => {
        if (me && me.id === p.id) return Object.assign(pick(p, OPEN.concat(PAY)), { instructor_until: p.instructor_until || null });
        if (p.role === 'instructor') return pick(p, me ? OPEN.concat(PAY) : OPEN); // how to pay an instructor shows once signed in
        return me || all(PO).some(x => x.author_id === p.id) || all(CM).some(x => x.author_id === p.id) ? pick(p, me ? OPEN : CARD) : null;
      },
      update: (p, me) => me.id === p.id && EDIT,
      fix: patch => Object.keys(patch).forEach(k => {
        const v = patch[k];
        if (k === 'specialties') patch[k] = (Array.isArray(v) ? v : []).filter(x => typeof x === 'string').slice(0, 12).map(x => s(x, 40));
        else if (k === 'website') patch[k] = link(v);
        else if (k === 'pay_stripe' || k === 'pay_stripe_sub') { patch[k] = s(v, 200) || null; if (patch[k] && !/^https:\/\/(buy|donate)\.stripe\.com\/[A-Za-z0-9_]+$/.test(patch[k])) throw bad('Paste your Stripe payment link. It starts with https://buy.stripe.com/'); }
        else if (k.startsWith('pay_')) patch[k] = s(v, 120) || null;
        else { patch[k] = s(v, k === 'bio' ? 1500 : 120); if (k === 'full_name' && patch[k].length < 2) throw bad('Enter your full name.'); }
      })
    },
    [C]: {
      fk: { [P]: 'instructor_id' },
      see: (c, me) => { const o = Object.assign({}, c); delete o.live_key; delete o.live_at; if (!allowed(c, me)) o.meeting_link = null; return o; },
      insert: (v, me) => {
        need(me); if (!teaches(me)) throw bad('Activate your instructor plan to host classes.', 402); crowd(C, 'instructor_id', me, 24, 40);
        const title = s(v.title, 120), cap = Math.round(Number(v.capacity)), min = Math.round(Number(v.duration_minutes)), price = Math.round(Number(v.price_cents) || 0), at = Date.parse(v.start_time);
        if (!title) throw bad('Give your class a title.'); if (!(cap >= 10 && cap <= 1000)) throw bad('Classes hold 10 students or more.'); if (!(min >= 5 && min <= 480)) throw bad('Set how many minutes the class runs.');
        if (!(price >= 0 && price <= 100000)) throw bad('Check the class price.'); if (!at || at < Date.now() - DAY || at > Date.now() + 730 * DAY) throw bad('Pick a date and time that is coming up.');
        return { instructor_id: me.id, title, description: s(v.description, 3000), style: s(v.style, 40) || null, level: ['all-levels', 'beginner', 'intermediate', 'advanced'].includes(v.level) ? v.level : 'all-levels', session_type: v.session_type === 'in-person' ? 'in-person' : 'virtual', location: s(v.location, 200) || null, meeting_link: link(v.meeting_link), start_time: new Date(at).toISOString(), duration_minutes: min, capacity: cap, price_cents: price };
      }
    },
    [R]: {
      fk: { [C]: 'class_id' },
      see: (r, me) => me && (r.student_id === me.id || (get(C, r.class_id) || {}).instructor_id === me.id || adm(me)) ? r : { class_id: r.class_id }, // others only add to the seat count
      insert: (v, me) => {
        need(me); const c = get(C, v.class_id); if (!c) throw bad('Class not found.', 404); twice(R, r => r.class_id === c.id && r.student_id === me.id, 'You are already booked.');
        if (c.price_cents > 0) throw bad('Pay your instructor to book this class.', 402); if (!adm(me) && !current(subOf(me.id, c.instructor_id))) throw bad('Subscribe to this instructor to join.', 402);
        if (seats(c) >= c.capacity) throw bad('This class is full.', 409); return { class_id: c.id, student_id: me.id };
      },
      remove: (r, me) => r.student_id === me.id
    },
    [PO]: {
      fk: { [P]: 'author_id' }, see: p => p,
      insert: (v, me) => { need(me); if (!member(me)) throw bad('Members only.', 402); crowd(PO, 'author_id', me, 1, 20); const t = s(v.content, 3000); if (!t) throw bad('Write something first.'); return { author_id: me.id, content: t, image_url: null, energy_tag: s(v.energy_tag, 30) || null }; },
      remove: (p, me) => me.admin || p.author_id === me.id
    },
    [L]: {
      see: (l, me) => me && l.user_id === me.id ? l : { post_id: l.post_id },
      insert: (v, me) => { need(me); if (!member(me)) throw bad('Members only.', 402); if (!get(PO, v.post_id)) throw bad('Post not found.', 404); twice(L, l => l.post_id === v.post_id && l.user_id === me.id, 'Already liked.'); return { post_id: v.post_id, user_id: me.id }; },
      remove: (l, me) => l.user_id === me.id
    },
    [CM]: {
      fk: { [P]: 'author_id' }, see: c => c,
      insert: (v, me) => { need(me); if (!member(me)) throw bad('Members only.', 402); crowd(CM, 'author_id', me, 1, 60); const t = s(v.content, 1500); if (!t || !get(PO, v.post_id)) throw bad('Write something first.'); return { post_id: v.post_id, author_id: me.id, content: t }; },
      remove: (c, me) => me.admin || c.author_id === me.id
    },
    [F]: {
      fk: { [P]: 'following_id' }, see: (f, me) => me && (f.follower_id === me.id || f.following_id === me.id) ? f : null,
      insert: (v, me) => { need(me); if (v.following_id === me.id || !get(P, v.following_id)) throw bad('Person not found.', 404); twice(F, f => f.follower_id === me.id && f.following_id === v.following_id, 'Already following.'); return { follower_id: me.id, following_id: v.following_id }; },
      remove: (f, me) => f.follower_id === me.id
    },
    [SU]: { fk: { [P]: ['student_id', 'instructor_id'] }, see: (x, me) => me && (x.student_id === me.id || x.instructor_id === me.id) ? x : null },
    [CP]: { fk: { [P]: ['student_id', 'instructor_id'], [C]: 'class_id' }, see: (x, me) => me && (x.student_id === me.id || x.instructor_id === me.id) ? x : null },
    [G]: { fk: { [P]: 'sender_id' }, see: (g, me) => me && (g.instructor_id === me.id || adm(me)) ? g : Object.assign({}, g, { instructor_cents: null }) },
    [OUT]: { see: (x, me) => me && x.instructor_id === me.id ? x : null },
    [CV]: { fk: { [P]: 'profile_id' }, see: (x, me) => inRoom(x.conversation_id, me) ? x : null },
    [M]: {
      see: (m, me) => inRoom(m.conversation_id, me) ? m : null,
      insert: (v, me) => { need(me); if (!inRoom(v.conversation_id, me)) throw bad('Not allowed', 403); if (!member(me)) throw bad('Members only.', 402); crowd(M, 'sender_id', me, 1, 200); const t = s(v.content, 3000); if (!t) throw bad('Write something first.'); return { conversation_id: v.conversation_id, sender_id: me.id, content: t }; }
    },
    [CR]: {
      see: (r, me) => adm(me) ? r : null,
      insert: (v, me) => { if (!adm(me)) throw bad('Owners only.', 403); const t = s(v.details, 2000); if (t.length < 3) throw bad('Tell me a little more.'); return { user_id: me.id, kind: ['add', 'change', 'remove'].includes(v.kind) ? v.kind : 'change', page: s(v.page, 60), details: t, status: 'open', reply: null }; }
    }
  };

  const mine = (id, me) => { need(me); const c = get(C, id); if (!c) throw bad('Class not found.', 404); if (c.instructor_id !== me.id) throw bad('Only the instructor can do that.', 403); return c; };
  const book = async (c, student) => { if (!all(R).some(r => r.class_id === c.id && r.student_id === student)) await store.add(R, { class_id: c.id, student_id: student }); };
  function wallet(p) {
    const got = sum(all(G).filter(g => g.instructor_id === p.id), 'instructor_cents'), outs = all(OUT).filter(x => x.instructor_id === p.id), coins = st => sum(all(ORD).filter(o => o.user_id === p.id && o.kind === 'coins' && o.status === st), 'coins');
    return { coins: coins('approved') - sum(all(G).filter(g => g.sender_id === p.id), 'coins'), pending_coins: coins('pending'), earned_cents: got - sum(outs.filter(x => x.status !== 'rejected'), 'amount_cents'), lifetime_earned_cents: got, payout_pending: outs.some(x => x.status === 'pending') };
  }
  const ref = v => { v = s(v, 80); if (v.length < 2) throw bad('Add your name or $cashtag so we can match your payment.'); return v; };
  const paidTo = (title, text) => notify('website', title, text, 'https://hsw365.github.io/HSW365MEDIA/promo/payments.html');

  const rpcs = {
    yogo_pay_status: (a, me) => {
      const p = me && get(P, me.id); if (!p) return null; const subs = all(SU).filter(x => x.student_id === p.id && current(x));
      return { member: member(me), member_until: subs.map(x => x.paid_until).filter(Boolean).sort().pop() || null, pending: all(CP).some(x => x.student_id === p.id && x.kind === 'subscription' && x.status === 'reported'), instructor: teaches(me), instructor_until: p.instructor_until || null, instructor_pending: all(ORD).some(o => o.user_id === p.id && o.kind === 'instructor' && o.status === 'pending') };
    },
    yogo_instructor_claim: async (a, me) => {
      const p = need(me), r = ref(a.p_ref), old = all(ORD).filter(o => o.user_id === p.id && o.kind === 'instructor');
      if (old.some(o => o.status === 'pending')) throw bad('We already have your payment and are confirming it.', 409);
      const before = p.instructor_until || null; p.role = 'instructor';
      // opens for 3 days while the payment is checked, unless an earlier one never came
      if (!old.some(o => o.status === 'rejected')) p.instructor_until = plus(Math.max(Date.now(), Date.parse(before) || 0), 3);
      await store.save(P, p); await store.add(ORD, { user_id: p.id, kind: 'instructor', coins: 0, amount_cents: PLAN_CENTS, method: a.p_method === 'zelle' ? 'zelle' : 'cashapp', ref: r, status: 'pending', before });
      paidTo('PAYMENT SENT - $99 CaptureItLive', p.full_name + ' says they paid for the instructor plan (' + r + '). Check it came in, then confirm it on your payments page.');
    },
    yogo_coins_claim: async (a, me) => {
      const p = need(me), k = Object.prototype.hasOwnProperty.call(PACKS, a.p_pack) && PACKS[a.p_pack], r = ref(a.p_ref); if (!k) throw bad('Pick a coin pack.');
      if (all(ORD).filter(o => o.user_id === p.id && o.status === 'pending').length >= 5) throw bad('We are still confirming your earlier payments.', 429);
      await store.add(ORD, { user_id: p.id, kind: 'coins', coins: k[0], amount_cents: k[1] * 100, method: a.p_method === 'zelle' ? 'zelle' : 'cashapp', ref: r, status: 'pending' });
      paidTo('PAYMENT SENT - $' + k[1] + ' CaptureItLive coins', p.full_name + ' says they paid (' + r + '). Check it came in, then confirm it on your payments page.');
    },
    yogo_wallet: (a, me) => wallet(need(me)),
    yogo_send_gift: async (a, me) => {
      const p = need(me), c = get(C, a.p_class), coins = Object.prototype.hasOwnProperty.call(GIFTS, a.p_gift) && GIFTS[a.p_gift], t = Date.now(), at = c && Date.parse(c.start_time);
      if (!c || !coins || c.instructor_id !== a.p_instructor) throw bad('That gift is not available.'); if (c.instructor_id === p.id) throw bad('You can\'t gift yourself.');
      if (!isLive(c) && (t < at - 9e5 || t > at + (c.duration_minutes + 30) * 6e4)) throw bad('Gifting opens 15 minutes before class starts.');
      if (wallet(p).coins < coins) throw bad('Not enough coins.', 402);
      await store.add(G, { class_id: c.id, sender_id: p.id, instructor_id: c.instructor_id, gift: a.p_gift, coins, instructor_cents: (get(P, c.instructor_id) || {}).co_owner ? coins : Math.floor(coins * 0.7) });
    },
    yogo_payout_request: async (a, me) => {
      const p = need(me), w = wallet(p), col = a.p_method !== 'stripe' && Object.prototype.hasOwnProperty.call(METHODS, a.p_method) && METHODS[a.p_method];
      if (w.payout_pending) throw bad('Your last cash out is still on the way.', 409); if (!col || !p[col]) throw bad('Add a payout method to your profile first.'); if (w.earned_cents < CASHOUT_MIN) throw bad('You can cash out at $20.');
      await store.add(OUT, { instructor_id: p.id, full_name: p.full_name, amount_cents: w.earned_cents, method: a.p_method, handle: p[col], status: 'pending', decided_at: null });
      notify('website', 'CASH OUT REQUEST - CaptureItLive', p.full_name + ' asked for $' + (w.earned_cents / 100).toFixed(2) + ' by ' + a.p_method + '.', 'https://hsw365.github.io/captureitlive/#/admin/payouts');
    },
    yogo_admin_payouts: (a, me) => {
      if (!adm(me)) throw bad('Owner only.', 403); const m = x => Date.parse(x.created_at) > Date.now() - 30 * DAY, g = all(G).filter(m), outs = all(OUT);
      return { pending: outs.filter(x => x.status === 'pending'), recent: outs.filter(x => x.status !== 'pending').slice(-20).reverse(), gift_coins_30d: sum(g, 'coins'), instructor_cents_30d: sum(g, 'instructor_cents'), coin_sales_cents_30d: sum(all(ORD).filter(o => o.kind === 'coins' && o.status === 'approved' && m(o)), 'amount_cents'), owed_cents: sum(all(G), 'instructor_cents') - sum(outs.filter(x => x.status === 'paid'), 'amount_cents') };
    },
    yogo_admin_payout_decide: async (a, me) => { if (!adm(me)) throw bad('Owner only.', 403); const x = get(OUT, a.p_id); if (!x || x.status !== 'pending') throw bad('Already handled.', 409); x.status = a.p_paid === true ? 'paid' : 'rejected'; x.decided_at = now(); await store.save(OUT, x); },
    yogo_class_pay_report: async (a, me) => {
      const p = need(me), i = get(P, a.p_instructor), c = a.p_class ? get(C, a.p_class) : null, r = ref(a.p_ref), kind = a.p_kind, n = Math.round(Number(a.p_amount_cents));
      if (!i || i.role !== 'instructor' || i.id === p.id || (a.p_class && (!c || c.instructor_id !== i.id))) throw bad('Instructor not found.', 404);
      if (!Object.prototype.hasOwnProperty.call(METHODS, a.p_method) || !i[kind === 'subscription' && a.p_method === 'stripe' ? 'pay_stripe_sub' : METHODS[a.p_method]]) throw bad('That instructor does not take that payment type.');
      if (!(kind === 'subscription' ? n === SUB_CENTS : kind === 'class' ? c && c.price_cents > 0 && n === c.price_cents : kind === 'tip' && n >= 100 && n <= 999900)) throw bad('Check the amount and try again.');
      if (kind === 'class' && (booked(c, me) || seats(c) >= c.capacity)) throw bad(booked(c, me) ? 'You are already booked.' : 'This class is full.', 409);
      const id = c && kind !== 'subscription' ? c.id : null;
      if (kind !== 'tip') twice(CP, x => x.student_id === p.id && x.instructor_id === i.id && x.kind === kind && x.class_id === id && x.status === 'reported', 'Your payment is already waiting to be confirmed.');
      crowd(CP, 'student_id', me, 1, 20); await store.add(CP, { class_id: id, student_id: p.id, instructor_id: i.id, kind, amount_cents: n, method: a.p_method, reference: r, status: 'reported' });
    },
    yogo_class_pay_decide: async (a, me) => {
      need(me); const x = get(CP, a.p_id); if (!x || x.instructor_id !== me.id) throw bad('Payment not found.', 404); if (x.status !== 'reported') throw bad('Already handled.', 409);
      x.status = a.p_confirm === true ? 'confirmed' : 'rejected'; x.decided_at = now(); await store.save(CP, x); if (x.status === 'rejected') return;
      if (x.kind === 'class') { const c = get(C, x.class_id); if (c) await book(c, x.student_id); }
      if (x.kind === 'subscription') {
        const o = subOf(x.student_id, me.id), base = current(o) && o.paid_until ? Date.parse(o.paid_until) : Date.now(), v = { method: x.method, active: true, paid_until: x.method === 'stripe' ? null : plus(base, 31) };
        if (o) { Object.assign(o, v); await store.save(SU, o); } else await store.add(SU, Object.assign({ student_id: x.student_id, instructor_id: me.id }, v));
      }
    },
    yogo_sub_remove: async (a, me) => { need(me); const x = subOf(a.p_student, me.id); if (x) { x.active = false; await store.save(SU, x); } },
    yogo_owner_book: async (a, me) => { need(me); if (!adm(me)) throw bad('Owner only.', 403); const c = get(C, a.p_class); if (!c) throw bad('Class not found.', 404); await book(c, me.id); },
    yogo_live_now: () => all(C).filter(isLive).map(c => c.id),
    yogo_live_join: (a, me) => { const c = get(C, a.p_class); if (!c) throw bad('Class not found.', 404); const ok = allowed(c, me), live = isLive(c); return { live, allowed: ok, key: live && ok ? c.live_key : null }; },
    yogo_live_set: async (a, me) => {
      const c = mine(a.p_class, me); if (a.p_live === true && !teaches(me)) throw bad('Activate your instructor plan to go live.', 402);
      if (a.p_live === true) { if (!isLive(c)) c.live_key = 'cil' + crypto.randomBytes(12).toString('hex'); c.live_at = Date.now(); } else c.live_key = null;
      await store.save(C, c); return { live: !!c.live_key, key: c.live_key };
    },
    yogo_start_conversation: async (a, me) => {
      const p = need(me); if (!member(me)) throw bad('Messages are for members.', 402); if (a.p_other === p.id || !get(P, a.p_other)) throw bad('Person not found.', 404);
      const rooms = all(CV).filter(x => x.profile_id === p.id).map(x => x.conversation_id), f = all(CV).find(x => x.profile_id === a.p_other && rooms.includes(x.conversation_id)); if (f) return f.conversation_id;
      crowd(CV, 'started_by', me, 24, 60); const id = crypto.randomUUID(); await store.add(CV, { conversation_id: id, profile_id: p.id, started_by: p.id }); await store.add(CV, { conversation_id: id, profile_id: a.p_other }); return id;
    },
    // The owner makes a one-time code for a person's email; that person signs up and enters it once.
    yogo_co_owner_invite: async (a, me) => {
      if (!me || !me.admin) throw bad('Owner only.', 403); const email = s(a.p_email, 200).toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter their email.');
      const code = crypto.randomBytes(5).toString('hex').toUpperCase(), old = all(INV).find(x => x.email === email), v = { email, code: sha(code), exp: Date.now() + 14 * DAY, used: false };
      if (old) { Object.assign(old, v); await store.save(INV, old); } else await store.add(INV, v); return { code };
    },
    yogo_co_owner_status: (a, me) => { const p = me && get(P, me.id); return { active: !!(p && p.co_owner), invited: !!p && !p.co_owner && all(INV).some(x => x.email === me.email && !x.used && x.exp > Date.now()) }; },
    yogo_co_owner_claim: async (a, me, x) => {
      const p = need(me); x.limit('co' + p.id, 8, 36e5); const i = all(INV).find(v => v.email === me.email && !v.used && v.exp > Date.now() && v.code === sha(s(a.p_code, 40).toUpperCase()));
      if (!i) return { ok: false, error: 'That code didn\'t work.' }; i.used = true; p.co_owner = true; await store.save(INV, i); await store.save(P, p); return { ok: true };
    }
  };

  const blank = { headline: null, bio: null, location: null, avatar_url: null, specialties: [], experience_level: null, website: null, instagram: null, energy_points: 0, instructor_until: null };
  const app = makeAppDb({
    base: '/capture', store, secret, ownerOk, rules, rpcs,
    owner: { id: OWNER, email: 'hsw365media@gmail.com', emails: ['hsw365media@gmail.com', 'hoodstarent365@gmail.com'], create: () => store.add(P, Object.assign({ id: OWNER, role: 'instructor', full_name: 'HSW365' }, blank)) },
    onSignup: m => { const name = s(m.full_name, 80); if (name.length < 2) throw bad('Enter your full name.'); const role = m.role === 'instructor' ? 'instructor' : 'student'; return async u => { await store.add(P, Object.assign({ id: u.id, role, full_name: name }, blank)); notify('website', 'NEW CAPTUREITLIVE MEMBER', name + ' joined as ' + role + '.', 'https://hsw365.github.io/captureitlive/'); }; }
  });

  const row = o => { const p = get(P, o.user_id) || {}, u = get('users', o.user_id) || {}; return { id: 'yogo:' + o.id, app: 'yogo', handle: 'CaptureItLive ' + (o.kind === 'coins' ? o.coins + ' coins' : 'instructor plan') + ' - ' + (p.full_name || ''), email: u.email, method: o.method, reference: o.ref, amount_cents: o.amount_cents, created_at: o.created_at, status: o.status }; };
  const source = {
    list: async () => { await store.load(); return all(ORD).map(row); },
    decide: async (id, yes) => {
      await store.load(); const o = get(ORD, id); if (!o) return [404, { error: 'Payment not found.' }]; if (o.status !== 'pending') return [409, { error: 'That payment was already handled. Refresh to see it.' }];
      o.status = yes ? 'approved' : 'rejected'; o.decided_at = now();
      if (o.kind === 'instructor') { const p = get(P, o.user_id); if (p) { p.instructor_until = yes ? plus(Math.max(Date.parse(o.created_at), Date.parse(o.before) || 0), 30) : o.before; await store.save(P, p); } }
      await store.save(ORD, o); return [200, { payment: row(o) }];
    }
  };
  return { handle: app.handle, source };
};
module.exports.TABLES = ['users', 'files', 'orders', 'invites', 'yogo_profiles', 'yogo_classes', 'yogo_class_rsvps', 'yogo_posts', 'yogo_post_likes', 'yogo_post_comments', 'yogo_follows', 'yogo_subscriptions', 'yogo_class_payments', 'yogo_messages', 'yogo_conversation_members', 'yogo_gifts', 'yogo_payouts', 'yogo_change_requests'];
