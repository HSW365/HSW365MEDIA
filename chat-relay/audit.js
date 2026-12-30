/* Free AI visibility audit (agency/aeo.html) on the free HSW365 helper. POST /audit.
 * 1) Reads the business's public site and checks what AI answer engines need to find and quote it.
 * 2) Checks whether an AI model names the business. The visitor's browser asks the free AI service first and sends the answer; if it
 *    could not, this server asks once.
 * Every audit is saved as an agency lead (source "aeo"), so it shows in the Sales Desk and bookings page and sends the phone alert.
 * Page text and AI output are treated as data only.
 */
'use strict';
const web = require('./webfetch');
const AGENT = 'Mozilla/5.0 (compatible; HSW365AIVisibilityAudit/1.0)';
const AI_URL = process.env.FREE_AI_URL || 'https://text.pollinations.ai/openai';
const MODEL = 'an OpenAI GPT model';

const BOTS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended", "Bingbot"];
function blockedBots(robots) {
  const groups = [];
  let cur = null;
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
  const blocksAll = g => g.rules.includes("disallow:/") && !g.rules.some((r) => r === "allow:/");
  return BOTS.filter((b) => {
    const own = groups.find((g) => g.agents.includes(b.toLowerCase()));
    const g = own ?? groups.find((x) => x.agents.includes("*"));
    return g ? blocksAll(g) : false;
  });
}

const norm = s => s.toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9& ]+/g, " ").replace(/\b(llc|inc|co|corp|company|the|ltd)\b/g, " ").replace(/\s+/g, " ").trim();

async function siteChecks(target, business, city) {
  const page = await web.get(target, { agent: AGENT, ms: 12000 });
  if (page.status >= 400) throw new Error(`Your website answered with an error (HTTP ${page.status}).`);
  const html = page.text, origin = page.url.origin;
  const side = async p => { try { const r = await web.get(origin + p, { agent: AGENT, max: 300000 }); return r.status === 200 ? r.text : ""; } catch { return ""; } };
  const [robots, sitemap, llms] = await Promise.all([side("/robots.txt"), side("/sitemap.xml"), side("/llms.txt")]);
  const has = re => re.test(html);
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
  const checks = [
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

const sys = "You are a helpful assistant answering a consumer's question. Answer briefly with real business names you know. If you do not know specific businesses, say so. Never invent businesses.";
async function ask(prompt) {
  try {
    const r = await fetch(AI_URL, { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'openai', messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }] }) });
    if (r.ok) return String(((((await r.json()).choices || [])[0] || {}).message || {}).content || '').slice(0, 4000);
    console.log('[audit] free AI answered ' + r.status);
  } catch (e) { console.log('[audit] free AI: ' + e.message); }
  return '';
}
async function aiCheck(business, city, service, given) {
  const q = `Who are the best ${service} companies in ${city}? Give me up to 8 names.`;
  const a = { model: MODEL, text: given || await ask(q) };
  if (!a.text) return { ran: false, question: q };
  // Match on the distinctive words of the name, as whole words, on one line of the answer.
  const generic = new Set(["plumbing", "heating", "air", "conditioning", "cooling", "hvac", "services", "service", "and", "roofing", "electric", "electrical", "construction", "contracting", "contractors", "group", "solutions", "salon", "studio", "llc", "inc"]);
  const words = norm(business).split(" ").filter((w) => w.length > 1);
  const own = words.filter(w => !generic.has(w)), key = (own.length ? own : words).slice(0, 3);
  // One distinctive word is not enough ("Ace Hardware" is not "Ace Plumbing"): then a trade word of the name must be there too.
  const trade = own.length === 1 ? words.filter(w => generic.has(w) && w !== 'and') : [];
  const mentioned = key.length > 0 && a.text.split(/\n/).some(line => { const l = ' ' + norm(line) + ' ', has = w => l.includes(' ' + w + ' '); return key.every(has) && (!trade.length || trade.some(has)); });
  const names = a.text.split(/\n/).filter((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s+/, "").replace(/\*\*/g, "").split(/\s[–—-]\s|:\s|\s\(/)[0].trim()).filter((l) => l && l.length < 70 && /[A-Za-z]/.test(l)).slice(0, 8);
  return { ran: true, question: q, model: a.model, mentioned, named: names };
}

module.exports = function makeAudit({ store }) {
  const T = 'agency_leads', S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n), aeo = t => r => r.source === 'aeo' && t(r);
  async function run(b, ip) {
    if (S(b.company_site, 50)) return [400, { error: 'Try again.' }]; // bot trap
    const name = S(b.name, 80), email = S(b.email, 160).toLowerCase(), business = S(b.business, 120), city = S(b.city, 80), service = S(b.service, 80), phone = S(b.phone, 30);
    let url = S(b.url, 300); if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
    if (!business || !city || !service) return [400, { error: 'Add your business name, city and what you do.' }];
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return [400, { error: 'Enter a real email address.' }];
    if (b.consent !== true) return [400, { error: 'Confirm this is your business and that we may email you about it.' }];
    if (store.recent(T, 24, aeo(() => true)) >= 300 || store.recent(T, 24, aeo(r => ip && r.ip === ip)) >= 6 || store.recent(T, 24, aeo(r => r.email === email)) >= 3) return [429, { error: 'Daily audit limit reached. Try again tomorrow.' }];
    const [site, ai] = await Promise.all([
      url ? siteChecks(url, business, city).catch(e => ({ error: e.user || /^(Your website|That website|Only public|Too many)/.test(e.message) ? e.message : 'Your website could not be read.' })) : null,
      aiCheck(business, city, service, S(String(b.ai_text || '').replace(/\n/g, '\u2028'), 4000).replace(/\u2028/g, '\n'))
    ]);
    const notes = ['Free AI audit', url ? 'Website: ' + url : 'No website', site && site.results ? `Site score: ${site.score}/100` : site && site.error, ai.ran ? (ai.mentioned ? 'AI named them' : 'AI did not name them') : 'AI check did not run',
      site && site.results ? 'Needs work: ' + (site.results.filter(r => !r.pass).map(r => r.label).join('; ') || 'nothing') : ''].filter(Boolean).join('\n');
    await store.add(T, { name: name || business, business, email, phone: phone || null, city, trade: service, revenue: null, marketing_spend: null, notes, consent: true, qualified: true, slot: null, status: 'new', ip, source: 'aeo' });
    return [200, { business, city, service, site, ai, checked_at: new Date().toISOString() }];
  }
  async function handle(b, ip) {
    try { await store.load(); return await run(b && typeof b === 'object' ? b : {}, S(ip, 64) || null); }
    catch (e) { console.log('[audit] ' + e.message); return [500, { error: 'The audit is not available right now. Try again in a minute.' }]; }
  }
  return { handle };
};
