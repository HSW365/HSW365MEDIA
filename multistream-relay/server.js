/* HSW365 Stream multistream relay.
 * The HSW365 Stream studio page sends one H.264 stream over a secure WebSocket.
 * This server copies the video (no re-encode), converts audio to AAC once, and pushes the
 * same stream to every enabled destination (YouTube, Twitch, Kick, custom) at the same time.
 * Stream keys never touch the browser: they are read server-side from the stream-dest function.
 * Env: PORT, RELAY_SECRET, DEST_URL (stream-dest function), PIN_URL (owner-pin function).
 */
'use strict';
const http = require('http');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 10000);
const FN = 'https://lsxdlmrjrcivxwgfkpop.supabase.co/functions/v1/';
const DEST_URL = process.env.DEST_URL || FN + 'stream-dest';
const PIN_URL = process.env.PIN_URL || FN + 'owner-pin';
const RELAY_SECRET = process.env.RELAY_SECRET || '';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const ORIGINS = (process.env.ALLOW_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const MAX_BUFFER = 24 * 1024 * 1024;

let session = null; // one live broadcast at a time (owner only)

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json().catch(() => ({}));
}
async function ownerOk(token) {
  if (!token) return false;
  try { return !!(await post(PIN_URL, { a: 'verify', token })).ok; } catch (e) { return false; }
}
async function destinations() {
  if (!RELAY_SECRET) throw new Error('Relay is not configured.');
  const r = await post(DEST_URL, { a: 'relay', secret: RELAY_SECRET });
  if (!r.ok) throw new Error(r.error || 'Could not load destinations.');
  return (r.destinations || []).filter(d => d.enabled && d.server && d.key);
}
function targetUrl(d) {
  let s = String(d.server).trim().replace(/\/+$/, '');
  return s + '/' + String(d.key).trim();
}
function teeEscape(u) { return u.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\[/g, '\\[').replace(/\]/g, '\\]'); }
function redact(line, dests) {
  let out = line;
  for (const d of dests) if (d.key && String(d.key).trim()) out = out.split(String(d.key).trim()).join('****');
  return out;
}

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }

function startFfmpeg(dests, ws, onStats, fmt) {
  const outs = dests.map(d => '[f=flv:onfail=ignore:flvflags=no_duration_filesize]' + teeEscape(d.file || targetUrl(d))).join('|');
  // MP4 input (Safari/iPhone) carries an 'avc1' tag the tee muxer can't hand to FLV, so it is first remuxed to FLV.
  let pre = null;
  if (fmt === 'mp4') {
    pre = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-fflags', '+genpts', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-f', 'flv', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    pre.stderr.on('data', c => console.log('[pre]', redact(c.toString().trim(), dests)));
    pre.stdin.on('error', () => {});
  }
  const args = pre ? [
    '-hide_banner', '-loglevel', 'warning', '-stats', '-stats_period', '2',
    '-f', 'flv', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-f', 'tee', outs
  ] : [
    '-hide_banner', '-loglevel', 'warning', '-stats', '-stats_period', '2',
    '-fflags', '+genpts', '-thread_queue_size', '1024',
    '-i', 'pipe:0',
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
    '-flags', '+global_header',
    '-f', 'tee', outs
  ];
  const ff = spawn(FFMPEG, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  const state = {};
  dests.forEach(d => { state[d.id] = 'connecting'; });
  let buf = '';
  ff.stderr.on('data', chunk => {
    buf += chunk.toString();
    const parts = buf.split(/\r|\n/); buf = parts.pop();
    for (const raw of parts) {
      const line = raw.trim(); if (!line) continue;
      const m = /time=\s*([\d:.]+).*?speed=\s*([\d.]+)x/.exec(line);
      if (m) {
        for (const id in state) if (state[id] === 'connecting') state[id] = 'live';
        if (onStats) onStats(m[1], +m[2]);
        send(ws, { type: 'stats', time: m[1], speed: +m[2], dests: state });
        continue;
      }
      if (/^size=/.test(line)) continue;
      const safe = redact(line, dests);
      for (const d of dests) {
        const host = (() => { try { return new URL(d.server).host; } catch (e) { return ''; } })();
        if (d.key && ((host && line.includes(host)) || line.includes(String(d.key).trim()))) {
          if (/error|failed|refused|timed out|broken pipe|i\/o/i.test(line)) state[d.id] = 'error';
        }
      }
      console.log('[ffmpeg]', safe);
      send(ws, { type: 'log', line: safe.slice(0, 300), dests: state });
    }
  });
  ff.stdin.on('error', () => {});
  if (pre) {
    pre.stdout.pipe(ff.stdin);
    pre.on('exit', () => { try { ff.stdin.end(); } catch (e) {} });
    ff.on('exit', () => { try { pre.kill('SIGKILL'); } catch (e) {} });
    // Callers write to and end ff.stdin; route that to the pre stage instead.
    const input = pre.stdin;
    return { ff: new Proxy(ff, { get: (t, k) => k === 'stdin' ? input : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }), state };
  }
  return { ff, state };
}

const server = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.url.startsWith('/health') || req.url === '/') {
    res.writeHead(200, cors);
    return res.end(JSON.stringify({ ok: true, service: 'hsw365-multistream', live: !!session, since: session ? session.started : null, configured: !!RELAY_SECRET }));
  }
  res.writeHead(404, cors); res.end('{"ok":false}');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/live') { socket.destroy(); return; }
  const origin = req.headers.origin || '';
  if (ORIGINS.length && !ORIGINS.includes(origin)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => onLive(ws, url));
});

