'use strict';
const crypto = require('crypto');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents) => (cents === 0 ? 'Free' : '$' + (cents / 100).toFixed(2).replace(/\.00$/, ''));
const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'book';
function eq(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
function hashPw(pw, salt) { return crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'); }

function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function setCookie(res, name, value, days) {
  const parts = [name + '=' + encodeURIComponent(value), 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure'];
  parts.push(days === 0 ? 'Max-Age=0' : 'Max-Age=' + Math.round((days || 90) * 86400));
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [].concat(prev || [], parts.join('; ')));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const b = await readBody(req, 200000); try { return JSON.parse(b.toString('utf8') || '{}'); } catch (e) { return {}; } }

/* A cover drawn in type when the author has not uploaded one: palette picked from the book id. */
const PALETTES = [
  ['#0f5c5c', '#f3ede2', '#ff4d2e'], ['#1b1a3a', '#e9e3ff', '#ffb84d'], ['#5a1424', '#ffe9e0', '#ffd166'],
  ['#14281d', '#e7f5e9', '#9be564'], ['#232323', '#f3ede2', '#ff4d2e'], ['#0b2545', '#e0ecff', '#7fd1ff'],
  ['#3b1f5c', '#f4e9ff', '#ff7ab6'], ['#6b3a12', '#fff1de', '#ffe08a'],
];
function palette(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTES[h % PALETTES.length]; }

module.exports = { esc, money, slugify, eq, hashPw, cookies, setCookie, readBody, readJson, palette };
