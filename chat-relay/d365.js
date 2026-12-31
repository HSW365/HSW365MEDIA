/* DISPUTE365 (repo DISPUTE365) on the free HSW365 helper: accounts, plans, paid letters and the round tracker. POST /d365 {a, token, ...}
 *   signup | signin {email, password}   -> {token, email}      signout | status | forgot {email} | reset {code, password}
 *   pay_claim {method, ref, plan}       access starts right away; the owner confirms or rejects it on the payments page
 *   letters {profile, items}            nothing sent here is stored        rounds | rounds_add {rows} | rounds_update {id, status}
 * Passwords are kept as scrypt hashes, session tokens as sha256. A valid owner PIN token gets every letter free. */
'use strict';
const crypto = require('crypto');
const PRICE = { basic: 9.99, pro: 14.99 }, DAY = 864e5, SITE = 'https://hsw365.github.io/DISPUTE365/';

/* ---------- letter engine (unchanged from supabase/functions/d365-letters) ---------- */
const BUREAUS = {
  experian: ["Experian", "P.O. Box 4500", "Allen, TX 75013"],
  transunion: ["TransUnion Consumer Solutions", "P.O. Box 2000", "Chester, PA 19016-2000"],
  equifax: ["Equifax Information Services LLC", "P.O. Box 740256", "Atlanta, GA 30374-0256"],
};
const BASIC = ["bureau", "obsolete", "inquiry"];
const PRO = ["furnisher", "validation", "goodwill", "paydelete", "mov", "cfpb"];

const REASONS = {
  notmine: "This account does not belong to me. I never opened it and never authorized anyone to open it in my name.",
  balance: "The balance reported is inaccurate and does not reflect what is actually owed.",
  late: "The late payment(s) reported on this account are inaccurate. The payment history does not match my records.",
  status: "The account status is reported inaccurately. The account has been paid or closed and is not reported that way.",
  duplicate: "This debt is reported more than once on my file, which overstates my obligations and damages my credit unfairly.",
  dates: "The dates reported on this account, including the date of first delinquency, are inaccurate.",
  incomplete: "The information reported is incomplete and cannot be verified as accurate. Reporting unverifiable information violates the FCRA.",
  ownership: "This account was transferred or sold and is still reported as owed to the original creditor, which misstates who holds the debt.",
};

