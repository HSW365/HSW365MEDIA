/* Tiny state store for HSW365 Stream: owner PIN + stream destinations.
 * Primary: Render Key Value (Valkey/Redis protocol, internal URL in KV_URL).
 * Backup: env STATE_BACKUP (AES-256-GCM ciphertext, key = SHA-256 of TOKEN_SECRET) so a Key Value restart loses nothing.
 * Every change logs one "STATE_BACKUP <ciphertext>" line; copy it into the env var to make it permanent.
 */
'use strict';
const net = require('net');
const crypto = require('crypto');

const KV_URL = process.env.KV_URL || '';
const SECRET = process.env.TOKEN_SECRET || '';
const KEY = 'hsw365stream:state';
let state = null;

function encKey() { return crypto.createHash('sha256').update('state:' + SECRET).digest(); }
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64url');
}
function open(b64) {
  const buf = Buffer.from(String(b64 || ''), 'base64url');
  if (buf.length < 29) return null;
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
}

/* Minimal RESP client: one command per connection (low traffic, keeps it simple and robust). */
function kv(args) {
  return new Promise((resolve, reject) => {
    if (!KV_URL) return reject(new Error('no KV_URL'));
    const u = new URL(KV_URL);
    const sock = net.connect({ host: u.hostname, port: Number(u.port || 6379) });
    let buf = Buffer.alloc(0); let done = false;
    const t = setTimeout(() => { if (!done) { done = true; sock.destroy(); reject(new Error('kv timeout')); } }, 5000);
    const cmd = (a) => '*' + a.length + '\r\n' + a.map(x => { const s = String(x); return '$' + Buffer.byteLength(s) + '\r\n' + s + '\r\n'; }).join('');
    sock.on('connect', () => {
      let out = '';
      if (u.password) out += cmd(u.username ? ['AUTH', decodeURIComponent(u.username), decodeURIComponent(u.password)] : ['AUTH', decodeURIComponent(u.password)]);
      out += cmd(args);
      sock.write(out);
    });
    const need = u.password ? 2 : 1;
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const replies = []; let i = 0;
      while (i < buf.length) {
        const nl = buf.indexOf('\r\n', i); if (nl < 0) break;
        const type = String.fromCharCode(buf[i]); const head = buf.toString('utf8', i + 1, nl);
        if (type === '$') {
          const n = Number(head);
          if (n < 0) { replies.push(null); i = nl + 2; continue; }
          if (buf.length < nl + 2 + n + 2) break;
          replies.push(buf.toString('utf8', nl + 2, nl + 2 + n)); i = nl + 2 + n + 2;
        } else if (type === '-') { replies.push(new Error(head)); i = nl + 2; }
        else { replies.push(head); i = nl + 2; }
      }
      if (replies.length >= need && !done) {
        done = true; clearTimeout(t); sock.end();
        const r = replies[need - 1];
        r instanceof Error ? reject(r) : resolve(r);
      }
    });
    sock.on('error', (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}

function blank() { return { v: 1, pinHash: '', pinSalt: '', dests: {} }; }

/* Read with a few tries: right after a cold start the first connection can fail. */
async function kvGet(key) {
  let err = null;
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise(r => setTimeout(r, 400 * i));
    try { return await kv(['GET', key]); } catch (e) { err = e; if (!KV_URL) break; }
  }
  throw err;
}

async function load() {
  if (state) return state;
  let s = null, readErr = null;
  try { const raw = await kvGet(KEY); if (raw) s = open(raw); } catch (e) { readErr = e; console.log('[store] kv read failed: ' + e.message); }
  if (!s && process.env.STATE_BACKUP) {
    try { s = open(process.env.STATE_BACKUP); console.log('[store] restored from STATE_BACKUP'); } catch (e) { console.log('[store] backup unreadable'); }
    if (s) { try { await kv(['SET', KEY, seal(s)]); } catch (e) {} }
  }
  // Storage could not be read: never act as if no PIN was ever saved (the next save would wipe the real one).
  if (!s && readErr && KV_URL) throw new Error('Waking up. Try again in a minute.');
  state = Object.assign(blank(), s || {});
  console.log('[store] loaded, owner PIN saved: ' + !!state.pinHash);
  if (process.env.STATE_BACKUP) {
    let ok = false; try { ok = !!open(process.env.STATE_BACKUP).pinHash; } catch (e) {}
    console.log('[store] STATE_BACKUP has the owner PIN: ' + ok);
  }
  return state;
}
async function save() {
  const sealed = seal(state);
  try { await kv(['SET', KEY, sealed]); } catch (e) { console.log('[store] kv write failed: ' + e.message); }
  console.log('STATE_BACKUP ' + sealed);
}
async function ping() { try { return (await kv(['PING'])) === 'PONG'; } catch (e) { return false; } }
module.exports = { kvGet, load, save, ping, get: () => state, kv, seal, open };
