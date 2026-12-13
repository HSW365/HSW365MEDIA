// HSW365 Media free AI Visibility Audit.
// 1) Reads the business's public site (read-only) and checks what AI answer engines need to find and quote it.
// 2) Asks an AI model the question a customer would ask, and checks whether the business is named.
// Saves the lead and report to aeo_audits. Page text and model output are treated as data only.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const GROQ = Deno.env.get("GROQ_API_KEY") ?? "";
const ANTHROPIC = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const privateIp = (ip: string) =>
  /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/.test(ip) ||
  /^(::|f[cd]|fe[89ab])/i.test(ip);

async function checkUrl(raw: string) {
  const u = new URL(raw);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Use an http or https address.");
  if (u.port || u.username || !u.hostname.includes(".") || /^[\d.]+$|:|\.(local|internal)$/i.test(u.hostname)) throw new Error("Enter a public website address.");
  const ips = [
    ...(await Deno.resolveDns(u.hostname, "A").catch(() => [] as string[])),
    ...(await Deno.resolveDns(u.hostname, "AAAA").catch(() => [] as string[])),
  ];
  if (!ips.length || ips.some(privateIp)) throw new Error("That website could not be reached.");
  return u;
}

async function get(raw: string, max = 1_500_000) {
  let u = await checkUrl(raw);
  for (let i = 0; i < 5; i++) {
    const r = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(10000), headers: { "User-Agent": "Mozilla/5.0 (compatible; HSW365AIVisibilityAudit/1.0)" } });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) { await r.body?.cancel(); u = await checkUrl(new URL(loc, u).href); continue; }
    let text = "";
    const reader = r.body?.getReader();
    const dec = new TextDecoder();
    while (reader && text.length < max) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
    await reader?.cancel().catch(() => {});
    return { url: u, status: r.status, text };
  }
  throw new Error("Too many redirects.");
}

// Which AI crawlers does robots.txt block from the whole site?
const BOTS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended", "Bingbot"];
function blockedBots(robots: string) {
  const groups: { agents: string[]; rules: string[] }[] = [];
  let cur: { agents: string[]; rules: string[] } | null = null;
  for (const line of robots.split(/\r?\n/)) {
    const l = line.replace(/#.*/, "").trim();
    const m = l.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
    } else if (cur && (k === "disallow" || k === "allow")) cur.rules.push(k + ":" + v);
  }
  const blocksAll = (g: { rules: string[] }) => g.rules.includes("disallow:/") && !g.rules.some((r) => r === "allow:/");
  return BOTS.filter((b) => {
    const own = groups.find((g) => g.agents.includes(b.toLowerCase()));
    const g = own ?? groups.find((x) => x.agents.includes("*"));
    return g ? blocksAll(g) : false;
  });
}

const norm = (s: string) => s.toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9& ]+/g, " ").replace(/\b(llc|inc|co|corp|company|the|ltd)\b/g, " ").replace(/\s+/g, " ").trim();