const s = (v, n = 160) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const today = () => new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
const money = (v) => { const n = Number(String(v).replace(/[^\d.]/g, "")); return n ? "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ""; };

function sender(p) {
  return [p.name, p.addr1, p.addr2, [p.city, p.state].filter(Boolean).join(", ") + (p.zip ? " " + p.zip : ""), p.phone, p.email].filter((x) => x && x.trim()).join("\n");
}
function idLines(p) {
  const l           = [];
  if (p.dob) l.push("Date of birth: " + p.dob);
  if (p.ssn4) l.push("SSN (last four): XXX-XX-" + p.ssn4);
  return l.join("\n");
}
function acct(i) {
  return [`Creditor / furnisher: ${i.creditor}`, i.mask ? `Account number: ${i.mask}` : "", i.balance ? `Reported balance: ${money(i.balance)}` : ""].filter(Boolean).join("\n");
}
function close(p, enc) {
  return `Sincerely,\n\n\n${p.name}\n\nEnclosures:\n${enc.map((e) => "- " + e).join("\n")}`;
}
const ID_ENC = ["Copy of government-issued photo ID", "Copy of a utility bill or bank statement showing my current address"];

function build(letter, i, p) {
  const b = BUREAUS[i.bureau] ?? null;
  const reason = REASONS[i.reason] ?? REASONS.incomplete;
  const to = (lines) => lines.filter(Boolean).join("\n");
  const custom = i.address ? i.address.split(/\n|,\s*(?=\d|P\.?O)/).map((x) => x.trim()).filter(Boolean) : [i.creditor, "[Mailing address from your credit report]"];
  if (!b && ["bureau", "obsolete", "inquiry", "mov"].includes(letter)) throw new Error(`Pick a bureau for ${i.creditor}.`);

  switch (letter) {
    case "bureau":
      return { title: `Dispute — ${i.creditor} — ${b [0]}`, to: to(b), subject: "Request for reinvestigation under FCRA Section 611 (15 U.S.C. § 1681i)",
        body: `I am writing to dispute the following information in my credit file. I have identified the item below and the reason it is inaccurate.\n\n${acct(i)}\n\nReason for dispute: ${reason}${i.notes ? "\n\nAdditional detail: " + s(i.notes, 600) : ""}\n\nUnder Section 611 of the Fair Credit Reporting Act, you are required to conduct a reasonable reinvestigation of this information within 30 days of receiving this letter and to forward all relevant information I have provided to the furnisher. If the information cannot be verified as accurate and complete, it must be promptly deleted or corrected under 15 U.S.C. § 1681i(a)(5)(A).\n\nPlease send me written results of your reinvestigation and an updated copy of my credit report. If the item is verified, I request a description of the procedure used to determine its accuracy, including the name, address and telephone number of the furnisher contacted, as provided by 15 U.S.C. § 1681i(a)(6)(B)(iii) and § 1681i(a)(7).`,
        enc: ID_ENC };
    case "obsolete":
      return { title: `Obsolete item — ${i.creditor} — ${b [0]}`, to: to(b), subject: "Removal of obsolete information under FCRA Section 605 (15 U.S.C. § 1681c)",
        body: `The following account is being reported beyond the time allowed by federal law.\n\n${acct(i)}${i.dofd ? `\nDate of first delinquency: ${s(i.dofd, 30)}` : ""}\n\nSection 605(a) of the Fair Credit Reporting Act prohibits reporting accounts placed for collection, charged off, or other adverse items that antedate the report by more than seven years. Under Section 605(c), that seven-year period runs from 180 days after the date of first delinquency.\n\nThis item has passed that limit. Please delete it from my file within 30 days and send me written confirmation along with an updated copy of my credit report.`,
        enc: ID_ENC };
    case "inquiry":
      return { title: `Unauthorized inquiry — ${i.creditor} — ${b [0]}`, to: to(b), subject: "Dispute of unauthorized hard inquiry — FCRA Sections 604 and 611",
        body: `My credit report shows a hard inquiry I did not authorize.\n\nInquiring company: ${i.creditor}${i.dofd ? `\nDate of inquiry: ${s(i.dofd, 30)}` : ""}\n\nI did not apply for credit with this company and did not give it permission to access my report. Section 604 of the Fair Credit Reporting Act (15 U.S.C. § 1681b) allows a consumer report to be furnished only for a permissible purpose. Please reinvestigate under Section 611. If ${i.creditor} cannot show a permissible purpose and my written authorization, remove this inquiry and send me an updated copy of my report.`,
        enc: ID_ENC };
    case "mov":
      return { title: `Method of verification — ${i.creditor} — ${b [0]}`, to: to(b), subject: "Request for method of verification — FCRA Section 611(a)(7)",
        body: `I previously disputed the item below. Your response stated it was verified, but I have not received a description of how that verification was done.\n\n${acct(i)}\n\nUnder 15 U.S.C. § 1681i(a)(7), I am entitled to a description of the procedure used to determine the accuracy and completeness of this information, including the business name, address and telephone number of any furnisher you contacted, within 15 days of this request.\n\nA response that only confirms data matched the furnisher's file is not a reasonable reinvestigation. If you cannot document a reasonable reinvestigation, delete the item and send me an updated report.`,
        enc: [...ID_ENC, "Copy of your previous reinvestigation results"] };
    case "furnisher":
      return { title: `Direct dispute — ${i.creditor}`, to: to(custom), subject: "Direct dispute under FCRA Section 623(a)(8) and 12 C.F.R. § 1022.43",
        body: `I am disputing information your company is reporting about me to the consumer reporting agencies.\n\n${acct(i)}\n\nReason for dispute: ${reason}${i.notes ? "\n\nAdditional detail: " + s(i.notes, 600) : ""}\n\nUnder Section 623(a)(8) of the Fair Credit Reporting Act (15 U.S.C. § 1681s-2(a)(8)) and Regulation V, 12 C.F.R. § 1022.43, you must investigate this dispute, review all relevant information I have provided, and report the results to me within 30 days. If the information is inaccurate or cannot be verified, you must notify every consumer reporting agency you reported it to and have it corrected or deleted.\n\nUntil this dispute is resolved, any further reporting of this account must note that it is disputed by the consumer, as required by 15 U.S.C. § 1681s-2(a)(3).`,
        enc: ID_ENC };
    case "validation":
      return { title: `Debt validation — ${i.creditor}`, to: to(custom), subject: "Request for validation of debt — FDCPA Section 809 (15 U.S.C. § 1692g)",
        body: `I am responding to your attempt to collect the following debt. I dispute it and request validation.\n\n${acct(i)}\n\nUnder the Fair Debt Collection Practices Act and Regulation F (12 C.F.R. § 1006.34 and § 1006.38), please provide:\n\n1. The name of the original creditor and the account number with that creditor.\n2. An itemization of the amount claimed, including interest, fees and payments since the itemization date.\n3. Documentation showing your company owns this debt or is authorized to collect it.\n4. A copy of any signed agreement that created the obligation.\n\nIf I sent this request within your validation period, you must stop collection until you mail me this verification. If you report this account to any credit bureau, Section 807(8) of the FDCPA (15 U.S.C. § 1692e(8)) requires you to report it as disputed. If you cannot validate the debt, delete it from all credit reports you have furnished.\n\nThis letter is not an acknowledgment that I owe this debt.`,
        enc: ["Copy of your collection notice, if available"] };
    case "goodwill":
      return { title: `Goodwill request — ${i.creditor}`, to: to(custom), subject: "Goodwill adjustment request",
        body: `I am writing about my account with ${i.creditor}${i.mask ? ", account number " + i.mask : ""}. I value this account and want to ask for your help with one thing.\n\nMy credit report shows a late payment on this account. ${i.notes ? s(i.notes, 600) + " " : ""}It was out of character for me, and I have worked to keep the account in good standing since.\n\nAs a gesture of goodwill, I respectfully ask that you remove the late payment notation from the reports you send to Experian, TransUnion and Equifax. I understand you are not obligated to do this, and I appreciate you considering it.\n\nThank you for your time.`,
        enc: [] };
    case "paydelete": {
      const amt = money(i.amount);
      return { title: `Settlement offer — ${i.creditor}`, to: to(custom), subject: "Offer to resolve account in exchange for deletion",
        body: `I am writing about the following account, which your company is reporting to the credit bureaus.\n\n${acct(i)}\n\nI am prepared to pay ${amt || "[amount]"} to resolve this account in full. In exchange, your company agrees to request deletion of this tradeline from Experian, TransUnion and Equifax within 30 days of receiving payment.\n\nThis offer depends on your written agreement to these terms on your company letterhead before any payment is made. Payment will be sent within 10 days of receiving that signed agreement.\n\nThis letter is not an acknowledgment that I owe this debt, and it does not restart any statute of limitations.`,
        enc: [] };
    }
    case "cfpb":
      return { title: `CFPB complaint — ${i.creditor}`, to: "Consumer Financial Protection Bureau\nSubmit online at consumerfinance.gov/complaint", subject: `Complaint against ${i.creditor}${b ? " and " + b[0] : ""}`,
        body: `What happened:\nI disputed inaccurate information reported by ${i.creditor}${b ? " on my " + b[0] + " report" : ""}.\n\n${acct(i)}\n\nReason the information is wrong: ${reason}${i.notes ? "\n" + s(i.notes, 600) : ""}\n\nThe company did not correct or delete the information, and did not provide a description of a reasonable investigation. This is required under the Fair Credit Reporting Act, 15 U.S.C. § 1681i and § 1681s-2.\n\nWhat I want:\nCorrection or deletion of the inaccurate item, an updated report, and a written explanation of how my dispute was investigated.`,
        enc: ["Copies of my dispute letters and certified mail receipts", "Any responses I received"] };
  }
  throw new Error("Unknown letter type.");
}


function writeLetters(b, plan, owner) {
  const raw = b.profile || {}, p = {};
  for (const k of ['name', 'addr1', 'addr2', 'city', 'state', 'zip', 'phone', 'email', 'dob']) p[k] = s(raw[k], 120);
  p.ssn4 = String(raw.ssn4 || '').replace(/\D/g, '').slice(-4);
  if (!p.name || !p.addr1 || !p.city || !p.state || !p.zip) throw bad('Add your full name and mailing address first.');
  const items = Array.isArray(b.items) ? b.items.slice(0, owner ? 500 : 60) : [];
  if (!items.length) throw bad('Select at least one item.');
  const letters = [];
  for (const r of items) {
    const i = {};
    for (const k of ['letter', 'creditor', 'mask', 'bureau', 'reason', 'amount', 'dofd', 'balance']) i[k] = s(r && r[k], 120);
    i.address = s(r && r.address, 240); i.notes = s(r && r.notes, 600);
    if (!i.creditor) continue;
    if (!BASIC.includes(i.letter) && !PRO.includes(i.letter)) throw bad('Unknown letter type.');
    if (PRO.includes(i.letter) && plan !== 'pro') throw bad('pro', 402);
    let d; try { d = build(i.letter, i, p); } catch (e) { throw bad(e.message); }
    const head = sender(p) + '\n' + idLines(p) + '\n\n' + today() + '\n\n' + d.to + '\n\nRe: ' + d.subject;
    letters.push({ title: d.title, letter: i.letter, bureau: i.bureau, creditor: i.creditor, mask: i.mask, text: head + '\n\nTo whom it may concern,\n\n' + d.body + '\n\n' + (d.enc.length ? close(p, d.enc) : 'Sincerely,\n\n\n' + p.name) });
  }
  return letters;
}

/* ---------- accounts ---------- */
const bad = (m, status) => Object.assign(new Error(m), { user: true, status: status || 400 });
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 32, (e, k) => e ? no(e) : ok(k)));
const hash = async pw => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + (await scrypt(pw, salt)).toString('hex'); };
const matches = async (pw, h) => { const [a, b] = String(h || '').split(':'); const k = await scrypt(pw, Buffer.from(a || '00', 'hex')); const w = Buffer.from(b || '', 'hex'); return w.length === k.length && crypto.timingSafeEqual(w, k); };
const STATUSES = ['sent', 'deleted', 'updated', 'verified', 'no_response'];

