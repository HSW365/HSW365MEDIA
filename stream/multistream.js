/* HSW365 Stream Multistream Studio.
 * One stream from this browser -> HSW365 relay (Render) -> YouTube + Twitch + Kick at the same time.
 * Video is encoded once here as H.264; the relay copies it to every platform without re-encoding.
 * Stream keys live server-side (HSW365 owner service). This page only ever sees the last 4 characters.
 */
(function () {
  'use strict';
  var RELAY = (window.HSW_RELAY || 'https://hsw365-multistream.onrender.com').replace(/\/$/, '');
  var WS_URL = RELAY.replace(/^http/, 'ws') + '/live';
  var DEST_API = 'https://hsw365-chat.onrender.com/dest';
  var META = {
    youtube: { name: 'YouTube', server: 'rtmp://a.rtmp.youtube.com/live2', link: 'https://studio.youtube.com/', ph: 'xxxx-xxxx-xxxx-xxxx-xxxx' },
    twitch: { name: 'Twitch', server: 'rtmp://live.twitch.tv/app', link: 'https://dashboard.twitch.tv/settings/stream', ph: 'live_...' },
    kick: { name: 'Kick', server: '', link: 'https://kick.com/dashboard/settings/stream', ph: 'sk_...' },
    custom: { name: 'Other (custom RTMP)', server: '', link: '', ph: 'Stream key' }
  };
  var QUALITY = {
    '720': { w: 1280, h: 720, fps: 30, vbps: 3500000 },
    '1080': { w: 1920, h: 1080, fps: 30, vbps: 5000000 },
    '1080h': { w: 1920, h: 1080, fps: 60, vbps: 6000000 }
  };
  var MIMES = ['video/x-matroska;codecs=avc1,opus', 'video/webm;codecs=h264,opus', 'video/webm;codecs=avc1,opus', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/x-matroska;codecs=avc1', 'video/mp4;codecs=avc1', 'video/mp4'];

  var $ = function (id) { return document.getElementById(id); };
  var S = { dests: [], media: null, videoTrack: null, audio: null, extra: [], rec: null, ws: null, live: false, checking: false,
    startedAt: 0, sent: 0, lastSent: 0, retries: 0, wantLive: false, clockT: null, upT: null, relayOk: false };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function note(text, kind) { $('msg').innerHTML = text ? '<div class="note ' + (kind || '') + '">' + text + '</div>' : ''; }
  function log(line) { var l = $('log'); l.textContent = (line + '\n' + l.textContent).slice(0, 4000); }
  function token() { return window.HSW_OWNER_TOKEN || null; }
  function api(body) {
    body.token = token();
    return fetch(DEST_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); }).catch(function () { return { ok: false, error: 'No connection.' }; });
  }
  function fmtTime(s) { s = Math.max(0, Math.floor(s)); var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return [h, m, x].map(function (n) { return String(n).padStart(2, '0'); }).join(':'); }

  /* ---------- Owner gate ---------- */
  function showApp(on) {
    S.owner = !!on;
    if (on) loadDests();
    else { S.dests = []; $('dests').innerHTML = '<div class="dest" style="text-align:center;padding:26px"><b style="font:800 20px/1.2 var(--display);text-transform:uppercase">Owner only</b><p class="sub" style="margin:8px 0 14px">Sign in with your owner PIN to add stream keys and go live.</p><button class="btn go" type="button" id="destSignIn">Owner sign in</button></div>'; $('destSignIn').onclick = function () { if (window.hswOwner) window.hswOwner.open(); }; }
    syncButtons();
  }
  function initGate() {
    $('gateBtn').onclick = function () { if (window.hswOwner) window.hswOwner.open(); };
    window.addEventListener('hsw-owner', function (e) { showApp(!!(e.detail && e.detail.owner)); });
    var ready = window.HSW_OWNER_READY || Promise.resolve(!!window.HSW_OWNER);
    ready.then(function (ok) { showApp(!!ok || !!window.HSW_OWNER); });
  }

  /* ---------- Relay health (wakes a sleeping free instance) ---------- */
  function pingRelay() {
    var p = $('relayPill');
    fetch(RELAY + '/health', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      S.relayOk = !!j.ok && j.configured;
      p.className = 'pill ' + (S.live ? 'live' : S.relayOk ? 'ok' : 'warn');
      p.lastChild.textContent = S.live ? 'Live' : S.relayOk ? 'Relay ready' : 'Relay not set up';
      $('sRelay').textContent = S.relayOk ? (j.live && !S.live ? 'Busy' : 'Ready') : 'Off';
      syncButtons();
    }).catch(function () {
      S.relayOk = false; p.className = 'pill warn'; p.lastChild.textContent = 'Waking relay...'; $('sRelay').textContent = 'Waking';
      syncButtons(); setTimeout(pingRelay, 5000);
    });
  }

  /* ---------- Destinations ---------- */
  function loadDests() {
    api({ a: 'list' }).then(function (r) {
      if (!r.ok) { if (r.auth === false) showApp(false); $('dests').innerHTML = '<div class="note err">' + esc(r.error || 'Could not load destinations.') + '</div>'; return; }
      S.dests = r.destinations || []; renderDests(); syncButtons();
    });
  }
  function renderDests() {
    $('dests').innerHTML = S.dests.map(function (d) {
      var m = META[d.id] || {}; var server = d.server || m.server || '';
      return '<div class="dest" data-id="' + d.id + '">' +
        '<div class="dh"><label class="sw" title="Send to ' + esc(m.name) + '"><input type="checkbox" class="en"' + (d.enabled ? ' checked' : '') + '><span></span></label><b>' + esc(m.name || d.label) + '</b>' +
        '<span class="pill st"><i></i><span>' + (d.enabled ? 'On' : 'Off') + '</span></span></div>' +
        '<div class="dbody">' +
        '<div><label class="f">Server URL</label><input type="url" class="srv" value="' + esc(server) + '" placeholder="' + (d.id === 'kick' ? 'rtmps://....global-contribute.live-video.net/app' : 'rtmp://...') + '" autocomplete="off" spellcheck="false"></div>' +
        '<div><label class="f">Stream key</label><input type="password" class="key" placeholder="' + esc(d.hasKey ? 'Saved ' + d.keyHint + ' (paste a new one to replace)' : m.ph) + '" autocomplete="new-password" spellcheck="false"></div>' +
        '<div class="dfoot"><button class="btn sm save" type="button">Save</button>' + (d.hasKey ? '<button class="btn sm ghost clr" type="button">Remove key</button>' : '') +
        '<span class="saved"></span>' + (m.link ? '<span class="hint" style="margin-left:auto"><a href="' + m.link + '" target="_blank" rel="noopener">Open ' + esc(m.name) + ' settings</a></span>' : '') + '</div>' +
        '</div></div>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('.dest'), function (el) {
      var id = el.getAttribute('data-id');
      var save = function (enabledOverride) {
        var en = el.querySelector('.en'), out = el.querySelector('.saved');
        var body = { a: 'save', id: id, server: el.querySelector('.srv').value, key: el.querySelector('.key').value, enabled: enabledOverride == null ? en.checked : enabledOverride };
        out.textContent = 'Saving...'; out.style.color = '';
        api(body).then(function (r) {
          if (!r.ok) { out.textContent = r.error || 'Not saved'; out.style.color = '#fca5a5'; if (enabledOverride === true) en.checked = false; return; }
          out.textContent = 'Saved'; setTimeout(loadDests, 700);
        });
      };
      el.querySelector('.save').onclick = function () { save(null); };
      el.querySelector('.en').onchange = function (e) { save(e.target.checked); };
      var c = el.querySelector('.clr'); if (c) c.onclick = function () { if (!confirm('Remove the saved ' + META[id].name + ' stream key?')) return; api({ a: 'clear', id: id }).then(loadDests); };
    });
  }
  function enabledDests() { return S.dests.filter(function (d) { return d.enabled && d.hasKey && d.server; }); }

  /* ---------- Sources ---------- */
  function listDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then(function (list) {
      var cams = list.filter(function (d) { return d.kind === 'videoinput'; }), mics = list.filter(function (d) { return d.kind === 'audioinput'; });
      var cSel = $('cam'), mSel = $('mic'), cv = cSel.value, mv = mSel.value;
      cSel.innerHTML = cams.map(function (d, i) { return '<option value="' + esc(d.deviceId) + '">' + esc(d.label || 'Camera ' + (i + 1)) + '</option>'; }).join('') || '<option value="">No camera found</option>';
      var obs = cams.filter(function (d) { return /obs/i.test(d.label); })[0];
      if (cv) cSel.value = cv; else if (obs) cSel.value = obs.deviceId;
      mSel.innerHTML = '<option value="">No microphone</option>' + mics.map(function (d, i) { return '<option value="' + esc(d.deviceId) + '">' + esc(d.label || 'Microphone ' + (i + 1)) + '</option>'; }).join('');
      if (mv) mSel.value = mv; else if (mics.length) mSel.value = (mics[0].deviceId || '');
    });
  }
  function stopMedia() {
    [S.media].concat(S.extra).forEach(function (m) { if (m) m.getTracks().forEach(function (t) { t.stop(); }); });
    S.media = null; S.extra = []; S.videoTrack = null;
    if (S.audio) { try { S.audio.ctx.close(); } catch (e) {} S.audio = null; }
    $('preview').srcObject = null; $('stageEmpty').classList.remove('hidden');
  }
  function canScreen() { return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia); }
  function canCam() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }
  // Try the best settings first, then plain settings, so odd cameras, drivers and browsers still work.
  async function tryAll(fn, list) {
    var last;
    for (var i = 0; i < list.length; i++) { try { return await fn(list[i]); } catch (e) { last = e; if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) break; } }
    throw last;
  }
  function screenAudio() { return { echoCancellation: false, noiseSuppression: false, autoGainControl: false }; }
  async function getScreen(q, wantAudio) {
    if (!canScreen()) { var e = new Error('noscreen'); e.name = 'NoScreen'; throw e; }
    var v = { width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: q.fps } };
    return tryAll(function (o) { return navigator.mediaDevices.getDisplayMedia(o); }, [
      { video: v, audio: wantAudio ? screenAudio() : false, systemAudio: 'include', selfBrowserSurface: 'exclude' },
      { video: true, audio: !!wantAudio },
      { video: true }
    ]);
  }
  async function getCamera(q, camId) {
    if (!canCam()) { var e = new Error('nocam'); e.name = 'NoCam'; throw e; }
    var id = camId ? { exact: camId } : undefined;
    return tryAll(function (o) { return navigator.mediaDevices.getUserMedia(o); }, [
      { video: { deviceId: id, width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: q.fps } }, audio: false },
      { video: { deviceId: id }, audio: false },
      { video: true, audio: false }
    ]);
  }
  function sourceError(e) {
    var n = e && e.name;
    if (n === 'NoScreen') return 'This browser can\'t share a screen. Open this page on your PC in Google Chrome or Microsoft Edge, or pick <b>Camera or OBS Virtual Camera</b>.';
    if (n === 'NoCam') return 'This browser can\'t use a camera here. Open this page in Google Chrome or Microsoft Edge.';
    if (n === 'NotAllowedError') return $('src').value === 'screen'
      ? 'Screen sharing was cancelled or blocked. Click <b>Start source</b> again, pick your screen or game window in the pop-up, and click <b>Share</b>. If no pop-up shows, click the lock icon by the address bar and allow screen sharing.'
      : 'Camera was blocked. Click the camera icon or lock icon by the address bar, choose <b>Allow</b>, then click <b>Start source</b> again.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera found. In OBS, click <b>Start Virtual Camera</b>, then click <b>Start source</b> again. If you just installed OBS, close and reopen the browser.';
    if (n === 'NotReadableError' || n === 'TrackStartError') return 'Another app is using that camera. Close Zoom, Teams or the Windows Camera app, or pick <b>OBS Virtual Camera</b>, then try again.';
    return 'Could not start that source (' + esc(n || 'error') + (e && e.message ? ': ' + esc(e.message) : '') + ').';
  }
  async function buildSource() {
    stopMedia();
    var q = QUALITY[$('quality').value], src = $('src').value, audioStreams = [], video;
    note('Starting ' + (src === 'screen' ? 'screen share' : src === 'camera' ? 'camera' : 'test pattern') + '...', '');
    if (src === 'test') {
      video = testPattern(q); audioStreams.push(video);
    } else if (src === 'screen') {
      video = await getScreen(q, $('sysAudio').checked);
      if ($('sysAudio').checked && !video.getAudioTracks().length) note('Sharing started without computer sound. To add it, share your <b>Entire screen</b> and turn on <b>Share system audio</b>.', 'warnn');
      if (video.getAudioTracks().length) audioStreams.push(video);
    } else {
      // Ask for computer sound first, while the click is still fresh (the browser only allows it right after a click).
      if ($('sysAudio').checked && canScreen()) {
        try {
          var sys = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: screenAudio(), systemAudio: 'include' });
          sys.getVideoTracks().forEach(function (t) { t.stop(); });
          if (sys.getAudioTracks().length) { S.extra.push(sys); audioStreams.push(sys); }
          else note('Computer sound was not shared. In the pop-up, pick <b>Entire screen</b> and turn on <b>Share system audio</b>.', 'warnn');
        } catch (e) { /* skipped: camera still starts */ }
      }
      video = await getCamera(q, $('cam').value);
      // A picked character replaces the camera picture before anything is sent.
      if (window.HSWChar && HSWChar.current()) { S.extra.push(video); video = new MediaStream([HSWChar.wrap(video.getVideoTracks()[0], { fps: q.fps })]); }
      // LiveFace365 look: applied to the camera picture before it is streamed (can change while live).
      if (window.HSWLook) { if (S.extra.indexOf(video) < 0) S.extra.push(video); video = new MediaStream([HSWLook.wrap(video.getVideoTracks()[0], q.fps)]); }
    }
    var micId = $('mic').value;
    if (micId !== '' && canCam()) {
      try {
        var mic = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: micId && micId !== 'default' ? { exact: micId } : undefined, echoCancellation: true, noiseSuppression: true } })
          .catch(function () { return navigator.mediaDevices.getUserMedia({ audio: true }); });
        S.extra.push(mic); audioStreams.push(mic);
      } catch (e) { note('Microphone blocked. Allow it by the address bar to add your voice.', 'warnn'); }
    }
    // Mix every audio source into one track. A silent track keeps the platforms happy when there is no sound.
    var AC = window.AudioContext || window.webkitAudioContext;
    var ctx; try { ctx = new AC({ sampleRate: 48000 }); } catch (e) { ctx = new AC(); }
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) {} }
    var dest = ctx.createMediaStreamDestination(), analyser = ctx.createAnalyser(); analyser.fftSize = 512;
    var osc = ctx.createOscillator(); var g0 = ctx.createGain(); g0.gain.value = 0; osc.connect(g0).connect(dest); osc.start();
    audioStreams.forEach(function (s) { try { var n = ctx.createMediaStreamSource(new MediaStream(s.getAudioTracks())); n.connect(dest); n.connect(analyser); } catch (e) {} });
    S.audio = { ctx: ctx, dest: dest, analyser: analyser };
    S.media = video; S.videoTrack = video.getVideoTracks()[0];
    if (!S.videoTrack) throw new Error('No video came from that source.');
    if ('contentHint' in S.videoTrack) S.videoTrack.contentHint = 'motion';
    S.videoTrack.addEventListener('ended', function () { if (S.live) { note('Your video source stopped sharing. Stream ended.', 'err'); endLive(); } else { stopMedia(); note('Source stopped. Click <b>Start source</b> to pick it again.', ''); } syncButtons(); });
    var pv = $('preview'); pv.srcObject = new MediaStream([S.videoTrack]); try { await pv.play(); } catch (e) {}
    $('stageEmpty').classList.add('hidden');
    var st = S.videoTrack.getSettings ? S.videoTrack.getSettings() : {};
    var label = src === 'camera' ? (window.HSWChar && HSWChar.current() ? 'Character camera' : S.videoTrack.label || 'Camera') : src === 'screen' ? 'Screen share' : 'Test pattern';
    note('Source ready: ' + esc(label) + (st.width ? ' ' + st.width + 'x' + st.height : '') + (audioStreams.length ? ', with sound.' : ', no sound picked.') + (S.relayOk ? ' Click <b>Check setup</b> or <b>Go live everywhere</b>.' : ''), 'good');
    meterLoop(); syncButtons();
  }
  // Animated HSW365 test card with a soft tone each second: go live with this to check every platform before you go on camera.
  function testPattern(q) {
    var c = document.createElement('canvas'); c.width = q.w; c.height = q.h; var g = c.getContext('2d');
    var logo = new Image(); logo.src = 'img/hsw365media-logo.jpg';
    var cols = ['#ff0033', '#9146ff', '#53fc18', '#22d3ee', '#fbbf24', '#ef2b3c', '#f3f3f8'], t0 = Date.now();
    var draw = function () {
      var t = (Date.now() - t0) / 1000, W = c.width, H = c.height;
      g.fillStyle = '#07070b'; g.fillRect(0, 0, W, H);
      cols.forEach(function (col, i) { g.fillStyle = col; g.globalAlpha = .9; g.fillRect(i * W / 7, H * .72, W / 7, H * .08); });
      g.globalAlpha = 1; g.fillStyle = '#ef2b3c'; g.fillRect(((t * 220) % (W + 200)) - 200, H * .82, 200, 8);
      if (logo.complete && logo.naturalWidth) { var lh = H * .3, lw = lh * logo.naturalWidth / logo.naturalHeight; g.drawImage(logo, (W - lw) / 2, H * .12, lw, lh); }
      g.textAlign = 'center'; g.fillStyle = '#f3f3f8'; g.font = '800 ' + Math.round(H * .075) + 'px "Barlow Condensed", sans-serif';
      g.fillText('HSW365 STREAM  |  MULTISTREAM TEST', W / 2, H * .55);
      g.font = '700 ' + Math.round(H * .05) + 'px "Space Mono", monospace'; g.fillStyle = '#9c9cb2';
      g.fillText(new Date().toLocaleTimeString() + '   ' + fmtTime(t), W / 2, H * .65);
    };
    draw(); var iv = setInterval(draw, 1000 / q.fps);
    var vs = c.captureStream(q.fps);
    var ac = new (window.AudioContext || window.webkitAudioContext)(), osc = ac.createOscillator(), gain = ac.createGain(), out = ac.createMediaStreamDestination();
    osc.frequency.value = 660; gain.gain.value = 0; osc.connect(gain).connect(out); osc.start();
    var beep = setInterval(function () { var n = ac.currentTime; gain.gain.setValueAtTime(.12, n); gain.gain.setValueAtTime(0, n + .12); }, 1000);
    var ms = new MediaStream(vs.getVideoTracks().concat(out.stream.getAudioTracks()));
    var vt = ms.getVideoTracks()[0], stopOrig = vt.stop.bind(vt);
    vt.stop = function () { clearInterval(iv); clearInterval(beep); try { ac.close(); } catch (e) {} stopOrig(); };
    return ms;
  }
  function meterLoop() {
    if (!S.audio) { $('meter').style.width = '0'; return; }
    var a = S.audio.analyser, buf = new Uint8Array(a.fftSize); a.getByteTimeDomainData(buf);
    var peak = 0; for (var i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
    $('meter').style.width = Math.min(100, peak / 128 * 140) + '%';
    requestAnimationFrame(meterLoop);
  }
  function outStream() { return new MediaStream([S.videoTrack].concat(S.audio.dest.stream.getAudioTracks())); }
  function pickMime() {
    if (!window.MediaRecorder) return null;
    for (var i = 0; i < MIMES.length; i++) if (MediaRecorder.isTypeSupported(MIMES[i])) return MIMES[i];
    return null;
  }

  /* ---------- Relay session ---------- */
  function openSession(opts) {
    return new Promise(function (resolve, reject) {
      var mime = pickMime();
      if (!mime) return reject(new Error('This browser cannot send H.264 video. Use Google Chrome or Microsoft Edge on your PC.'));
      var q = QUALITY[$('quality').value];
      var ws = new WebSocket(WS_URL); ws.binaryType = 'arraybuffer';
      var rec = null, done = false;
      ws.onopen = function () { var fmt = /mp4/.test(mime) ? 'mp4' : 'mkv'; ws.send(JSON.stringify(opts.dry ? { type: 'start', dry: true, fmt: fmt } : { type: 'start', token: token(), fmt: fmt, only: enabledDests().map(function (d) { return d.id; }) })); };
      ws.onmessage = function (ev) {
        var m = {}; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === 'ready') {
          rec = new MediaRecorder(outStream(), { mimeType: mime, videoBitsPerSecond: q.vbps, audioBitsPerSecond: 160000, videoKeyFrameIntervalDuration: 2000 });
          rec.ondataavailable = function (e) {
            if (!e.data || !e.data.size || ws.readyState !== 1) return;
            e.data.arrayBuffer().then(function (b) { if (ws.readyState === 1) { ws.send(b); S.sent += b.byteLength; } });
            if (ws.bufferedAmount > 6e6) note('Your internet upload is falling behind. Pick a lower quality.', 'warnn');
          };
          rec.start(500);
          if (!done) { done = true; resolve({ ws: ws, rec: rec }); }
        }
        if (opts.onMessage) opts.onMessage(m, ws, rec);
      };
      ws.onerror = function () { if (!done) { done = true; reject(new Error('Could not reach the relay. It may be waking up; try again in 30 seconds.')); } };
      ws.onclose = function (ev) { if (rec && rec.state !== 'inactive') try { rec.stop(); } catch (e) {} if (!done) { done = true; reject(new Error(ev.reason || 'Relay closed the connection.')); } if (opts.onClose) opts.onClose(ev); };
    });
  }

  /* ---------- Setup check (nothing is published) ---------- */
  async function runCheck() {
    if (!S.videoTrack) return;
    S.checking = true; syncButtons(); note('Checking your setup for 12 seconds. Nothing is published.', ''); S.sent = 0;
    try {
      var sess = await openSession({ dry: true, onMessage: function (m) {
        if (m.type === 'report') {
          var good = m.codec === 'h264', kf = m.keyframeEvery, cpu = m.cpuPercent;
          var lines = [];
          lines.push((good ? 'Video: H.264 ' : 'Video: ' + esc(m.codec || 'unknown') + ' (needs H.264, use Chrome or Edge) ') + (m.width ? m.width + 'x' + m.height : ''));
          lines.push(kf ? 'Keyframe every ' + kf + 's ' + (kf <= 4 ? '(good)' : '(slow; streams still play but start slower)') : 'Keyframes: not enough data');
          if (cpu != null) lines.push('Relay load: ' + cpu + '% of one CPU' + (cpu > 8 ? ' (near the free server limit)' : ' (fine)'));
          lines.push('Your upload: ' + Math.round(S.sent * 8 / 12 / 1000) + ' kbps');
          note(lines.join('<br>'), good && (!kf || kf <= 4) ? 'good' : 'warnn');
        }
        if (m.type === 'error') note(esc(m.error), 'err');
      }, onClose: function () { S.checking = false; syncButtons(); } });
      setTimeout(function () { try { sess.rec.stop(); } catch (e) {} setTimeout(function () { if (sess.ws.readyState === 1) sess.ws.send(JSON.stringify({ type: 'dryend' })); }, 800); }, 12000);
    } catch (e) { S.checking = false; syncButtons(); note(esc(e.message), 'err'); }
  }

  /* ---------- Go live ---------- */
  function chipState(states) {
    if (!states) return;
    Array.prototype.forEach.call(document.querySelectorAll('.dest'), function (el) {
      var id = el.getAttribute('data-id'), s = states[id], pill = el.querySelector('.st');
      if (!s) return;
      pill.className = 'pill st ' + (s === 'live' ? 'live' : s === 'error' ? 'warn' : '');
      pill.lastChild.textContent = s === 'live' ? 'Live' : s === 'error' ? 'Problem' : 'Connecting';
    });
  }
  async function goLive() {
    if (!S.videoTrack) return;
    if (!enabledDests().length) { note('Turn on at least one destination with a saved stream key.', 'err'); return; }
    S.wantLive = true; S.retries = 0; S.startedAt = Date.now(); S.sent = 0; S.lastSent = 0;
    connectLive();
  }
  async function connectLive() {
    note('Connecting to ' + enabledDests().map(function (d) { return META[d.id].name; }).join(', ') + '...', '');
    try {
      var sess = await openSession({ onMessage: function (m) {
        if (m.type === 'stats') { chipState(m.dests); $('sRelay').textContent = 'Live ' + (m.speed ? m.speed.toFixed(2) + 'x' : ''); }
        if (m.type === 'log') { log(m.line); chipState(m.dests); }
        if (m.type === 'warn') note(esc(m.warn), 'warnn');
        if (m.type === 'error') { note(esc(m.error), 'err'); if (/sign in|No destinations|took over/i.test(m.error)) S.wantLive = false; }
        if (m.type === 'ffmpeg-exit') chipState(m.dests);
      }, onClose: function () {
        S.ws = null; S.rec = null;
        if (S.wantLive && S.retries < 6) { S.retries++; note('Connection dropped. Reconnecting (' + S.retries + ')...', 'warnn'); setTimeout(connectLive, 2500); }
        else if (S.live) endLive(true);
      } });
      S.ws = sess.ws; S.rec = sess.rec; S.live = true; S.retries = 0;
      note('You are live. Keep this tab open. You can minimize it.', 'good');
      setLiveUi(true);
      S.pingT = setInterval(function () { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); }, 20000);
    } catch (e) {
      if (S.wantLive && S.retries > 0 && S.retries < 6) { S.retries++; setTimeout(connectLive, 4000); return; }
      S.wantLive = false; note(esc(e.message), 'err'); setLiveUi(false);
    }
  }
  function endLive(silent) {
    S.wantLive = false;
    if (S.rec && S.rec.state !== 'inactive') try { S.rec.stop(); } catch (e) {}
    if (S.ws && S.ws.readyState === 1) { try { S.ws.send(JSON.stringify({ type: 'stop' })); } catch (e) {} setTimeout(function (w) { try { w.close(); } catch (e) {} }.bind(null, S.ws), 1500); }
    S.ws = null; S.rec = null; S.live = false; clearInterval(S.pingT);
    setLiveUi(false); chipState(S.dests.reduce(function (o, d) { o[d.id] = ''; return o; }, {}));
    if (!silent) note('Stream ended.', '');
    loadDests(); pingRelay();
  }
  function setLiveUi(on) {
    $('liveBadge').classList.toggle('hidden', !on); $('liveBadge').classList.toggle('live', on);
    $('clock').classList.toggle('hidden', !on); $('stopBtn').classList.toggle('hidden', !on); $('goBtn').classList.toggle('hidden', on);
    var p = $('relayPill'); if (on) { p.className = 'pill live'; p.lastChild.textContent = 'Live'; }
    clearInterval(S.clockT); clearInterval(S.upT);
    if (on) {
      S.clockT = setInterval(function () { var t = fmtTime((Date.now() - S.startedAt) / 1000); $('clock').textContent = t; $('sTime').textContent = t; }, 1000);
      S.upT = setInterval(function () { var d = S.sent - S.lastSent; S.lastSent = S.sent; $('sUp').textContent = Math.round(d * 8 / 2 / 1000) + ' kbps'; }, 2000);
    } else { $('sUp').textContent = '--'; }
    syncButtons();
  }
  function syncButtons() {
    var has = !!S.videoTrack;
    $('checkBtn').disabled = !has || S.live || S.checking || !S.relayOk;
    $('goBtn').disabled = !has || S.live || S.checking || !S.relayOk || !S.owner || !enabledDests().length;
    $('previewBtn').disabled = S.live;
    $('camWrap').classList.toggle('hidden', $('src').value !== 'camera');
    if ($('lookWrap')) $('lookWrap').classList.toggle('hidden', $('src').value !== 'camera');
    $('sysWrap').classList.toggle('hidden', $('src').value === 'test');
  }

  /* ---------- Wire up ---------- */
  function init() {
    initGate(); pingRelay(); listDevices();
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', listDevices);
    var start = function () {
      if (S.live) return;
      buildSource().then(listDevices).catch(function (e) { stopMedia(); note(sourceError(e), 'err'); syncButtons(); listDevices(); });
    };
    if (window.HSWLook && $('look')) {
      var lk = HSWLook.get();
      $('look').innerHTML = HSWLook.looks.map(function (l) { return '<option value="' + l.id + '"' + (l.id === lk.id ? ' selected' : '') + '>' + l.name + '</option>'; }).join('');
      $('lookAmt').value = Math.round(lk.amt * 100);
      $('look').onchange = function () { HSWLook.set($('look').value); };
      $('lookAmt').oninput = function () { HSWLook.set(null, $('lookAmt').value / 100); };
    }
    $('src').onchange = function () { syncButtons(); if ($('src').value !== 'camera') start(); else if (canCam()) navigator.mediaDevices.getUserMedia({ video: true }).then(function (m) { m.getTracks().forEach(function (t) { t.stop(); }); listDevices(); start(); }).catch(function (e) { note(sourceError(e), 'err'); }); };
    $('cam').onchange = start;
    // Tapping a character turns the camera on as that character. Swapping between characters is instant, even live.
    if (window.HSWChar) HSWChar.panel($('charPanel'), function (now, was) {
      var onCam = $('src').value === 'camera' && !!S.videoTrack;
      if (onCam && now && was) return;
      if (S.live) { HSWChar.pick(was); note(onCam ? 'End the stream to turn characters on or off. You can switch between characters while live.' : 'You are live without the camera. End the stream, then tap a character.', 'warnn'); return false; }
      if (!now) { if (onCam) start(); return; }
      if (!onCam) { $('src').value = 'camera'; $('sysAudio').checked = false; }
      $('src').onchange();
    });
    $('previewBtn').onclick = start;
    $('checkBtn').onclick = runCheck;
    $('goBtn').onclick = goLive;
    $('stopBtn').onclick = function () { if (confirm('End the stream on every platform?')) endLive(); };
    window.addEventListener('beforeunload', function (e) { if (S.live) { e.preventDefault(); e.returnValue = ''; } });
    if (!pickMime()) note('This browser cannot send H.264 video. Open this page in Google Chrome or Microsoft Edge on your PC.', 'err');
    setInterval(function () { if (!S.live) pingRelay(); }, 240000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
