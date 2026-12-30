/* Reads public web pages for the site checks (orders.js, audit.js). Public addresses only: the address is checked when the
 * connection opens, on every redirect, so a name cannot pass the check and then point inside the network. */
'use strict';
const dns = require('dns'), http = require('http'), https = require('https');

function isPrivate(ip) {
  const p = ip.split('.').map(Number);
  return p[0] === 0 || p[0] === 10 || p[0] === 127 || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && (p[1] === 168 || p[1] === 0)) || (p[0] === 198 && (p[1] === 18 || p[1] === 19)) || p[0] >= 224;
}
function publicLookup(host, opts, cb) {
  dns.lookup(host, { family: 4, all: true }, (e, list) => {
    if (e) return cb(new Error('That website could not be reached.'));
    if (!list.length || list.some(a => isPrivate(a.address))) return cb(new Error('Only public website addresses are supported.'));
    return opts && opts.all ? cb(null, list) : cb(null, list[0].address, 4);
  });
}
const userError = m => Object.assign(new Error(m), { user: true, status: 400 });
function target(raw) {
  let u; try { u = new URL(raw); } catch (e) { throw userError('That website address does not look right.'); }
  const h = u.hostname.toLowerCase();
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && u.port !== '80' && u.port !== '443') || !h.includes('.') || /[:\[]/.test(h) || /^[\d.]+$/.test(h) || /\.(local|internal|localhost)$/.test(h)) throw userError('Only public website addresses are supported.');
  return u;
}
function once(u, signal, agent, max) {
  return new Promise((resolve, reject) => {
    const rq = (u.protocol === 'https:' ? https : http).get(u, { lookup: publicLookup, signal, headers: { 'User-Agent': agent, Accept: 'text/html,*/*', 'Accept-Encoding': 'identity' } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) { r.resume(); return resolve({ next: r.headers.location }); }
      let text = ''; r.setEncoding('utf8');
      r.on('data', c => { text += c; if (text.length > max) { r.destroy(); resolve({ status: r.statusCode, text }); } });
      r.on('end', () => resolve({ status: r.statusCode, text })); r.on('error', reject);
    });
    rq.on('error', reject);
  });
}
/** Returns {url, status, text}. Follows up to 4 redirects. */
async function get(raw, { agent = 'HSW365 website check', max = 1e6, ms = 8000 } = {}) {
  let u = target(raw); const signal = AbortSignal.timeout(ms);
  for (let hop = 0; hop < 5; hop++) {
    const r = await once(u, signal, agent, max);
    if (!r.next) return { url: u, status: r.status, text: r.text };
    u = target(new URL(r.next, u).toString());
  }
  throw new Error('Too many redirects.');
}
module.exports = { get, target };
