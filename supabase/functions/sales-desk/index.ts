// HSW365 Sales Desk: the agency's automated sales + onboarding flow.
//
// 1. Sales intake (agency/sales-desk.html, owner PIN): the closer fills in the deal. That creates the client record,
//    the service agreement, an invoice number and the client's private portal link (agency/start.html?c=TOKEN).
//    When "client emails" is on, the welcome email goes out from hsw365media@gmail.com right away.
// 2. Client portal (agency/start.html): read + e-sign the agreement, pay the invoice (card through Stripe Checkout when
//    a Stripe key is set, else Zelle / Cash App with "I sent it"), fill the onboarding form, book the onboarding call.
//    Nobody is ever charged automatically: the client starts every payment.
// 3. AI sales agent (hook from the agency_leads trigger): every new lead from any agency form is scored by AI
//    (hot / warm / cold); "auto reply" emails the lead a link to book a call within a minute; "AI callback" puts the
//    lead at the front of Maya's call list (iRun Calls rules: business landlines, weekdays 9-5, AI disclosed, stop = never again).
// 4. Alerts: every step (new lead, qualified lead, booked, agreement signed, payment sent, paid, onboarded) is logged
//    in sales_events and pushed to the owner's phone through ntfy (free app, private topic).
//
// Public actions: portal, sign, pay, pay_check, pay_sent, onboard, slots, book, lead_get, lead_book
// Owner actions (x-hsw-owner PIN token): state, create, send_welcome, mark_paid, set_status, settings, test_alert, delete_test
// Internal: hook (database trigger, shared secret), voice (irun-voice result, shared secret)
import { createClient } from "npm:@supabase/supabase-js@2";
import { isOwnerRequest } from "../_shared/owner.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const STRIPE = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const SITE = "https://hsw365.github.io/HSW365MEDIA/agency/";
const FOOTER = "HSE LLC / HSW365.NET, 377 Valley Rd, Unit #2747, Clifton, NJ 07013";
const CASHAPP = "$hsw365";
const BLOCKED_TO = ["book@hoodstar365.com"]; // never email (owner's rule), plus every owner address (owner_emails)
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hsw-owner",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const money = (c: number) => "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
const isEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const UUID = /^[0-9a-f-]{36}$/i;

// Live services and prices (same list as agency-signup, the published agency prices).
const SERVICES: Record<string, string> = {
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

/* ---------------- settings, alerts, mail ---------------- */

async function settings(): Promise<Record<string, string>> {
  const { data } = await db.from("sales_settings").select("key,value");
  return Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value ?? ""]));
}
async function irunSetting(key: string) {
  return (await db.from("irun_settings").select("value").eq("key", key).maybeSingle()).data?.value ?? null;
}
let ownerList: string[] | null = null;
async function ownerEmails() {
  if (!ownerList) {
    const v = await irunSetting("owner_emails");
    try { ownerList = (Array.isArray(v) ? v : JSON.parse(String(v || "[]"))).map((e: string) => String(e).toLowerCase()); } catch { ownerList = []; }
  }
  return [...(ownerList ?? []), ...BLOCKED_TO];
}

const KINDS: Record<string, { tag: string; pri: string }> = {
  new_lead: { tag: "bell", pri: "default" }, qualified: { tag: "fire", pri: "high" }, booked: { tag: "calendar", pri: "high" },
  client_created: { tag: "memo", pri: "default" }, viewed: { tag: "eyes", pri: "low" }, signed: { tag: "writing_hand", pri: "high" },
  payment_sent: { tag: "money_with_wings", pri: "high" }, paid: { tag: "moneybag", pri: "urgent" }, onboarded: { tag: "white_check_mark", pri: "default" },
  call_booked: { tag: "calendar", pri: "high" }, ai_call: { tag: "telephone_receiver", pri: "high" }, test: { tag: "test_tube", pri: "default" },
};
async function alert(kind: string, title: string, body: string, ref: { client_id?: string; lead_id?: string } = {}, click = SITE + "sales-desk.html") {
  const { data: ev } = await db.from("sales_events").insert({ kind, title, body, ...ref }).select("id").single();
  const s = await settings();
  if (s.alerts === "off" || !s.alert_topic) return;
  try {
    const k = KINDS[kind] ?? KINDS.test;
    const r = await fetch("https://ntfy.sh/" + encodeURIComponent(s.alert_topic), {
      method: "POST", signal: AbortSignal.timeout(6000),
      headers: { Title: title.replace(/[^\x20-\x7e]/g, ""), Tags: k.tag, Priority: k.pri, Click: click },
      body: body.slice(0, 900),
    });
    if (r.ok && ev) await db.from("sales_events").update({ pushed: true }).eq("id", ev.id);
  } catch (e) { console.log("ntfy", String(e).slice(0, 80)); }
}

