// HSW365 Lead Network (rank and rent). Lead sites under /network/ send homeowner requests here.
// Each request is stored in network_leads and routed to ONE partner contractor who applied, agreed to the
// partner terms and was switched on by the owner, matched by trade and county (least recently sent first).
// The partner gets the lead by email through the CallTwin mail relay (settings in irun_settings).
// Public actions: lead, partner. Owner actions (PIN token): list, partner_update, lead_update, route.
import { createClient } from "npm:@supabase/supabase-js@2";
import { isOwnerRequest } from "../_shared/owner.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hsw-owner",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Lead sites -> trade. Add a site here when a new one is built.
const SITES: Record<string, { trade: string; label: string }> = {
  "south-jersey-hvac": { trade: "hvac", label: "South Jersey HVAC Help" },
  "south-jersey-roofing": { trade: "roofing", label: "South Jersey Roof Help" },
  "south-jersey-tree-service": { trade: "tree", label: "South Jersey Tree Help" },
  "south-jersey-plumbing": { trade: "plumbing", label: "South Jersey Plumbing Help" },
  "south-jersey-septic": { trade: "septic", label: "South Jersey Septic Help" },
  "south-jersey-sandblasting": { trade: "sandblasting", label: "South Jersey Sandblasting Help" },
  "south-jersey-epoxy-flooring": { trade: "epoxy", label: "South Jersey Epoxy Floor Help" },
  "south-jersey-kitchen-cabinets": { trade: "cabinets", label: "South Jersey Cabinet Help" },
  "south-jersey-sewer-line-repair": { trade: "sewer", label: "South Jersey Sewer Line Help" },
  "south-jersey-gate-repair": { trade: "gate", label: "South Jersey Gate Repair Help" },
  "south-jersey-chimney-repair": { trade: "chimney", label: "South Jersey Chimney Help" },
};
const TRADES: Record<string, string> = { hvac: "Heating and cooling", roofing: "Roofing", tree: "Tree service", plumbing: "Plumbing", septic: "Septic",
  sandblasting: "Sandblasting", epoxy: "Epoxy flooring", cabinets: "Kitchen cabinets", sewer: "Sewer line repair", gate: "Electric gate repair", chimney: "Chimney repair" };
const COUNTIES = ["Atlantic", "Burlington", "Camden", "Cape May", "Cumberland", "Gloucester", "Salem"];
const URGENCY = ["Emergency today", "This week", "This month", "Just getting prices"];
const PLANS = ["per_lead", "rent", "commission", "enterprise"];
const LEAD_STATUS = ["new", "sent", "no_partner", "contacted", "booked", "won", "lost", "spam"];

async function relay(): Promise<{ url: string; token: string } | null> {
  const { data } = await db.from("irun_settings").select("key,value").in("key", ["calltwin_relay_url", "calltwin_relay_token"]);
  const m = Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, String(r.value || "").trim()]));
  return m.calltwin_relay_url && m.calltwin_relay_token ? { url: m.calltwin_relay_url.replace(/\/+$/, ""), token: m.calltwin_relay_token } : null;
}

type Lead = { id: string; site: string; trade: string; name: string; phone: string; email: string | null; town: string | null; county: string | null; job: string | null; urgency: string | null; best_time: string | null; created_at: string };