async function onLive(ws, url) {
  // first message must be {type:"start", token, only:[ids]}
  let started = false, ff = null, st = null, dests = [], bytes = 0, closed = false;
  const hello = setTimeout(() => { if (!started) ws.close(4001, 'No start'); }, 15000);
  const stop = (why) => {
    if (closed) return; closed = true;
    clearTimeout(hello);
    if (ff) {
      try { ff.stdin.end(); } catch (e) {}
      const p = ff; setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} }, 4000);
    }
    if (session && session.ws === ws) session = null;
    console.log('[live] stopped:', why, 'bytes', bytes);
  };
  ws.on('close', () => stop('socket closed'));
  ws.on('error', () => stop('socket error'));
  ws.on('message', async (data, isBinary) => {
    if (!isBinary) {
      let msg = {}; try { msg = JSON.parse(data.toString()); } catch (e) {}
      if (msg.type === 'ping') return send(ws, { type: 'pong', t: msg.t });
      if (msg.type === 'dryend' && ff) { try { ff.stdin.end(); } catch (e) {} return; }
      if (msg.type === 'stop') { send(ws, { type: 'ended' }); return ws.close(1000, 'stopped'); }
      if (msg.type === 'start' && !started && msg.dry) return dryRun(ws, () => { started = true; clearTimeout(hello); }, f => { ff = f; }, msg.fmt);
      if (msg.type === 'start' && !started) {
        if (!(await ownerOk(msg.token))) { send(ws, { type: 'error', error: 'Owner sign-in expired. Sign in with your PIN again.' }); return ws.close(4003, 'auth'); }
        try { dests = await destinations(); } catch (e) { send(ws, { type: 'error', error: e.message }); return ws.close(4004, 'dest'); }
        if (Array.isArray(msg.only) && msg.only.length) dests = dests.filter(d => msg.only.includes(d.id));
        if (!dests.length) { send(ws, { type: 'error', error: 'No destinations turned on. Add your stream keys first.' }); return ws.close(4005, 'none'); }
        if (session && session.ws !== ws) { try { send(session.ws, { type: 'error', error: 'A new broadcast took over.' }); session.ws.close(4009, 'replaced'); } catch (e) {} }
        session = { ws, started: new Date().toISOString() };
        const r = startFfmpeg(dests, ws, null, msg.fmt); ff = r.ff; st = r.state;
        ff.on('exit', (code) => { send(ws, { type: 'ffmpeg-exit', code, dests: st }); if (!closed) ws.close(4010, 'encoder stopped'); });
        started = true; clearTimeout(hello);
        send(ws, { type: 'ready', dests: dests.map(d => ({ id: d.id, label: d.label })) });
        console.log('[live] started to', dests.map(d => d.id).join(','));
      }
      return;
    }
    if (!started || !ff || closed) return;
    bytes += data.length;
    if (ff.stdin.writableLength > MAX_BUFFER) { send(ws, { type: 'warn', warn: 'Relay is behind. Lower the quality.' }); return; }
    ff.stdin.write(data);
  });
}