const wrap = (inner: string) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;max-width:560px">` +
  `<p style="margin:0 0 18px"><img src="${SITE}logo.png" width="88" alt="HSW365 Media" style="display:block"></p>${inner}` +
  `<p style="font-size:12px;color:#888;border-top:1px solid #eee;padding-top:10px;margin-top:22px">HSW365 Media &middot; ${FOOTER}. ` +
  `Questions? Reply to this email or write info@hsw365.net.</p></div>`;
const text = (h: string) => h.replace(/<br\s*\/?>/g, "\n").replace(/<\/p>/g, "\n\n").replace(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g, "$2: $1")
  .replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&middot;/g, "·").replace(/\n{3,}/g, "\n\n").trim();
const btn = (href: string, label: string) =>
  `<p style="margin:22px 0"><a href="${esc(href)}" style="background:#ff3b30;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:999px;display:inline-block">${esc(label)}</a></p>`;

async function mail(to: string, subject: string, inner: string): Promise<{ ok: boolean; why?: string }> {
  to = to.trim().toLowerCase();
  if (!isEmail(to)) return { ok: false, why: "no valid email" };
  if ((await ownerEmails()).includes(to)) return { ok: false, why: "owner address (never emailed)" };
  const sup = await db.from("irun_suppress").select("email").eq("email", to).maybeSingle();
  if (sup.data) return { ok: false, why: "unsubscribed" };
  const [url, tok] = [await irunSetting("calltwin_relay_url"), await irunSetting("calltwin_relay_token")];
  if (!url || !tok) return { ok: false, why: "mail relay not set" };
  const html = wrap(inner);
  try {
    const r = await fetch(String(url).replace(/\/$/, "") + "/send", {
      method: "POST", signal: AbortSignal.timeout(15000), headers: { "x-relay-token": String(tok), "Content-Type": "application/json" },
      body: JSON.stringify({ to, subject, html, text: text(html) }),
    });
    return r.ok ? { ok: true } : { ok: false, why: "mail relay " + r.status };
  } catch (e) { return { ok: false, why: String(e).slice(0, 80) }; }
}

/* ---------------- AI (CallTwin relay brain, free) ---------------- */

async function ai(system: string, user: string): Promise<Record<string, unknown> | null> {
  const [url, tok] = [await irunSetting("calltwin_relay_url"), await irunSetting("calltwin_relay_token")];
  if (url && tok) {
    try {
      const r = await fetch(String(url).replace(/\/$/, "") + "/chat", {
        method: "POST", signal: AbortSignal.timeout(20000), headers: { "x-relay-token": String(tok), "Content-Type": "application/json" },
        body: JSON.stringify({ system, messages: [{ role: "user", content: user }], max_tokens: 400, timeout_ms: 18000 }),
      });
      if (r.ok) { const m = String((await r.json()).text ?? "").match(/\{[\s\S]*\}/); if (m) return JSON.parse(m[0]); }
    } catch (e) { console.log("relay chat", String(e).slice(0, 80)); }
  }
  return null;
}

const REV_RANK: Record<string, number> = { "Under $500K": 1, "$500K to $1M": 2, "$1M to $3M": 3, "$3M to $5M": 4, "$5M to $10M": 4, "$10M+": 4 };
function ruleScore(l: Record<string, any>) {
  let s = 3;
  if (l.phone) s += 1;
  if (l.qualified) s += 2;
  s += (REV_RANK[l.revenue] ?? 0);
  if (/Signed up for/.test(l.notes ?? "")) s += 1;
  if (/\$(997|1,497|4,999|15,000)/.test(l.notes ?? "")) s += 1;
  return Math.min(10, s);
}
async function scoreLead(l: Record<string, any>) {
  const facts = `Source page: ${l.source}\nBusiness: ${l.business}\nContact: ${l.name}\nTrade/type: ${l.trade ?? ""}\nYearly revenue: ${l.revenue ?? ""}\n` +
    `Marketing spend: ${l.marketing_spend ?? ""}\nCity: ${l.city ?? ""}\nPhone given: ${l.phone ? "yes" : "no"}\nNotes: ${(l.notes ?? "").slice(0, 900)}`;
  const o = await ai(
    "You qualify inbound leads for HSW365 Media, an AI agency selling AI Front Office ($997/mo), Autopilot ($797-$1,497/mo), AEO ($997/mo), websites ($1,500-$15,000), CallTwin ($99/mo), iRun ($99+/mo). " +
    "Score how likely this lead is to buy a paid service soon, 1-10, using only the facts given (budget/revenue, fit, intent, contact info). Never invent facts. " +
    'Reply ONLY JSON: {"score": n, "tier": "hot|warm|cold", "reason": "one short sentence", "next": "the single best next step for Elvin, under 15 words"}',
    facts);
  const n = Math.max(1, Math.min(10, Math.round(Number(o?.score))));
  if (o && Number.isFinite(n)) {
    const tier = ["hot", "warm", "cold"].includes(String(o.tier)) ? String(o.tier) : n >= 8 ? "hot" : n >= 5 ? "warm" : "cold";
    return { score: n, tier, reason: clean(o.reason, 240), next_step: clean(o.next, 160), by: "calltwin-ai" };
  }
  const r = ruleScore(l);
  return { score: r, tier: r >= 8 ? "hot" : r >= 5 ? "warm" : "cold", reason: "Scored by rules (AI brain was busy).", next_step: l.phone ? "Call them today." : "Email them a booking link.", by: "rules" };
}