module.exports = function makeD365({ store, ownerOk, notify = () => {}, mail = async () => ({ ok: false }) }) {
  const M = 'members', R = 'rounds', now = () => new Date().toISOString(), hits = new Map();
  function limit(key, max, ms) { const t = Date.now(), a = (hits.get(key) || []).filter(x => t - x < ms); if (hits.size > 5000) hits.clear(); a.push(t); hits.set(key, a); if (a.length > max) throw bad('Too many tries. Wait a few minutes and try again.', 429); }
  const byEmail = e => store.all(M).find(m => m.email === e);
  const creds = b => { const email = s(b.email, 160).toLowerCase(), pw = String(b.password || ''); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email.'); if (pw.length < 8 || pw.length > 200) throw bad('Password needs 8+ characters.'); return [email, pw]; };
  async function session(m) { const t = crypto.randomBytes(32).toString('hex'); m.sessions = (m.sessions || []).filter(x => x.exp > Date.now()).slice(-9).concat({ h: sha(t), exp: Date.now() + 60 * DAY }); await store.save(M, m); return { ok: true, token: t, email: m.email }; }
  const who = b => { if (!b.token) return null; const h = sha(b.token); return store.all(M).find(m => (m.sessions || []).some(x => x.h === h && x.exp > Date.now())) || null; };
  const active = m => !!m && !!m.plan && Date.parse(m.paid_until) > Date.now();
  const view = m => ({ active: active(m), plan: m.plan || null, paid_until: m.paid_until || null, pending: !!(m.claim && m.claim.status === 'pending'), card_billing: false });

  async function run(b, ip, ownerTok) {
    const a = String(b.a || ''), owner = ownerTok ? ownerOk(ownerTok) === true : false;
    if (a === 'signup') {
      limit('s' + ip, 8, 36e5); const [email, pw] = creds(b);
      if (byEmail(email)) throw bad('That email already has an account. Tap Sign in.', 409);
      if (store.recent(M, 1) > 100) throw bad('Too many sign-ups right now. Try again soon.', 429);
      const h = await hash(pw); if (byEmail(email)) throw bad('That email already has an account. Tap Sign in.', 409);
      return [201, await session(await store.add(M, { email, pw: h, plan: null, paid_until: null, claim: null, sessions: [] }))];
    }
    if (a === 'signin') {
      limit('i' + ip, 20, 9e5); const [email, pw] = creds(b); limit('e' + email, 10, 9e5);
      const m = byEmail(email); if (!(await matches(pw, m ? m.pw : '00:00')) || !m) throw bad('Wrong email or password.', 401);
      return [200, await session(m)];
    }
    if (a === 'forgot') {
      limit('f' + ip, 6, 36e5); const m = byEmail(s(b.email, 160).toLowerCase());
      if (m) { limit('fe' + m.email, 3, 36e5); const code = crypto.randomBytes(24).toString('hex'); m.reset = { h: sha(code), exp: Date.now() + 36e5 }; await store.save(M, m);
        mail(m.email, 'Set a new DISPUTE365 password', '<p>Tap the link to set a new password. It works for one hour.</p><p><a href="' + SITE + '#reset=' + code + '">Set my new password</a></p><p>If you did not ask for this, ignore this email.</p>').then(r => r.ok || console.log('[d365] reset email not sent: ' + r.why)).catch(() => {}); }
      return [200, { ok: true }];
    }
    if (a === 'reset') {
      limit('r' + ip, 10, 36e5); const h = sha(b.code || ''), m = store.all(M).find(x => x.reset && x.reset.h === h && x.reset.exp > Date.now()), pw = String(b.password || '');
      if (!m) throw bad('That link has expired. Ask for a new one.'); if (pw.length < 8 || pw.length > 200) throw bad('Password needs 8+ characters.');
      m.pw = await hash(pw); m.reset = null; m.sessions = []; return [200, await session(m)];
    }
    const m = who(b);
    if (a === 'letters') {
      if (!owner && !m) throw bad('Sign in to generate letters.', 401);
      if (!owner && !active(m)) throw bad('subscribe', 402);
      if (!owner) limit('l' + m.id, 60, 36e5);
      const plan = owner ? 'pro' : m.plan; return [200, { plan, owner, letters: writeLetters(b, plan, owner) }];
    }
    if (!m) throw bad('Sign in again.', 401);
    if (a === 'signout') { const h = sha(b.token); m.sessions = m.sessions.filter(x => x.h !== h); await store.save(M, m); return [200, { ok: true }]; }
    if (a === 'status') return [200, view(m)];
    if (a === 'pay_claim') {
      const plan = b.plan === 'basic' ? 'basic' : 'pro', method = b.method === 'zelle' ? 'zelle' : 'cashapp', ref = s(b.ref, 80);
      if (ref.length < 2) throw bad(method === 'cashapp' ? 'Add your $cashtag so we can match your payment.' : 'Add the name on your Zelle account.');
      if (m.claim && m.claim.status === 'pending') throw bad('Your last payment is already being confirmed.');
      const again = !!(m.claim && m.claim.status === 'rejected'); // a payment that never came: access waits for the owner this time
      m.claim = { id: crypto.randomBytes(6).toString('hex'), status: 'pending', plan, method, ref, amount: PRICE[plan], at: now(), before: { plan: m.plan, paid_until: m.paid_until }, held: again };
      if (!again) grant(m);
      m.updated_at = now(); await store.save(M, m);
      notify('website', 'PAYMENT SENT - $' + PRICE[plan] + ' DISPUTE365', m.email + ' says they paid by ' + method + ' (' + ref + '). Check it came in, then confirm it on your payments page.', 'https://hsw365.github.io/HSW365MEDIA/promo/payments.html');
      return [200, view(m)];
    }
    if (a === 'rounds') return [200, { rows: store.all(R).filter(r => r.member === m.id).sort((x, y) => String(y.sent_on).localeCompare(x.sent_on)).slice(0, 300) }];
    if (!active(m) || m.plan !== 'pro') throw bad('The round tracker is part of Pro.', 402);
    if (a === 'rounds_add') {
      const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 60), ny = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      if (store.all(R).filter(r => r.member === m.id).length + rows.length > 1000) throw bad('Your tracker is full.');
      for (const r of rows) if (r && s(r.creditor)) await store.add(R, { member: m.id, creditor: s(r.creditor, 120), account_mask: s(r.account_mask, 60) || null, bureau: s(r.bureau, 40) || 'creditor', letter_type: s(r.letter_type, 30), round_no: 1, status: 'sent', sent_on: ny(Date.now()), due_on: ny(Date.now() + 30 * DAY) });
      return [200, { ok: true }];
    }
    if (a === 'rounds_update') {
      const r = store.find(R, String(b.id || '')); if (!r || r.member !== m.id) throw bad('Not found.', 404); if (!STATUSES.includes(b.status)) throw bad('Unknown status.');
      r.status = b.status; await store.save(R, r); return [200, { ok: true }];
    }
    throw bad('Unknown action.');
  }
  function grant(m) { const from = m.plan === m.claim.plan && active(m) ? Date.parse(m.paid_until) : Date.now(); m.plan = m.claim.plan; m.paid_until = new Date(from + 30 * DAY).toISOString(); }
  async function handle(b, ip, ownerTok) {
    try { await store.load(); return await run(b && typeof b === 'object' ? b : {}, String(ip || ''), ownerTok); }
    catch (e) { if (e.user) return [e.status, { error: e.message }]; console.log('[d365] ' + e.message); return [500, { error: 'Something went wrong. Try again in a minute.' }]; }
  }
  // Shown and decided on the owner's payments page (payments.js).
  const row = m => ({ id: 'dispute365:' + m.id, app: 'dispute365', handle: 'DISPUTE365 ' + (m.claim.plan === 'pro' ? 'Pro' : 'Basic'), email: m.email, method: m.claim.method, reference: m.claim.ref, amount_cents: Math.round(m.claim.amount * 100), created_at: m.claim.at, status: { pending: 'pending', approved: 'approved', rejected: 'rejected' }[m.claim.status] });
  const source = {
    list: async () => { await store.load(); return store.all(M).filter(m => m.claim).map(row); },
    decide: async (id, yes) => {
      await store.load(); const m = store.find(M, id); if (!m || !m.claim) return [404, { error: 'Payment not found.' }];
      if (m.claim.status !== 'pending') return [409, { error: 'That payment was already handled. Refresh to see it.' }];
      if (yes) { if (m.claim.held) grant(m); m.claim.status = 'approved'; } else { m.plan = m.claim.before.plan; m.paid_until = m.claim.before.paid_until; m.claim.status = 'rejected'; }
      m.claim.decided_at = now(); await store.save(M, m); return [200, { payment: row(m) }];
    }
  };
  return { handle, source };
};