async function route(lead: Lead): Promise<{ status: string; note: string }> {
  const { data: partners } = await db.from("network_partners").select("id,business,contact,email,leads_sent")
    .eq("active", true).eq("agreed", true).contains("trades", [lead.trade]).contains("counties", [lead.county ?? "-"])
    .order("last_routed_at", { ascending: true, nullsFirst: true }).limit(1);
  const p = partners?.[0];
  if (!p) {
    await db.from("network_leads").update({ status: "no_partner", route_note: "No active partner for this trade and county yet." }).eq("id", lead.id);
    return { status: "no_partner", note: "no partner" };
  }
  const r = await relay();
  if (!r) {
    await db.from("network_leads").update({ status: "new", route_note: "Mail relay not set up." }).eq("id", lead.id);
    return { status: "new", note: "relay missing" };
  }
  const trade = TRADES[lead.trade] ?? lead.trade;
  const rows: [string, string][] = [
    ["Job", lead.job || "Not given"], ["Urgency", lead.urgency || "Not given"], ["Town", [lead.town, lead.county ? lead.county + " County" : ""].filter(Boolean).join(", ")],
    ["Name", lead.name], ["Phone", lead.phone], ["Email", lead.email || "Not given"], ["Best time to call", lead.best_time || "Any time"],
  ];
  const html = `<div style="font:15px/1.55 Arial,sans-serif;color:#111;max-width:560px">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#888">HSW365 Lead Network</p>
<h2 style="margin:0 0 14px;font:600 22px/1.25 Arial,sans-serif">New ${esc(trade.toLowerCase())} request in ${esc(lead.town || lead.county || "South Jersey")}</h2>
<p style="margin:0 0 16px">Hi ${esc(p.contact.split(/\s+/)[0])}, this homeowner asked to be contacted by a local ${esc(trade.toLowerCase())} pro. The lead is yours alone. Please call them as soon as you can.</p>
<table style="border-collapse:collapse;width:100%">${rows.map(([k, v]) => `<tr><td style="padding:8px 10px;border-bottom:1px solid #eee;color:#666;width:150px">${esc(k)}</td><td style="padding:8px 10px;border-bottom:1px solid #eee;font-weight:600">${esc(v)}</td></tr>`).join("")}</table>
<p style="margin:18px 0 0"><a href="tel:${esc(lead.phone.replace(/[^\d+]/g, ""))}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 20px;border-radius:999px;font-weight:600">Call ${esc(lead.name.split(/\s+/)[0])}</a></p>
<p style="margin:22px 0 0;font-size:12px;color:#888">Sent through ${esc(SITES[lead.site]?.label ?? "the HSW365 Lead Network")}, a referral service run by HSW365 Media LLC. The homeowner agreed to be contacted by one independent local contractor. Reply to this email to report a bad lead or to pause leads. Lead ID ${esc(lead.id.slice(0, 8))}.</p></div>`;
  const text = `New ${trade} request from the HSW365 Lead Network\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nThe homeowner agreed to be contacted by one independent local contractor. Reply to report a bad lead or pause leads. Lead ID ${lead.id.slice(0, 8)}.`;
  try {
    const res = await fetch(`${r.url}/send`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-relay-token": r.token },
      body: JSON.stringify({ to: p.email, subject: `New ${trade.toLowerCase()} lead: ${lead.town || lead.county || "South Jersey"} (${lead.urgency || "request"})`, html, text, fromName: "HSW365 Lead Network" }),
      signal: AbortSignal.timeout(45000),
    });
    if (!res.ok) throw new Error("relay " + res.status + " " + (await res.text()).slice(0, 200));
    const now = new Date().toISOString();
    await db.from("network_leads").update({ status: "sent", partner_id: p.id, routed_at: now, route_note: "Emailed to " + p.business }).eq("id", lead.id);
    await db.from("network_partners").update({ last_routed_at: now, leads_sent: (p.leads_sent ?? 0) + 1 }).eq("id", p.id);
    return { status: "sent", note: p.business };
  } catch (e) {
    console.error("[lead-network] route failed", String(e));
    await db.from("network_leads").update({ status: "new", partner_id: p.id, route_note: "Email to partner failed, try again from the owner page." }).eq("id", lead.id);
    return { status: "new", note: "send failed" };
  }
}