/* ---------------- call slots (shared with the contractor funnel) ---------------- */

const TZ = "America/New_York", HOURS = [10, 11, 13, 14, 15, 16], DAYS_AHEAD = 10, LEAD_MS = 18 * 3600 * 1000;
const CLOSED = new Set(["01-01", "07-04", "12-24", "12-25", "12-31"]);
function tzOffsetMin(at: Date) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return Math.round((Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - at.getTime()) / 60000);
}
function etInstant(y: number, m: number, d: number, h: number) {
  const guess = new Date(Date.UTC(y, m, d, h));
  return new Date(guess.getTime() - tzOffsetMin(guess) * 60000);
}
function allSlots(now = new Date()) {
  const out: string[] = [];
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(now);
  const g = (t: string) => Number(parts.find((x) => x.type === t)!.value);
  const day = new Date(Date.UTC(g("year"), g("month") - 1, g("day")));
  let added = 0;
  while (added < DAYS_AHEAD) {
    day.setUTCDate(day.getUTCDate() + 1);
    const wd = day.getUTCDay(), md = String(day.getUTCMonth() + 1).padStart(2, "0") + "-" + String(day.getUTCDate()).padStart(2, "0");
    if (wd === 0 || wd === 6 || CLOSED.has(md)) continue;
    added++;
    for (const h of HOURS) {
      const t = etInstant(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h);
      if (t.getTime() - now.getTime() >= LEAD_MS) out.push(t.toISOString());
    }
  }
  return out;
}
async function openSlots() {
  const all = allSlots();
  if (!all.length) return [];
  const [a, c] = await Promise.all([
    db.from("agency_leads").select("slot").not("slot", "is", null).neq("status", "cancelled").gte("slot", all[0]),
    db.from("sales_clients").select("call_slot").not("call_slot", "is", null).neq("status", "cancelled").gte("call_slot", all[0]),
  ]);
  const taken = new Set([...(a.data ?? []).map((r: any) => new Date(r.slot).toISOString()), ...(c.data ?? []).map((r: any) => new Date(r.call_slot).toISOString())]);
  return all.filter((s) => !taken.has(s));
}
const whenET = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }) + " Eastern";

/* ---------------- lead booking links (signed, no login) ---------------- */

async function leadSig(id: string) {
  const s = (await settings()).hook_secret ?? "";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("lead-book:" + id + ":" + s));
  return Array.from(new Uint8Array(h)).slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const bookLink = async (id: string) => `${SITE}book.html?l=${id}&k=${await leadSig(id)}`;

/* ---------------- agreement ---------------- */

function agreement(c: Record<string, any>) {
  const svc = (c.services ?? []).map((k: string) => SERVICES[k] ?? k).join("; ") || "As listed in the deliverables";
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

/* ---------------- client view ---------------- */

async function clientByToken(t: unknown) {
  const tok = clean(t, 64);
  if (!/^[0-9a-f]{36}$/.test(tok)) return null;
  const { data } = await db.from("sales_clients").select("*").eq("token", tok).maybeSingle();
  return data;
}
async function payInfo() {
  const [n, p, e] = await Promise.all([irunSetting("zelle_name"), irunSetting("zelle_phone"), irunSetting("zelle_email")]);
  return { card: !!STRIPE, zelle: p || e ? { name: n, phone: p, email: e } : null, cashapp: CASHAPP };
}
async function portalView(c: Record<string, any>) {
  return {
    business: c.business, first: c.first_name, invoice_no: c.invoice_no, amount: money(c.amount_cents), amount_cents: c.amount_cents,
    services: (c.services ?? []).map((k: string) => SERVICES[k] ?? k), deliverables: c.deliverables, terms: c.terms, length: c.contract_length,
    start_date: c.start_date, status: c.status, agreement: c.agreement_text || agreement(c), signed_name: c.signed_name, signed_at: c.signed_at,
    paid_at: c.paid_at, pay_method: c.pay_method, pay_claimed_at: c.pay_claimed_at, onboarded_at: c.onboarded_at, call_slot: c.call_slot,
    pay: await payInfo(),
  };
}
const stepRank = (s: string) => Math.max(0, CLIENT_STATUSES.indexOf(s));
const advance = (cur: string, next: string) => (stepRank(next) > stepRank(cur) && cur !== "cancelled" ? next : cur);

async function stripe(path: string, params?: Record<string, string>) {
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method: params ? "POST" : "GET",
    headers: { Authorization: "Bearer " + STRIPE, "Content-Type": "application/x-www-form-urlencoded" },
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? "stripe " + r.status);
  return j;
}
async function markPaid(c: Record<string, any>, method: string, ref: string) {
  if (c.paid_at) return;
  const at = new Date().toISOString();
  await db.from("sales_clients").update({ paid_at: at, pay_method: method, pay_ref: ref, status: advance(c.status, "paid"), updated_at: at }).eq("id", c.id);
  await alert("paid", `ORDER PLACED · ${money(c.amount_cents)}`, `${c.business} paid invoice ${c.invoice_no} by ${method}.`, { client_id: c.id });
}

