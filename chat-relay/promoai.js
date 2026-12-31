/* Promo Engine AI (promo/app.js) on the free HSW365 helper. POST /promo-ai {system, prompt, urls, temperature}, owner PIN needed.
 * Same reply shape as the old hosted "promo-ai" function: {text, sources, web}. The AI itself is CallTwin's (POST /ai on the relay in
 * MAIL_RELAY_URL). It has no live web search; pages given in urls are read here and handed to it. */
'use strict';
const web = require('./webfetch');
const decode = t => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&');
async function pageText(raw) {
  try {
    const r = await web.get(raw, { agent: 'HSW365 Promo Engine' }), h = r.text || '';
    const title = decode(((h.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim());
    const text = decode(h.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<h[1-3][^>]*>/gi, '\n# ').replace(/<(p|li|div|section|br|tr|button)[^>]*>/gi, '\n').replace(/<[^>]*>/g, ' '))
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 7000);
    return { uri: String(r.url), title, text: 'URL: ' + r.url + '\nHTTP STATUS: ' + r.status + '\nTITLE: ' + title + '\nVISIBLE TEXT:\n' + text };
  } catch (e) { return { text: 'URL: ' + String(raw).slice(0, 300) + '\nCOULD NOT BE READ. Do not guess what is on it.' }; }
}
module.exports = function makePromoAi({ ownerOk }) {
  async function handle(b, token) {
    if (ownerOk(token) !== true) return [401, { error: 'Owner PIN required. Sign in with your owner PIN.' }];
    const url = (process.env.MAIL_RELAY_URL || '').replace(/\/+$/, ''), key = process.env.MAIL_RELAY_TOKEN || '';
    if (!url || !key) return [503, { error: 'The AI is not connected yet.' }];
    b = b && typeof b === 'object' ? b : {};
    let prompt = String(b.prompt || '').slice(0, 40000), sources = [];
    if (!prompt) return [400, { error: 'prompt required' }];
    const pages = await Promise.all((Array.isArray(b.urls) ? b.urls : []).filter(u => typeof u === 'string' && u).slice(0, 3).map(pageText));
    if (pages.length) { prompt += '\n\nLIVE PAGE CONTENT (read just now, base your answer on this):\n' + pages.map(p => p.text).join('\n\n-----\n\n'); sources = pages.filter(p => p.uri).map(p => ({ title: p.title || p.uri, uri: p.uri })); }
    if (b.json !== false) prompt += '\nReturn a JSON object only.';
    try {
      const r = await fetch(url + '/ai', { method: 'POST', signal: AbortSignal.timeout(70000), headers: { 'Content-Type': 'application/json', 'x-relay-token': key },
        body: JSON.stringify({ system: String(b.system || '').slice(0, 20000), messages: [{ role: 'user', content: prompt }], max_tokens: 5000, json: b.json !== false, temperature: Number(b.temperature == null ? 0.9 : b.temperature), timeout_ms: 60000 }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.text) return [r.status === 429 ? 429 : 502, { error: d.error && r.status !== 401 ? d.error : 'The AI did not answer. Try again.' }];
      return [200, { text: d.text, sources, web: sources.length > 0, model: d.model }];
    } catch (e) { console.log('[promo-ai] ' + e.message); return [502, { error: 'The AI did not answer. Try again.' }]; }
  }
  return { handle };
};
