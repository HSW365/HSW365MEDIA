/* BookPub365 storage. Free and durable.
 *  GitHub vault (GITHUB_TOKEN + VAULT_REPO): the database (db.json) and every file live in a private GitHub repo.
 *    The repo is created private on first run if it does not exist. Files up to 50 MB.
 *  Local disk (no token): DATA_DIR on the server. Fine for preview; Render's free disk is wiped on restart.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN = process.env.GITHUB_TOKEN || '';
const VAULT = process.env.VAULT_REPO || 'HSW365/bookpub365-vault';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const GH = 'https://api.github.com';
const mode = TOKEN ? 'github' : 'local';

function safe(key) {
  const k = String(key).replace(/\\/g, '/').replace(/^\/+/, '');
  if (!/^[a-z0-9][a-z0-9/_.-]{0,200}$/i.test(k) || k.includes('..')) throw new Error('bad key');
  return k;
}

/* ---------------- GitHub ---------------- */
async function gh(method, url, body, accept) {
  const r = await fetch(url.startsWith('http') ? url : GH + url, {
    method,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'BookPub365',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r;
}
const shas = new Map();
let vaultReady = null;
function ensureVault() {
  if (!vaultReady) vaultReady = (async () => {
    const r = await gh('GET', '/repos/' + VAULT);
    if (r.ok) return true;
    if (r.status !== 404) throw new Error('vault check failed ' + r.status);
    const [owner, name] = VAULT.split('/');
    const me = await (await gh('GET', '/user')).json();
    const url = me && me.login && me.login.toLowerCase() === owner.toLowerCase() ? '/user/repos' : '/orgs/' + owner + '/repos';
    const c = await gh('POST', url, { name, private: true, auto_init: true, description: 'BookPub365 data (private). Do not make public.' });
    if (!c.ok) throw new Error('vault create failed ' + c.status);
    return true;
  })().catch((e) => { vaultReady = null; throw e; });
  return vaultReady;
}
async function ghGet(key) {
  await ensureVault();
  const r = await gh('GET', '/repos/' + VAULT + '/contents/' + encodeURI(key), null, 'application/vnd.github.raw+json');
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('read failed ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  return buf;
}
async function ghSha(key) {
  if (shas.has(key)) return shas.get(key);
  const r = await gh('GET', '/repos/' + VAULT + '/contents/' + encodeURI(key));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('stat failed ' + r.status);
  const j = await r.json();
  shas.set(key, j.sha);
  return j.sha;
}
async function ghPut(key, buf, msg) {
  await ensureVault();
  for (let attempt = 0; attempt < 3; attempt++) {
    const sha = await ghSha(key).catch(() => null);
    const r = await gh('PUT', '/repos/' + VAULT + '/contents/' + encodeURI(key), {
      message: msg || 'update ' + key, content: buf.toString('base64'), ...(sha ? { sha } : {}),
    });
    if (r.ok) { const j = await r.json(); shas.set(key, j.content && j.content.sha); return; }
    if (r.status === 409 || r.status === 422) { shas.delete(key); continue; }
    throw new Error('write failed ' + r.status);
  }
  throw new Error('write conflict');
}
async function ghDel(key) {
  const sha = await ghSha(key).catch(() => null);
  if (!sha) return;
  await gh('DELETE', '/repos/' + VAULT + '/contents/' + encodeURI(key), { message: 'remove ' + key, sha });
  shas.delete(key);
}

/* ---------------- Local ---------------- */
function lp(key) { return path.join(DATA_DIR, safe(key)); }
async function lGet(key) { try { return await fs.promises.readFile(lp(key)); } catch (e) { return null; } }
async function lPut(key, buf) { const p = lp(key); await fs.promises.mkdir(path.dirname(p), { recursive: true }); await fs.promises.writeFile(p, buf); }
async function lDel(key) { try { await fs.promises.unlink(lp(key)); } catch (e) {} }

/* ---------------- Files (cached in memory, small LRU) ---------------- */
const cache = new Map(); let cacheBytes = 0; const CACHE_MAX = 120 * 1048576;
function remember(key, buf) {
  if (!buf || buf.length > 40 * 1048576) return;
  if (cache.has(key)) cacheBytes -= cache.get(key).length;
  cache.set(key, buf); cacheBytes += buf.length;
  while (cacheBytes > CACHE_MAX && cache.size) { const [k, v] = cache.entries().next().value; cache.delete(k); cacheBytes -= v.length; }
}
async function getFile(key) {
  key = safe(key);
  if (cache.has(key)) { const b = cache.get(key); cache.delete(key); cache.set(key, b); return b; }
  const b = mode === 'github' ? await ghGet(key) : await lGet(key);
  remember(key, b);
  return b;
}
async function putFile(key, buf) {
  key = safe(key);
  if (mode === 'github') await ghPut(key, buf); else await lPut(key, buf);
  remember(key, buf);
}
async function delFile(key) {
  key = safe(key); cache.delete(key);
  if (mode === 'github') await ghDel(key); else await lDel(key);
}

/* ---------------- Database (one JSON document, serialized writes) ---------------- */
const DB_KEY = 'db/db.json';
function blank() { return { v: 1, users: {}, emails: {}, books: {}, orders: {}, payouts: {}, series: {}, events: [] }; }
let db = null; let loading = null; let saving = Promise.resolve(); let dirty = false; let timer = null;
async function load() {
  if (db) return db;
  if (!loading) loading = (async () => {
    const b = mode === 'github' ? await ghGet(DB_KEY) : await lGet(DB_KEY);
    db = Object.assign(blank(), b ? JSON.parse(b.toString('utf8')) : {});
    return db;
  })().catch((e) => { loading = null; throw e; });
  return loading;
}
function flush() {
  if (!dirty) return saving;
  dirty = false;
  const snap = Buffer.from(JSON.stringify(db));
  saving = saving.then(() => (mode === 'github' ? ghPut(DB_KEY, snap, 'db') : lPut(DB_KEY, snap)))
    .catch((e) => { console.log('[store] db save failed: ' + e.message); dirty = true; schedule(); });
  return saving;
}
function schedule() { clearTimeout(timer); timer = setTimeout(flush, 1500); }
function save(now) { dirty = true; if (now) { clearTimeout(timer); return flush(); } schedule(); return Promise.resolve(); }
function id(n) { return crypto.randomBytes(n || 9).toString('base64url'); }

module.exports = { mode, VAULT, load, save, flush, getFile, putFile, delFile, id };