/* ---------------- welcome email ---------------- */

async function sendWelcome(c: Record<string, any>) {
  const link = `${SITE}start.html?c=${c.token}`;
  const svc = (c.services ?? []).map((k: string) => esc(SERVICES[k] ?? k)).join(", ");
  const r = await mail(c.email, `Welcome to HSW365 Media, ${c.first_name || c.business}`,
    `<p>Hi ${esc(c.first_name || "there")},</p>` +
    `<p>Welcome aboard. We're excited to start on ${esc(c.business)}${svc ? ` (${svc})` : ""}.</p>` +
    `<p>Everything you need is on one page. It takes about 5 minutes:</p>` +
    `<p>1. Read and sign your service agreement<br>2. Pay invoice ${esc(c.invoice_no)} (${money(c.amount_cents)}, ${esc(c.terms || "due on receipt")})<br>3. Fill in the short onboarding form<br>4. Book your onboarding call</p>` +
    btn(link, "Start onboarding") +
    `<p>On the onboarding call we'll go over your goals, how we'll work together, and your first wins.</p><p>Talk soon,<br>Elvin Torres Sr.<br>HSW365 Media</p>`);
  if (r.ok) await db.from("sales_clients").update({ welcome_sent_at: new Date().toISOString(), status: advance(c.status, "sent"), updated_at: new Date().toISOString() }).eq("id", c.id);
  return r;
}

/* ---------------- lead hook (AI scoring, auto reply, AI callback) ---------------- */

const e164 = (raw: unknown) => {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  return d.length === 10 && /^[2-9]\d{2}[2-9]/.test(d) ? "+1" + d : null;
};
async function onNewLead(id: string) {
  const { data: l } = await db.from("agency_leads").select("*").eq("id", id).maybeSingle();
  if (!l) return;
  const { data: seen } = await db.from("sales_lead_ai").select("lead_id").eq("lead_id", id).maybeSingle();
  if (seen) return;
  const sc = await scoreLead(l);
  await db.from("sales_lead_ai").insert({ lead_id: id, ...sc });
  const hot = sc.tier === "hot" || l.status === "booked";
  await alert(hot ? "qualified" : "new_lead", `${hot ? "QUALIFIED LEAD" : "NEW LEAD"} · ${l.business}`,
    `${l.name} · ${l.trade ?? ""}${l.revenue ? " · " + l.revenue : ""}\nAI score ${sc.score}/10 (${sc.tier}): ${sc.reason}\nNext: ${sc.next_step}`, { lead_id: id });
  if (l.status === "booked" && l.slot) {
    await db.from("sales_lead_ai").update({ booked_alerted: true }).eq("lead_id", id);
    await alert("booked", `BOOKED · ${l.business}`, `${l.name} booked a call for ${whenET(l.slot)}.`, { lead_id: id });
  }
  const s = await settings();
  // Speed to lead: email a booking link within a minute (only when the owner switched it on).
  if (s.auto_reply === "on" && !l.slot && l.consent !== false) {
    const first = String(l.name || "").split(/\s+/)[0] || "there";
    const r = await mail(l.email, `${l.business}: pick a time to talk`,
      `<p>Hi ${esc(first)},</p><p>Thanks for reaching out to HSW365 Media. I read your request for ${esc(l.business)} and I'd like to walk you through how we'd set this up for you.</p>` +
      `<p>Pick any open time for a 20-minute call. It's free and there's no pressure.</p>` + btn(await bookLink(id), "Pick a call time") +
      `<p>Elvin Torres Sr.<br>HSW365 Media</p><p style="font-size:12px;color:#888">Don't want these emails? Reply "unsubscribe".</p>`);
    await db.from("sales_lead_ai").update({ replied_at: r.ok ? new Date().toISOString() : null, call_outcome: r.ok ? null : "email: " + r.why }).eq("lead_id", id);
  }
  // AI callback: Maya calls the lead back (iRun Calls rules apply: landlines only, weekdays 9-5, AI disclosed, stop = never again).
  const phone = e164(l.phone);
  if (s.ai_callback === "on" && phone && l.consent === true && !l.slot) {
    const { data: dnc } = await db.from("irun_voice_dnc").select("phone").eq("phone", phone).maybeSingle();
    if (!dnc) {
      const svcLine = String(l.notes ?? "").match(/Signed up for: ([^\n]+)/)?.[1] ?? l.trade ?? "our AI services";
      await db.from("irun_voice_leads").upsert({
        name: String(l.business).slice(0, 120), phone, category: l.trade, city: l.city, source: "inbound", priority: 50, status: "new",
        attempts: 0, contact: String(l.name).split(/\s+/)[0], email: l.email,
        notes: `Inbound lead ${id}. Asked about: ${String(svcLine).slice(0, 200)}`, outcome: null,
      }, { onConflict: "phone" });
      await db.from("sales_lead_ai").update({ call_queued_at: new Date().toISOString() }).eq("lead_id", id);
    }
  }
}
async function onBooked(id: string) {
  const { data: l } = await db.from("agency_leads").select("*").eq("id", id).maybeSingle();
  if (!l?.slot) return;
  const { data: x } = await db.from("sales_lead_ai").select("booked_alerted").eq("lead_id", id).maybeSingle();
  if (x?.booked_alerted) return;
  if (x) await db.from("sales_lead_ai").update({ booked_alerted: true }).eq("lead_id", id);
  await alert("booked", `BOOKED · ${l.business}`, `${l.name} booked a call for ${whenET(l.slot)}.${l.phone ? "\nPhone: " + l.phone : ""}`, { lead_id: id });
}

