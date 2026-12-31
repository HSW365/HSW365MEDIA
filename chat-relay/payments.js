/* Owner payments page (promo/payments.html) on the free HSW365 helper. POST /payments {a: list | decide}, owner PIN needed.
 * Shows every payment a customer says they sent (Sales Desk invoices and QUEENEE orders), so the owner can confirm it after checking
 * that the money arrived. */
'use strict';
const C = 'sales_clients', Q = 'queenee_orders';
module.exports = function makePayments({ store, ownerOk, onClientPaid, onOrderPaid = async () => {}, sources = {} }) {
  const fromClient = c => ({ id: 'sales:' + c.id, app: 'sales', handle: c.business, email: c.email, method: String(c.pay_method || '').toLowerCase().replace(' ', ''), reference: [c.invoice_no, c.pay_ref].filter(Boolean).join(' '), amount_cents: c.amount_cents, created_at: c.pay_claimed_at || c.paid_at, status: c.paid_at ? 'approved' : c.pay_rejected_at ? 'rejected' : 'pending', decided_at: c.paid_at || c.pay_rejected_at || null });
  const DONE = ['paid', 'in_progress', 'delivered'];
  const fromOrder = o => ({ id: 'queenee:' + o.id, app: 'queenee', handle: o.project_name, email: o.email, method: o.pay_method, reference: o.id, amount_cents: Math.round(o.amount_due * 100), created_at: o.updated_at || o.created_at, status: DONE.includes(o.status) ? 'approved' : o.status !== 'payment_reported' ? 'rejected' : 'pending', decided_at: o.decided_at || null });
  const list = () => store.all(C).filter(c => !c.test && (c.pay_claimed_at || c.paid_at || c.pay_rejected_at)).map(fromClient)
    .concat(store.all(Q).filter(o => !o.comp && o.pay_method && (o.status === 'payment_reported' || DONE.includes(o.status) || o.decided_at)).map(fromOrder))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 200);
  async function decide(b) {
    const [app, id] = String(b.id || '').split(':'), now = new Date().toISOString(), yes = b.approve === true, gone = [409, { error: 'That payment was already handled. Refresh to see it.' }];
    if (app === 'sales') {
      const c = store.find(C, id); if (!c) return [404, { error: 'Payment not found.' }];
      if (c.paid_at || !c.pay_claimed_at) return gone;
      if (yes) await onClientPaid(c);
      else { c.pay_claimed_at = null; c.pay_rejected_at = now; c.updated_at = now; await store.save(C, c); } // the client can send it again from their page
      return [200, { payment: fromClient(c) }];
    }
    if (Object.prototype.hasOwnProperty.call(sources, app)) return sources[app].decide(id, yes);
    if (app === 'queenee') {
      const o = store.find(Q, id); if (!o) return [404, { error: 'Payment not found.' }];
      if (o.status !== 'payment_reported') return gone;
      o.status = yes ? 'paid' : 'checkout_started'; // rejected: the customer can still pay and report it again
      o.decided_at = now; o.updated_at = now; await store.save(Q, o);
      if (yes) await onOrderPaid(o);
      return [200, { payment: fromOrder(o) }];
    }
    return [404, { error: 'Payment not found.' }];
  }
  async function handle(b, token) {
    if (ownerOk(token) !== true) return [401, { error: 'Owner PIN required. Sign in with your owner PIN.' }];
    try { await store.load(); b = b && typeof b === 'object' ? b : {}; if (b.a === 'list') { let all = list(); for (const k of Object.keys(sources)) all = all.concat(await sources[k].list()); return [200, { payments: all.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at))).slice(0, 200) }]; }
      return b.a === 'decide' ? await decide(b) : [400, { error: 'Unknown action' }]; }
    catch (e) { console.log('[payments] ' + e.message); return [500, { error: 'That did not go through. Refresh and check before trying again.' }]; }
  }
  return { handle };
};
