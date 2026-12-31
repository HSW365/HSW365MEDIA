/* HOODSTAR365 TV & Radio placement orders. POST /tvradio {artist_name, email, phone, link, notes, placements: [ids]} -> {order_id, total}
 * Prices are set here, not by the page. The owner's PIN token makes an order free. Orders show on the payments page. */
'use strict';
const crypto = require('crypto');
const T = 'orders';
const RATES = { radio30: ['Radio Play, 30-Day Rotation', 99], video: ['Music Video Feature', 100], mixtape: ['Mixtape Series Slot', 40], podcast: ['Respect Da Game Placement', 60], interview: ['Artist Interview', 100],
  ad30: ['Radio Ad, 30 Days', 99], ad60: ['Radio Ad, 60 Days', 179], ad90: ['Radio Ad, 90 Days', 249], ad180: ['Radio Ad, 180 Days', 449] };
const line = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

module.exports = function makeTvradio({ store, ownerOk, notify = () => {} }) {
  async function handle(b, ip, token) {
    await store.load(); b = b && typeof b === 'object' ? b : {};
    const no = (s, error) => [s, { error }], name = line(b.artist_name, 100), email = line(b.email, 160).toLowerCase(), phone = line(b.phone, 30), link = line(b.link, 400);
    const ids = [...new Set(Array.isArray(b.placements) ? b.placements.map(String) : [])].filter(i => Object.prototype.hasOwnProperty.call(RATES, i));
    if (!name) return no(400, 'Add your artist name.');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return no(400, 'Check your email address.');
    if (!email && phone.replace(/\D/g, '').length < 10) return no(400, 'Add an email or phone so we can reach you.');
    if (!ids.length) return no(400, 'Pick at least one placement first.');
    if (link && !/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(link)) return no(400, 'Check your link.');
    const vip = ownerOk(String(token || '')) === true;
    if (!vip && (store.recent(T, 1, o => o.ip === ip) >= 6 || store.recent(T, 1) >= 60)) return no(429, 'Too many orders right now. Try again in an hour.');
    const total = vip ? 0 : ids.reduce((s, i) => s + RATES[i][1], 0), what = ids.map(i => RATES[i][0]).join(' + ');
    const o = await store.add(T, { order_id: 'HSW-' + crypto.randomBytes(4).toString('hex').toUpperCase(), artist_name: name, email, phone, link, notes: line(b.notes, 800), placements: ids, what, total, status: vip ? 'approved' : 'pending', decided_at: vip ? new Date().toISOString() : null, ip });
    if (!vip) notify('website', 'NEW ORDER - TV & Radio', [name + ' ordered ' + what + ', $' + total + '. Order ' + o.order_id + '.', 'Reach them: ' + [email, phone].filter(Boolean).join(', '), link && 'Link: ' + link, o.notes && 'Notes: ' + o.notes].filter(Boolean).join('\n'), 'https://hsw365.github.io/HSW365MEDIA/promo/payments.html');
    return [200, { order_id: o.order_id, total }];
  }
  const row = o => ({ id: 'tvradio:' + o.id, app: 'tvradio', handle: o.artist_name, email: o.email || o.phone, method: 'Cash App, Zelle or PayPal', reference: [o.order_id, o.what, o.email && o.phone, o.link, o.notes].filter(Boolean).join(' · '), amount_cents: o.total * 100, created_at: o.created_at, status: o.status, decided_at: o.decided_at });
  const source = {
    list: async () => { await store.load(); return store.all(T).map(row); },
    decide: async (id, yes) => {
      await store.load(); const o = store.find(T, id); if (!o) return [404, { error: 'Payment not found.' }]; if (o.status !== 'pending') return [409, { error: 'That payment was already handled. Refresh to see it.' }];
      o.status = yes ? 'approved' : 'rejected'; o.decided_at = new Date().toISOString(); await store.save(T, o); return [200, { payment: row(o) }];
    }
  };
  return { handle, source };
};