// Setup check: no sign-in, no destinations. Takes up to 20 s of the browser's stream, writes it to a temp
// file, then reports codec, keyframe spacing and how much spare CPU the relay has. Nothing is published.
let dryBusy = false;
function dryRun(ws, markStarted, setFf, fmt) {
  if (dryBusy || session) { send(ws, { type: 'error', error: 'Relay is busy. Try the check again in a minute.' }); return ws.close(4008, 'busy'); }
  dryBusy = true; markStarted();
  const file = '/tmp/hsw-dry-' + Date.now() + '.flv';
  let speeds = [], lastTime = '0', ticks = 0; const t0 = Date.now();
  const r = startFfmpeg([{ id: 'check', label: 'Setup check', file, key: '' }], ws, (t, sp) => { lastTime = t; speeds.push(sp); }, fmt);
  const cpuPoll = setInterval(() => {
    try { const f = require('fs').readFileSync('/proc/' + r.ff.pid + '/stat', 'utf8').split(') ')[1].split(' '); ticks = (+f[11]) + (+f[12]); } catch (e) {}
  }, 1000);
  setFf(r.ff);
  send(ws, { type: 'ready', dry: true, dests: [{ id: 'check', label: 'Setup check' }] });
  const limit = setTimeout(() => { try { r.ff.stdin.end(); } catch (e) {} }, 20000);
  r.ff.removeAllListeners('exit');
  r.ff.on('exit', () => {
    clearTimeout(limit); clearInterval(cpuPoll);
    const wall = (Date.now() - t0) / 1000;
    const probe = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height:packet=pts_time,flags', '-of', 'json', file]);
    let out = ''; probe.stdout.on('data', c => out += c);
    probe.on('exit', () => {
      let report = { type: 'report' };
      try {
        const j = JSON.parse(out); const v = (j.streams || [])[0] || {};
        const keys = (j.packets || []).filter(p => /K/.test(p.flags || '')).map(p => +p.pts_time);
        const gaps = keys.slice(1).map((k, i) => k - keys[i]);
        report.codec = v.codec_name; report.width = v.width; report.height = v.height;
        report.seconds = (j.packets || []).length ? +(j.packets[j.packets.length - 1].pts_time || 0) : 0;
        report.keyframeEvery = gaps.length ? +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(2) : null;
        report.keyframes = keys.length;
      } catch (e) { report.error = 'Could not read the test stream.'; }
      const tail = speeds.slice(2);
      report.speed = tail.length ? +(tail.reduce((a, b) => a + b, 0) / tail.length).toFixed(2) : null;
      report.cpuPercent = wall > 0 ? +((ticks / 100) / wall * 100).toFixed(1) : null;
      report.time = lastTime;
      send(ws, report);
      require('fs').unlink(file, () => {});
      dryBusy = false;
      try { ws.close(1000, 'check done'); } catch (e) {}
    });
  });
  ws.on('close', () => { try { r.ff.stdin.end(); } catch (e) {} setTimeout(() => { dryBusy = false; }, 30000); });
}

server.listen(PORT, () => console.log('HSW365 multistream relay on :' + PORT));
