// HSW365 Media agency funnel (agency/contractors.html).
// Short qualification (trade + revenue + marketing spend), then qualified contractors pick a call time.
// Actions: slots, book, get (public); list, status (owner PIN token only).
import { createClient } from "npm:@supabase/supabase-js@2";
import { isOwnerRequest } from "../_shared/owner.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hsw-owner",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Call times, Eastern time, Monday to Friday.
const TZ = "America/New_York";
const HOURS = [10, 11, 13, 14, 15, 16];
const DAYS_AHEAD = 10; // business days offered
const LEAD_MS = 18 * 3600 * 1000; // no slot sooner than 18 hours out
const CLOSED = new Set(["01-01", "07-04", "12-24", "12-25", "12-31"]); // no calls on these dates

const TRADES = ["HVAC", "Plumbing", "HVAC and plumbing", "Electrical", "Roofing", "Other home service", "Not a contractor"];
const CONTRACTOR = new Set(TRADES.slice(0, 6));
const REVENUE = ["Under $500K", "$500K to $1M", "$1M to $3M", "$3M to $5M", "$5M to $10M", "$10M+"];
const STATUSES = ["new", "booked", "qualified", "nurture", "showed", "no_show", "won", "lost", "cancelled"];

function tzOffsetMin(at: Date) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"));
  return Math.round((asUtc - at.getTime()) / 60000);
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
    const wd = day.getUTCDay();
    const md = String(day.getUTCMonth() + 1).padStart(2, "0") + "-" + String(day.getUTCDate()).padStart(2, "0");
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
  const { data } = await db.from("agency_leads").select("slot").not("slot", "is", null).neq("status", "cancelled").gte("slot", all[0] ?? new Date().toISOString());
  const taken = new Set((data ?? []).map((r: { slot: string }) => new Date(r.slot).toISOString()));
  return all.filter((s) => !taken.has(s));
}

const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const a = String(b.a ?? "");

  try {
    if (a === "slots") return json({ tz: TZ, slots: await openSlots() });

    if (a === "get") {
      const id = clean(b.id, 40);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Not found." }, 404);
      const { data } = await db.from("agency_leads").select("name,business,slot,status,qualified").eq("id", id).maybeSingle();
      if (!data) return json({ error: "Not found." }, 404);
      return json({ first: String(data.name).split(/\s+/)[0], business: data.business, slot: data.slot, status: data.status, qualified: data.qualified });
    }

    if (a === "book") {
      if (clean(b.website, 200)) return json({ ok: true, id: crypto.randomUUID(), qualified: false, booked: false }); // honeypot
      const name = clean(b.name, 80), business = clean(b.business, 120), email = clean(b.email, 160).toLowerCase();
      const phone = clean(b.phone, 30), city = clean(b.city, 80), trade = clean(b.trade, 40), revenue = clean(b.revenue, 30);
      const spend = clean(b.spend, 60), notes = clean(b.notes, 1000), consent = b.consent === true;
      if (!name || !business) return json({ error: "Add your name and business." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "Add a valid email." }, 400);
      if (!TRADES.includes(trade)) return json({ error: "Pick your trade." }, 400);
      if (!REVENUE.includes(revenue)) return json({ error: "Pick your yearly revenue." }, 400);

      const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64);
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const count = async (col?: string, val?: string) => {
        let q = db.from("agency_leads").select("id", { count: "exact", head: true }).gte("created_at", since);
        if (col) q = q.eq(col, val!);
        const { count: c } = await q;
        return c ?? 0;
      };
      if ((await count()) >= 300 || (ip && (await count("ip", ip)) >= 6) || (await count("email", email)) >= 3)
        return json({ error: "We already have your request. Email hsw365media@gmail.com if you need to change it." }, 429);

      const qualified = CONTRACTOR.has(trade) && revenue !== REVENUE[0];
      let slot: string | null = null, status = qualified ? "qualified" : "nurture";
      if (qualified && b.slot) {
        if (!/^\d{10,}$/.test(phone.replace(/\D/g, "")) || !consent) return json({ error: "Add your phone number and allow us to call you." }, 400);
        const want = new Date(String(b.slot));
        if (isNaN(want.getTime())) return json({ error: "Pick a call time." }, 400);
        const iso = want.toISOString();
        if (!(await openSlots()).includes(iso)) return json({ error: "That time was just taken. Pick another.", taken: true }, 409);
        slot = iso; status = "booked";
      }
      const { data, error } = await db.from("agency_leads").insert({
        name, business, email, phone: phone || null, city: city || null, trade, revenue,
        marketing_spend: spend || null, notes: notes || null, consent, qualified, slot, status, ip: ip || null,
        source: clean(b.source, 40) || "contractors",
      }).select("id").single();
      if (error) {
        if (String(error.code) === "23505") return json({ error: "That time was just taken. Pick another.", taken: true }, 409);
        throw error;
      }
      return json({ ok: true, id: data.id, qualified, booked: status === "booked", slot });
    }

    if (a === "list" || a === "status") {
      if (!(await isOwnerRequest(req))) return json({ error: "Owner login needed." }, 401);
      if (a === "status") {
        const id = clean(b.id, 40), st = clean(b.status, 20);
        if (!/^[0-9a-f-]{36}$/i.test(id) || !STATUSES.includes(st)) return json({ error: "Bad request." }, 400);
        const { error } = await db.from("agency_leads").update({ status: st }).eq("id", id);
        if (error) throw error;
        return json({ ok: true });
      }
      const { data, error } = await db.from("agency_leads").select("id,created_at,name,business,email,phone,city,trade,revenue,marketing_spend,notes,qualified,slot,status").order("created_at", { ascending: false }).limit(300);
      if (error) throw error;
      return json({ leads: data });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Email hsw365media@gmail.com and we'll book you by hand." }, 500);
  }
});