async function recent(table: string, col: string, val: string | null, hours: number) {
  let q = db.from(table).select("id", { count: "exact", head: true }).gte("created_at", new Date(Date.now() - hours * 3600e3).toISOString());
  if (val !== null) q = q.eq(col, val);
  const { count } = await q;
  return count ?? 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const action = clean(b.action, 20);
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64) || null;
  try {
    if (action === "lead") {
      const site = clean(b.site, 60);
      if (!(site in SITES)) return json({ error: "Unknown site." }, 400);
      const name = clean(b.name, 80), phone = clean(b.phone, 30);
      if (clean(b.website, 200)) return json({ ok: true, first: name.split(/\s+/)[0] }); // honeypot
      const digits = phone.replace(/\D/g, "");
      if (!name) return json({ error: "Add your name." }, 400);
      if (digits.length < 10 || digits.length > 11) return json({ error: "Add a phone number we can reach you at." }, 400);
      const email = clean(b.email, 160).toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "That email doesn't look right." }, 400);
      if (b.consent !== true) return json({ error: "Check the box so a local pro can contact you." }, 400);
      const county = COUNTIES.includes(clean(b.county, 30)) ? clean(b.county, 30) : null;
      if (!county) return json({ error: "Pick your county." }, 400);
      if ((await recent("network_leads", "ip", ip, 24)) >= 5 || (await recent("network_leads", "phone", phone, 24)) >= 2 || (await recent("network_leads", "site", null, 1)) >= 60)
        return json({ error: "We already have your request. A local pro will reach out soon." }, 429);
      const row = {
        site, trade: SITES[site].trade, name, phone, email: email || null, town: clean(b.town, 60) || null, county,
        job: clean(b.job, 1200) || null, urgency: URGENCY.includes(clean(b.urgency, 30)) ? clean(b.urgency, 30) : null,
        best_time: clean(b.best_time, 60) || null, consent: true, ip,
      };
      const { data, error } = await db.from("network_leads").insert(row).select("*").single();
      if (error) throw error;
      const out = await route(data as Lead);
      return json({ ok: true, first: name.split(/\s+/)[0], matched: out.status === "sent" });
    }

    if (action === "partner") {
      const business = clean(b.business, 120), contact = clean(b.contact, 80), email = clean(b.email, 160).toLowerCase(), phone = clean(b.phone, 30);
      if (clean(b.website, 200)) return json({ ok: true });
      if (!business || !contact) return json({ error: "Add your business and your name." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "Add a valid email. Leads are sent there." }, 400);
      const trades = (Array.isArray(b.trades) ? b.trades : []).map((t) => clean(t, 20)).filter((t) => t in TRADES);
      const counties = (Array.isArray(b.counties) ? b.counties : []).map((c) => clean(c, 30)).filter((c) => COUNTIES.includes(c));
      if (!trades.length) return json({ error: "Pick at least one trade." }, 400);
      if (!counties.length) return json({ error: "Pick the counties you cover." }, 400);
      if (b.agree !== true) return json({ error: "Check the box to accept the partner terms." }, 400);
      if ((await recent("network_partners", "ip", ip, 24)) >= 4 || (await recent("network_partners", "email", email, 24)) >= 2)
        return json({ error: "We already have your application. We'll be in touch." }, 429);
      const plan = PLANS.includes(clean(b.plan, 20)) ? clean(b.plan, 20) : "per_lead";
      const { error } = await db.from("network_partners").insert({
        business, contact, email, phone: phone || null, trades: [...new Set(trades)], counties: [...new Set(counties)], plan,
        license: clean(b.license, 80) || null, agreed: true, agreed_at: new Date().toISOString(), active: false,
        notes: clean(b.message, 1000) || null, ip,
      });
      if (error) throw error;
      return json({ ok: true, first: contact.split(/\s+/)[0] });
    }

    if (!(await isOwnerRequest(req))) return json({ error: "Owner login needed." }, 401);

    if (action === "list") {
      const [{ data: leads }, { data: partners }] = await Promise.all([
        db.from("network_leads").select("id,created_at,site,trade,name,phone,email,town,county,job,urgency,best_time,status,partner_id,routed_at,route_note,job_value").order("created_at", { ascending: false }).limit(400),
        db.from("network_partners").select("id,created_at,business,contact,email,phone,trades,counties,plan,license,agreed,agreed_at,active,last_routed_at,leads_sent,notes").order("created_at", { ascending: false }).limit(300),
      ]);
      return json({ ok: true, leads: leads ?? [], partners: partners ?? [], sites: SITES });
    }
    if (action === "partner_update") {
      const id = clean(b.id, 40), patch: Record<string, unknown> = {};
      if (typeof b.active === "boolean") patch.active = b.active;
      if (PLANS.includes(clean(b.plan, 20))) patch.plan = clean(b.plan, 20);
      if (typeof b.notes === "string") patch.notes = clean(b.notes, 1000);
      if (!id || !Object.keys(patch).length) return json({ error: "Nothing to change." }, 400);
      const { error } = await db.from("network_partners").update(patch).eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "lead_update") {
      const id = clean(b.id, 40), patch: Record<string, unknown> = {};
      if (LEAD_STATUS.includes(clean(b.status, 20))) patch.status = clean(b.status, 20);
      if (b.job_value !== undefined) { const v = Number(b.job_value); patch.job_value = Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null; }
      if (!id || !Object.keys(patch).length) return json({ error: "Nothing to change." }, 400);
      const { error } = await db.from("network_leads").update(patch).eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "route") {
      const { data } = await db.from("network_leads").select("*").eq("id", clean(b.id, 40)).single();
      if (!data) return json({ error: "Lead not found." }, 404);
      if (data.status === "sent") return json({ error: "Already sent to a partner." }, 400);
      return json({ ok: true, ...(await route(data as Lead)) });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Please call or try again in a minute." }, 500);
  }
});