/* ---------------- server ---------------- */

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  let b: Record<string, any>;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const a = String(b.a ?? "");
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64);

  try {
    /* ---- internal ---- */
    if (a === "hook" || a === "voice") {
      const s = await settings();
      if (!s.hook_secret || clean(b.k, 80) !== s.hook_secret) return json({ error: "forbidden" }, 403);
      if (a === "voice") {
        // irun-voice reports how Maya's callback to an inbound lead went.
        const lid = clean(b.lead, 40);
        if (UUID.test(lid)) await db.from("sales_lead_ai").update({ call_outcome: clean(b.outcome, 40) }).eq("lead_id", lid);
        const hot = ["interested", "callback"].includes(String(b.outcome));
        await alert(hot ? "qualified" : "ai_call", `${hot ? "QUALIFIED LEAD" : "AI CALL"} · ${clean(b.business, 80)}`,
          `Maya's callback: ${clean(b.outcome, 40)}. ${clean(b.summary, 300)}${b.callback ? "\nBest time: " + clean(b.callback, 120) : ""}`, UUID.test(lid) ? { lead_id: lid } : {});
        if (hot && UUID.test(lid) && s.auto_reply === "on") {
          const { data: l } = await db.from("agency_leads").select("email,name,business,slot").eq("id", lid).maybeSingle();
          if (l && !l.slot) await mail(l.email, `${l.business}: your call time`, `<p>Hi ${esc(String(l.name).split(/\s+/)[0])},</p><p>Thanks for talking with Maya. Pick the time that works best and Elvin will call you then.</p>` + btn(await bookLink(lid), "Pick a call time") + `<p>HSW365 Media</p>`);
        }
        return json({ ok: true });
      }
      const id = clean(b.lead, 40);
      if (!UUID.test(id)) return json({ error: "bad lead" }, 400);
      if (b.ev === "booked") await onBooked(id); else await onNewLead(id);
      return json({ ok: true });
    }

    /* ---- public: lead books a call from the auto-reply link ---- */
    if (a === "lead_get" || a === "lead_book") {
      const id = clean(b.l, 40);
      if (!UUID.test(id) || clean(b.k, 40) !== (await leadSig(id))) return json({ error: "This link isn't valid. Email info@hsw365.net and we'll book you by hand." }, 404);
      const { data: l } = await db.from("agency_leads").select("id,name,business,slot,status").eq("id", id).maybeSingle();
      if (!l) return json({ error: "Not found." }, 404);
      if (a === "lead_get") return json({ first: String(l.name).split(/\s+/)[0], business: l.business, slot: l.slot, slots: l.slot ? [] : await openSlots() });
      if (l.slot) return json({ ok: true, slot: l.slot });
      const want = new Date(String(b.slot));
      if (isNaN(want.getTime()) || !(await openSlots()).includes(want.toISOString())) return json({ error: "That time was just taken. Pick another.", taken: true }, 409);
      const phone = clean(b.phone, 30);
      const upd: Record<string, unknown> = { slot: want.toISOString(), status: "booked" };
      if (phone) upd.phone = phone;
      const { error } = await db.from("agency_leads").update(upd).eq("id", id).is("slot", null);
      if (error) return json({ error: "That time was just taken. Pick another.", taken: true }, 409);
      return json({ ok: true, slot: want.toISOString() });
    }

    /* ---- public: client portal ---- */
    const PUBLIC = ["portal", "sign", "pay", "pay_check", "pay_sent", "onboard", "slots", "book"];
    if (PUBLIC.includes(a)) {
      const c = await clientByToken(b.c);
      if (!c) return json({ error: "This onboarding link isn't valid. Email info@hsw365.net and we'll sort it out." }, 404);
      if (c.status === "cancelled") return json({ error: "This onboarding link is closed. Email info@hsw365.net." }, 410);
      const now = new Date().toISOString();

      if (a === "portal") {
        if (!c.viewed_at) {
          await db.from("sales_clients").update({ viewed_at: now, status: advance(c.status, "viewed"), updated_at: now }).eq("id", c.id);
          if (!c.test) await alert("viewed", `OPENED · ${c.business}`, `${c.first_name || c.business} opened their onboarding page.`, { client_id: c.id });
          c.status = advance(c.status, "viewed");
        }
        return json(await portalView(c));
      }
      if (a === "sign") {
        if (c.signed_at) return json(await portalView(c));
        const name = clean(b.name, 120);
        if (name.split(/\s+/).filter(Boolean).length < 2) return json({ error: "Type your full name (first and last) to sign." }, 400);
        if (b.agree !== true) return json({ error: "Check \"I agree\" to sign." }, 400);
        const text = agreement(c);
        await db.from("sales_clients").update({ signed_name: name, signed_at: now, signed_ip: ip || null, agreement_text: text, status: advance(c.status, "signed"), updated_at: now }).eq("id", c.id);
        await alert("signed", `SIGNED · ${c.business}`, `${name} signed the service agreement for ${money(c.amount_cents)} (invoice ${c.invoice_no}).`, { client_id: c.id });
        return json(await portalView({ ...c, signed_name: name, signed_at: now, agreement_text: text, status: advance(c.status, "signed") }));
      }
      if (a === "pay") {
        if (!c.signed_at) return json({ error: "Sign the agreement first." }, 400);
        if (c.paid_at) return json({ paid: true });
        if (!STRIPE) return json({ error: "Card payments aren't set up yet. Use Zelle or Cash App below." }, 503);
        const s = await stripe("checkout/sessions", {
          mode: "payment", customer_email: c.email, client_reference_id: c.id,
          "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][unit_amount]": String(c.amount_cents),
          "line_items[0][price_data][product_data][name]": `HSW365 Media · Invoice ${c.invoice_no}`,
          "line_items[0][price_data][product_data][description]": ((c.services ?? []).map((k: string) => SERVICES[k] ?? k).join(", ") || "Services").slice(0, 300),
          "metadata[app]": "sales-desk", "metadata[client]": c.id, "metadata[invoice]": String(c.invoice_no),
          success_url: `${SITE}start.html?c=${c.token}&paid={CHECKOUT_SESSION_ID}`, cancel_url: `${SITE}start.html?c=${c.token}`,
        });
        return json({ url: s.url });
      }
      if (a === "pay_check") {
        if (c.paid_at) return json(await portalView(c));
        const sid = clean(b.s, 200);
        if (STRIPE && /^cs_/.test(sid)) {
          const s = await stripe("checkout/sessions/" + encodeURIComponent(sid));
          if (s.metadata?.client === c.id && s.payment_status === "paid") {
            await markPaid(c, "card", sid);
            return json(await portalView({ ...c, paid_at: now, pay_method: "card", status: advance(c.status, "paid") }));
          }
        }
        return json(await portalView(c));
      }
      if (a === "pay_sent") {
        if (!c.signed_at) return json({ error: "Sign the agreement first." }, 400);
        if (c.paid_at || c.pay_claimed_at) return json(await portalView(c));
        const how = ["Zelle", "Cash App"].includes(String(b.how)) ? String(b.how) : "Zelle";
        const ref = clean(b.ref, 120);
        await db.from("sales_clients").update({ pay_claimed_at: now, pay_method: how, pay_ref: ref || null, updated_at: now }).eq("id", c.id);
        await alert("payment_sent", `PAYMENT SENT · ${money(c.amount_cents)}`, `${c.business} says they sent ${money(c.amount_cents)} by ${how} for invoice ${c.invoice_no}${ref ? " (" + ref + ")" : ""}. Check it came in, then tap Mark paid.`, { client_id: c.id });
        return json(await portalView({ ...c, pay_claimed_at: now, pay_method: how }));
      }
      if (a === "onboard") {
        if (!c.signed_at) return json({ error: "Sign the agreement first." }, 400);
        const f = b.form && typeof b.form === "object" ? b.form : {};
        const keep: Record<string, string> = {};
        for (const k of ["goals", "customers", "competitors", "brand", "socials", "access", "assets", "contact", "notes"]) keep[k] = clean(f[k], 2000);
        if (!keep.goals) return json({ error: "Tell us your main goal so we can plan your first wins." }, 400);
        if (/\b(password|passcode|pin)\s*[:=]/i.test(Object.values(keep).join(" "))) return json({ error: "Please don't type passwords here. We'll set up access safely on the onboarding call." }, 400);
        await db.from("sales_clients").update({ onboarding: keep, onboarded_at: now, status: advance(c.status, "onboarded"), updated_at: now }).eq("id", c.id);
        await alert("onboarded", `ONBOARDING FORM · ${c.business}`, `Goal: ${keep.goals.slice(0, 300)}`, { client_id: c.id });
        return json(await portalView({ ...c, onboarding: keep, onboarded_at: now, status: advance(c.status, "onboarded") }));
      }
      if (a === "slots") return json({ tz: TZ, slots: c.call_slot ? [] : await openSlots() });
      if (a === "book") {
        if (c.call_slot) return json(await portalView(c));
        const want = new Date(String(b.slot));
        if (isNaN(want.getTime()) || !(await openSlots()).includes(want.toISOString())) return json({ error: "That time was just taken. Pick another.", taken: true }, 409);
        await db.from("sales_clients").update({ call_slot: want.toISOString(), status: advance(c.status, "call_booked"), updated_at: now }).eq("id", c.id).is("call_slot", null);
        await alert("call_booked", `ONBOARDING CALL · ${c.business}`, `${c.first_name || c.business} booked their onboarding call for ${whenET(want.toISOString())}.${c.phone ? "\nPhone: " + c.phone : ""}`, { client_id: c.id });
        if ((await settings()).client_emails === "on" && !c.test)
          await mail(c.email, `You're booked: onboarding call ${whenET(want.toISOString())}`,
            `<p>Hi ${esc(c.first_name || "there")},</p><p>Your onboarding call is set for <b>${esc(whenET(want.toISOString()))}</b>. Elvin will call you${c.phone ? " at " + esc(c.phone) : ""}.</p>` +
            `<p>On the call we'll cover your goals and priorities, how we'll work together, and your next steps to get started.</p>` + btn(`${SITE}start.html?c=${c.token}`, "Open your onboarding page") + `<p>Talk soon,<br>Elvin Torres Sr.<br>HSW365 Media</p>`);
        return json(await portalView({ ...c, call_slot: want.toISOString(), status: advance(c.status, "call_booked") }));
      }
    }

    /* ---- owner ---- */
    if (!(await isOwnerRequest(req))) return json({ error: "Sign in with your owner PIN." }, 401);
    const now = new Date().toISOString();

    if (a === "state") {
      const [cl, ev, leads, sc, s] = await Promise.all([
        db.from("sales_clients").select("*").order("created_at", { ascending: false }).limit(200),
        db.from("sales_events").select("id,at,kind,title,body,client_id,lead_id,pushed").order("at", { ascending: false }).limit(80),
        db.from("agency_leads").select("id,created_at,source,name,business,email,phone,city,trade,revenue,notes,qualified,slot,status").order("created_at", { ascending: false }).limit(150),
        db.from("sales_lead_ai").select("*"),
        settings(),
      ]);
      const ai = Object.fromEntries((sc.data ?? []).map((r: any) => [r.lead_id, r]));
      return json({
        clients: (cl.data ?? []).map((c: any) => ({ ...c, token: undefined, link: `${SITE}start.html?c=${c.token}`, amount: money(c.amount_cents) })),
        events: ev.data ?? [], leads: (leads.data ?? []).map((l: any) => ({ ...l, ai: ai[l.id] ?? null })),
        settings: { client_emails: s.client_emails, auto_reply: s.auto_reply, ai_callback: s.ai_callback, alerts: s.alerts, alert_topic: s.alert_topic },
        services: SERVICES, terms: TERMS, lengths: LENGTHS, statuses: CLIENT_STATUSES, card: !!STRIPE,
      });
    }
    if (a === "create") {
      const business = clean(b.business, 120), first = clean(b.first_name, 60), last = clean(b.last_name, 60), email = clean(b.email, 160).toLowerCase();
      const amount = Math.round(Number(String(b.amount ?? "").replace(/[$,\s]/g, "")) * 100);
      const services = [...new Set((Array.isArray(b.services) ? b.services : []).map((s: unknown) => clean(s, 30)).filter((s: string) => s in SERVICES))];
      if (!business || !first) return json({ error: "Add the client's business name and first name." }, 400);
      if (!isEmail(email)) return json({ error: "Add the client's email." }, 400);
      if ((await ownerEmails()).includes(email)) return json({ error: "That's one of your own addresses. Use the client's email." }, 400);
      if (!services.length) return json({ error: "Pick at least one service." }, 400);
      if (!Number.isFinite(amount) || amount < 100 || amount > 100_000_000) return json({ error: "Enter the invoice amount in dollars." }, 400);
      const terms = TERMS.includes(clean(b.terms, 60)) ? clean(b.terms, 60) : TERMS[0];
      const length = LENGTHS.includes(clean(b.contract_length, 40)) ? clean(b.contract_length, 40) : LENGTHS[0];
      const sd = clean(b.start_date, 10);
      const lead = UUID.test(clean(b.lead_id, 40)) ? clean(b.lead_id, 40) : null;
      const { data: seq } = await db.rpc("sales_next_invoice");
      const row = {
        closer: clean(b.closer, 60) || "Elvin Torres Sr.", lead_source: clean(b.lead_source, 60) || null, lead_id: lead,
        business, first_name: first, last_name: last || null, email, phone: clean(b.phone, 30) || null, website: clean(b.website, 200) || null,
        address: clean(b.address, 200) || null, services, deliverables: clean(b.deliverables, 3000) || null, amount_cents: amount,
        terms, contract_length: length, start_date: /^\d{4}-\d{2}-\d{2}$/.test(sd) ? sd : null, notes: clean(b.notes, 1500) || null,
        invoice_no: "HSW-" + (seq ?? Date.now().toString().slice(-6)), test: b.test === true,
      };
      const { data: c, error } = await db.from("sales_clients").insert(row).select("*").single();
      if (error) throw error;
      if (lead) await db.from("agency_leads").update({ status: "won" }).eq("id", lead);
      await alert("client_created", `DEAL CLOSED · ${money(amount)}`, `${row.closer} closed ${business} (${services.map((k) => SERVICES[k]).join(", ")}). Invoice ${row.invoice_no}.`, { client_id: c.id });
      let welcome: { ok: boolean; why?: string } = { ok: false, why: "client emails are off" };
      if ((await settings()).client_emails === "on" && b.send !== false && !row.test) welcome = await sendWelcome(c);
      return json({ ok: true, id: c.id, invoice_no: row.invoice_no, link: `${SITE}start.html?c=${c.token}`, welcome });
    }
    if (a === "send_welcome") {
      const id = clean(b.id, 40);
      const { data: c } = UUID.test(id) ? await db.from("sales_clients").select("*").eq("id", id).maybeSingle() : { data: null };
      if (!c) return json({ error: "Client not found." }, 404);
      if ((await settings()).client_emails !== "on") return json({ error: "Client emails are off. Turn them on in Settings first." }, 400);
      return json(await sendWelcome(c));
    }
    if (a === "mark_paid") {
      const id = clean(b.id, 40);
      const { data: c } = UUID.test(id) ? await db.from("sales_clients").select("*").eq("id", id).maybeSingle() : { data: null };
      if (!c) return json({ error: "Client not found." }, 404);
      await markPaid(c, clean(b.method, 30) || c.pay_method || "manual", clean(b.ref, 120) || c.pay_ref || "marked by owner");
      return json({ ok: true });
    }
    if (a === "set_status") {
      const id = clean(b.id, 40), st = clean(b.status, 20);
      if (!UUID.test(id) || !CLIENT_STATUSES.includes(st)) return json({ error: "Bad request." }, 400);
      await db.from("sales_clients").update({ status: st, updated_at: now }).eq("id", id);
      return json({ ok: true });
    }
    if (a === "settings") {
      for (const k of ["client_emails", "auto_reply", "ai_callback", "alerts"])
        if (b[k] === "on" || b[k] === "off") await db.from("sales_settings").upsert({ key: k, value: b[k], updated_at: now });
      if (b.new_topic === true) await db.from("sales_settings").upsert({ key: "alert_topic", value: "hsw365-sales-" + crypto.randomUUID().replace(/-/g, "").slice(0, 18), updated_at: now });
      return json({ ok: true, settings: await settings().then((s) => ({ client_emails: s.client_emails, auto_reply: s.auto_reply, ai_callback: s.ai_callback, alerts: s.alerts, alert_topic: s.alert_topic })) });
    }
    if (a === "test_alert") {
      await alert("test", "HSW365 Sales Desk", "Test alert. Your phone alerts are working.");
      return json({ ok: true });
    }
    if (a === "delete_test") {
      const { data } = await db.from("sales_clients").delete().eq("test", true).select("id");
      return json({ ok: true, deleted: (data ?? []).length });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Email info@hsw365.net and we'll help right away." }, 500);
  }
});