async function siteChecks(target: string, business: string, city: string) {
  const page = await get(target);
  if (page.status >= 400) throw new Error(`Your website answered with an error (HTTP ${page.status}).`);
  const html = page.text, origin = page.url.origin;
  const side = async (p: string) => { try { const r = await get(origin + p, 300_000); return r.status === 200 ? r.text : ""; } catch { return ""; } };
  const [robots, sitemap, llms] = await Promise.all([side("/robots.txt"), side("/sitemap.xml"), side("/llms.txt")]);
  const has = (re: RegExp) => re.test(html);
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join(" ");
  const types = [...ld.matchAll(/"@type"\s*:\s*(\[[^\]]*\]|"[^"]+")/g)].flatMap((m) => m[1].match(/[A-Za-z]+/g) ?? []);
  const visible = html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const words = visible.split(" ").filter((w) => /[a-z]/i.test(w)).length;
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? "";
  const blocked = robots ? blockedBots(robots) : [];
  const nv = norm(visible);
  const bizKey = norm(business).split(" ").filter((w) => w.length > 2).slice(0, 3).join(" ");
  const bizType = /LocalBusiness|Organization|ProfessionalService|Store|Restaurant|Plumber|Electrician|HVACBusiness|RoofingContractor|HomeAndConstructionBusiness|MedicalBusiness|LegalService|AutoRepair|Dentist|BeautySalon|HealthAndBeautyBusiness|FinancialService|RealEstateAgent|Contractor/i;
  // [label, passed, why it matters to AI answers, fix]
  const checks: [string, boolean, string][] = [
    ["AI crawlers can read your site", blocked.length === 0, blocked.length ? `Your robots.txt blocks ${blocked.join(", ")}. Those AI tools cannot read your pages, so they cannot recommend you.` : ""],
    ["Search engines may index the page", !has(/name=["']robots["'][^>]*noindex/i), "The page is marked noindex, so search engines and AI answers skip it."],
    ["Secure connection (HTTPS)", page.url.protocol === "https:", "Serve the site over HTTPS. AI and search tools trust secure sites more."],
    ["Business details in structured data", types.some((t) => bizType.test(t)), "Add LocalBusiness structured data with your name, services, area, phone and hours so AI can state your details correctly."],
    ["Questions and answers on the page", types.some((t) => /FAQPage/i.test(t)) || /\b(faq|faqs|frequently asked|common questions)\b/i.test(visible), "Add a FAQ written the way customers ask. AI answers quote direct question-and-answer text."],
    ["An llms.txt file for AI tools", /^\s*#/.test(llms) || llms.length > 40, "Publish an llms.txt file that tells AI tools who you are and which pages matter."],
    ["A sitemap search and AI can follow", /<urlset|<sitemapindex/i.test(sitemap), "Publish sitemap.xml so every service page gets found."],
    ["Clear page title and description", title.length >= 15 && title.length <= 65 && has(/name=["']description["'][^>]*content=["'][^"']{50,}/i), "Write a title of 15 to 65 characters and a description that says what you do and where."],
    ["Your business name is on the page", !bizKey || nv.includes(bizKey), "State your exact business name in the page text so AI ties the page to you."],
    ["Your city or service area is on the page", !city || nv.includes(norm(city).split(" ")[0]), "Name your city and service area in the text. AI answers to 'near me' questions depend on it."],
    ["Phone number customers can tap", has(/href=["']tel:/i) || /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(visible), "Show a phone number with a tap-to-call link."],
    ["Enough written content to quote", words >= 300, `The page has about ${words} words. AI needs clear written detail about your services to quote you.`],
  ];
  const results = checks.map(([label, pass, fix]) => ({ label, pass, fix: pass ? "" : fix }));
  const score = Math.round(100 * results.filter((r) => r.pass).length / results.length);
  return { url: page.url.href, title, score, results };
}

const tried: string[] = [];
async function ask(prompt: string): Promise<{ model: string; text: string } | null> {
  tried.length = 0;
  const sys = "You are a helpful assistant answering a consumer's question. Answer briefly with real business names you know. If you do not know specific businesses, say so. Never invent businesses.";
  if (GROQ) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(25000),
        headers: { Authorization: `Bearer ${GROQ}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "llama-3.3-70b-versatile", temperature: 0.2, max_tokens: 500, messages: [{ role: "system", content: sys }, { role: "user", content: prompt }] }),
      });
      if (r.ok) { const t = (await r.json()).choices?.[0]?.message?.content ?? ""; if (t) return { model: "Llama 3.3 70B", text: t }; }
      tried.push("groq " + r.status);
    } catch (e) { tried.push("groq " + String(e).slice(0, 60)); }
  }
  if (ANTHROPIC) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", signal: AbortSignal.timeout(25000),
        headers: { "x-api-key": ANTHROPIC, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 500, system: sys, messages: [{ role: "user", content: prompt }] }),
      });
      if (r.ok) { const t = (await r.json()).content?.[0]?.text ?? ""; if (t) return { model: "Claude", text: t }; }
      tried.push("anthropic " + r.status);
    } catch (e) { tried.push("anthropic " + String(e).slice(0, 60)); }
  }
  // Free tier: one reply per 45 seconds per server address, so wait and try once more if it is busy.
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch("https://text.pollinations.ai/openai", {
        method: "POST", signal: AbortSignal.timeout(40000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "openai", messages: [{ role: "system", content: sys }, { role: "user", content: prompt }] }),
      });
      if (r.ok) { const t = (await r.json()).choices?.[0]?.message?.content ?? ""; if (t) return { model: "an OpenAI GPT model", text: t }; }
      tried.push("pollinations " + r.status);
      if (r.status !== 402 && r.status !== 429) break;
      await new Promise((ok) => setTimeout(ok, 46000));
    } catch (e) { tried.push("pollinations " + String(e).slice(0, 60)); break; }
  }
  return null;
}

const question = (service: string, city: string) => `Who are the best ${service} companies in ${city}? Give me up to 8 names.`;

// The page asks the AI from the visitor's own browser first (the free tier limits replies per address),
// and sends the answer here. If it did not, the server asks.
async function aiCheck(business: string, city: string, service: string, clientText: string) {
  const q = question(service, city);
  const a = clientText ? { model: "an OpenAI GPT model", text: clientText } : await ask(q);
  if (!a) { console.log("ai check unavailable", tried.join("; ")); return { ran: false, question: q }; }
  // Match on the distinctive words of the name, as whole words, on one line of the answer.
  const generic = new Set(["plumbing", "heating", "air", "conditioning", "cooling", "hvac", "services", "service", "and", "roofing", "electric", "electrical", "construction", "contracting", "contractors", "group", "solutions", "salon", "studio", "llc", "inc"]);
  const words = norm(business).split(" ").filter((w) => w.length > 1);
  const key = (words.filter((w) => !generic.has(w)).length ? words.filter((w) => !generic.has(w)) : words).slice(0, 3);
  const mentioned = key.length > 0 && a.text.split(/\n/).some((line) => { const l = " " + norm(line) + " "; return key.every((w) => l.includes(" " + w + " ")); });
  const names = a.text.split(/\n/).filter((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s+/, "").replace(/\*\*/g, "").split(/\s[–—-]\s|:\s|\s\(/)[0].trim()).filter((l) => l && l.length < 70 && /[A-Za-z]/.test(l)).slice(0, 8);
  return { ran: true, question: q, model: a.model, mentioned, named: names };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    const b = await req.json();
    const s = (v: unknown, n: number) => String(v ?? "").trim().replace(/[\u0000-\u001f]/g, " ").slice(0, n);
    if (s(b.company_site, 50)) return json({ error: "Try again." }, 400); // bot trap
    const name = s(b.name, 120), email = s(b.email, 200).toLowerCase(), business = s(b.business, 120);
    const city = s(b.city, 80), service = s(b.service, 80), phone = s(b.phone, 40);
    let url = s(b.url, 300);
    if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
    if (!business || !city || !service) return json({ error: "Add your business name, city and what you do." }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return json({ error: "Enter a real email address so we can send your full report." }, 400);
    if (b.consent !== true) return json({ error: "Confirm this is your business and that we may email you about it." }, 400);
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
    const since = new Date(Date.now() - 86400000).toISOString();
    const count = async (col?: string, val?: string) => {
      let q = db.from("aeo_audits").select("id", { count: "exact", head: true }).gte("created_at", since);
      if (col) q = q.eq(col, val!);
      const { count: n, error } = await q;
      if (error) throw new Error("The audit is not available right now.");
      return n ?? 0;
    };
    if ((await count()) >= 300 || (ip && (await count("ip", ip)) >= 6) || (await count("email", email)) >= 3)
      return json({ error: "Daily audit limit reached. Try again tomorrow." }, 429);

    const [site, ai] = await Promise.all([
      url ? siteChecks(url, business, city).catch((e) => ({ error: e instanceof Error ? e.message : "Your website could not be read." })) : Promise.resolve(null),
      aiCheck(business, city, service, String(b.ai_text ?? "").slice(0, 4000)),
    ]);
    const report = { business, city, service, site, ai, checked_at: new Date().toISOString() };
    const { error } = await db.from("aeo_audits").insert({
      name, email, business, city, service, phone: phone || null, url: url || null, ip,
      score: site && "score" in site ? site.score : null, mentioned: ai.ran ? ai.mentioned : null, model: ai.ran ? ai.model : null, report,
    });
    if (error) throw new Error("Your audit could not be saved. Try again.");
    return json(report);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Audit failed." }, 400);
  }
});
