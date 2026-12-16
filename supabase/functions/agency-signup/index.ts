// HSW365 Media agency sign-up (agency/signup.html, autopilot.html, partners.html, social-promo.html).
// Public: one action, a sign-up for one or more agency services. Stored in agency_leads
// (source "signup..."), so it shows in the owner's Bookings page (agency/bookings.html).
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

// Services offered on the sign-up page, with the published price shown there.
const SERVICES: Record<string, string> = {
  "autopilot": "Autopilot ($797/mo)",
  "autopilot-pro": "Autopilot Pro ($1,497/mo)",
  "front-office": "AI Front Office ($997/mo)",
  "aeo": "AEO AI search visibility ($997/mo)",
  "infrastructure": "Business Infrastructure ($15,000)",
  "elite-website": "Elite Website ($4,999)",
  "website": "AI website QUEENEE ($1,500)",
  "agents": "AI employees and agents (proposal)",
  "calltwin": "CallTwin ($500 + $99/mo)",
  "irun": "iRun Content Engine (from $99/mo)",
  "estimates": "Estimates365 (from $395)",
  "secured365": "SECURED365 (from $9.99/mo)",
  "maps": "Google Maps audit (free)",
  "partner": "White-label agency partner (partner keeps 2/3)",
  "social-promo": "Social Promo ($1/day first 30 days, then $99/mo)",
};
const TYPES = ["Contractor or home service", "Shop or e-commerce", "Restaurant or food", "Health, beauty or fitness", "Professional services", "Creator, artist or coach", "Nonprofit or church", "Other"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    const name = clean(b.name, 80), business = clean(b.business, 120), email = clean(b.email, 160).toLowerCase();
    if (clean(b.website, 200)) return json({ ok: true, first: name.split(/\s+/)[0] }); // honeypot
    const phone = clean(b.phone, 30), site = clean(b.site, 200), social = clean(b.social, 200), message = clean(b.message, 1500);
    const btype = TYPES.includes(clean(b.btype, 40)) ? clean(b.btype, 40) : "Not given";
    const keys = (Array.isArray(b.services) ? b.services : []).map((s) => clean(s, 30)).filter((s) => s in SERVICES);
    const picked = [...new Set(keys)];
    if (!picked.length) return json({ error: "Pick at least one service." }, 400);
    if (!name || !business) return json({ error: "Add your name and business name." }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "Add a valid email." }, 400);
    if (b.consent !== true) return json({ error: "Check the box so we can send your plan." }, 400);

    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64);
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const count = async (col?: string, val?: string) => {
      let q = db.from("agency_leads").select("id", { count: "exact", head: true }).gte("created_at", since).like("source", "signup%");
      if (col) q = q.eq(col, val!);
      const { count: c } = await q;
      return c ?? 0;
    };
    if ((await count()) >= 300 || (ip && (await count("ip", ip)) >= 6) || (await count("email", email)) >= 3)
      return json({ error: "We already have your sign-up. Email hsw365media@gmail.com if you need to change it." }, 429);

    const list = picked.map((k) => SERVICES[k]).join("; ");
    const notes = ["Signed up for: " + list, site ? "Website: " + site : "", social ? "Social: " + social : "", message].filter(Boolean).join("\n");
    const { data, error } = await db.from("agency_leads").insert({
      name, business, email, phone: phone || null, trade: btype, revenue: "Sign-up",
      notes, consent: true, qualified: true, status: "new", ip: ip || null,
      source: (clean(b.source, 40) || "signup").startsWith("signup") ? clean(b.source, 40) || "signup" : "signup",
    }).select("id").single();
    if (error) throw error;
    return json({ ok: true, id: data.id, first: name.split(/\s+/)[0] });
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Email hsw365media@gmail.com and we'll sign you up by hand." }, 500);
  }
});
