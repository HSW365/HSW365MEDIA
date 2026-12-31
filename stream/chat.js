/* HSW365 Stream Multistream Studio: live chat.
 * Reads Twitch (anonymous IRC over WebSocket) and Kick (public Pusher socket) straight from this browser,
 * and YouTube through the HSW365 chat helper. Replies go out to each platform you connect.
 * The mic button turns your voice into the reply text with the browser's own speech recognition (free, Chrome/Edge).
 * Sign-in tokens for replies stay in this browser only (localStorage) and are never sent to HSW365 servers,
 * except the Kick token, which passes through the chat helper because Kick's API blocks browsers.
 */
(function () {
  'use strict';
  var CHAT_API = (window.HSW_CHAT || 'https://hsw365-chat.onrender.com').replace(/\/$/, '');
  var KICK_KEY = '34bf7a0ff419a2a775b9';
  var KICK_CLUSTERS = ['us2', 'mt1', 'us3', 'eu', 'ap1', 'ap2', 'ap3', 'ap4', 'sa1'];
  function kickUrl(cl) { return 'wss://ws-' + cl + '.pusher.com/app/' + (cfg.kickPusherKey || KICK_KEY) + '?protocol=7&client=js&version=8.4.0&flash=false'; }
  var KNOWN_KICK = { hoodstar365: 43161499 };
  var NAMES = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };
  var MAX_MSGS = 300;

  var $ = function (id) { return document.getElementById(id); };
  if (!$('feed')) return;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ls(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem('hswchat.' + k) || 'null'); if (v === null) localStorage.removeItem('hswchat.' + k); else localStorage.setItem('hswchat.' + k, JSON.stringify(v)); } catch (e) { return null; } }
  function redirectUri() { return location.origin + location.pathname; }

  var cfg = { twitchClientId: '', kickClientId: '', kickReady: false, googleClientId: '' };
  var set = Object.assign({ tw: 'hoodstar365', kk: 'hoodstar365', yt: '@HOODSTAR365' }, ls('channels') || {});
  var auth = { twitch: ls('auth.twitch'), kick: ls('auth.kick'), youtube: ls('auth.youtube') };
  var sendTo = Object.assign({ twitch: true, kick: true, youtube: true }, ls('sendTo') || {});
  var st = { twitch: 'off', kick: 'off', youtube: 'off' };
  var conn = { tw: null, kk: null, ytTimer: null, yt: null };
  var seen = {}; var stick = true; var count = 0;

  /* ---------- Feed ---------- */
  var feed = $('feed');
  feed.addEventListener('scroll', function () {
    stick = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
    if (stick) $('newMsgs').classList.add('hidden');
  });
  $('newMsgs').onclick = function () { stick = true; feed.scrollTop = feed.scrollHeight; this.classList.add('hidden'); };
  function add(p, user, text, opts) {
    opts = opts || {};
    if (opts.id) { if (seen[opts.id]) return; seen[opts.id] = 1; }
    if (!text && !opts.amount) return;
    var empty = feed.querySelector('.emptyc'); if (empty) empty.remove();
    var el = document.createElement('div');
    el.className = 'm'; el.dataset.p = p;
    el.innerHTML = '<span class="pf" title="' + esc(NAMES[p] || 'You') + '"></span>' + (opts.amount ? '<span class="amt">' + esc(opts.amount) + '</span>' : '') +
      '<b style="color:' + esc(safeColor(opts.color, p)) + '">' + esc(user) + '</b>' + esc(text);
    feed.appendChild(el);
    if (++count > MAX_MSGS) { var f = feed.querySelector('.m'); if (f) f.remove(); count--; }
    if (stick) feed.scrollTop = feed.scrollHeight; else $('newMsgs').classList.remove('hidden');
  }
  function sys(text) {
    var empty = feed.querySelector('.emptyc'); if (empty) empty.remove();
    var el = document.createElement('div'); el.className = 'sys'; el.textContent = text; feed.appendChild(el);
    if (stick) feed.scrollTop = feed.scrollHeight;
  }
  function safeColor(c, p) {
    if (c && /^#[0-9a-f]{3,8}$/i.test(c)) return c;
    return { twitch: '#c4a1ff', kick: '#a6ff7e', youtube: '#ff8a9c', me: '#ff8a9c' }[p] || '#fff';
  }
  function setState(p, s, title) {
    st[p] = s;
    var chip = { twitch: $('chipTw'), kick: $('chipKk'), youtube: $('chipYt') }[p];
    chip.className = 'chip' + (s === 'on' ? ' on' : s === 'err' ? ' err' : '');
    chip.title = title || (s === 'on' ? 'Reading ' + NAMES[p] + ' chat' : s === 'err' ? NAMES[p] + ': ' + (title || 'not connected') : NAMES[p] + ' chat off');
    renderReplyTo();
  }

  /* ---------- Twitch (IRC over WebSocket) ---------- */
  function twitchConnect() {
    if (conn.tw) { try { conn.tw.onclose = null; conn.tw.close(); } catch (e) {} conn.tw = null; }
    var ch = String(set.tw || '').toLowerCase().replace(/^#/, '').trim();
    if (!ch) { setState('twitch', 'off'); return; }
    var a = auth.twitch && auth.twitch.token && auth.twitch.login ? auth.twitch : null;
    var ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    conn.tw = ws; ws.channel = ch;
    ws.onopen = function () {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS ' + (a ? 'oauth:' + a.token : 'SCHMOOPIIE'));
      ws.send('NICK ' + (a ? a.login : 'justinfan' + Math.floor(10000 + Math.random() * 80000)));
      ws.send('JOIN #' + ch);
    };
    ws.onmessage = function (ev) {
      String(ev.data).split('\r\n').forEach(function (line) {
        if (!line) return;
        if (line.indexOf('PING') === 0) { ws.send('PONG :tmi.twitch.tv'); return; }
        var m = /^(?:@(\S+) )?:(\S+?)!\S+ PRIVMSG #\S+ :(.*)$/.exec(line);
        if (m) {
          var tags = {}; (m[1] || '').split(';').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) tags[kv.slice(0, i)] = kv.slice(i + 1); });
          var text = m[3]; if (/^\u0001ACTION /.test(text)) text = text.replace(/^\u0001ACTION /, '').replace(/\u0001$/, '');
          if (a && m[2] === a.login && !tags.id) return;
          add('twitch', tags['display-name'] || m[2], text, { id: tags.id ? 'tw' + tags.id : null, color: tags.color });
          return;
        }
        if (/ 366 /.test(line)) { setState('twitch', 'on'); sys('Reading Twitch chat for ' + ch + (a ? ' as ' + a.login : '')); }
        if (/NOTICE \* :Login authentication failed|Improperly formatted auth/.test(line)) { auth.twitch = null; ls('auth.twitch', null); sys('Twitch sign-in expired. Connect Twitch again to reply.'); twitchConnect(); }
      });
    };
    ws.onclose = function () { if (conn.tw !== ws) return; setState('twitch', 'err', 'reconnecting'); setTimeout(function () { if (conn.tw === ws) twitchConnect(); }, 4000); };
  }
  function twitchSend(text) {
    var ws = conn.tw;
    if (!ws || ws.readyState !== 1 || !auth.twitch) return Promise.reject(new Error('Twitch not connected'));
    ws.send('PRIVMSG #' + ws.channel + ' :' + text.replace(/[\r\n]+/g, ' '));
    return Promise.resolve();
  }

  /* ---------- Kick (Pusher WebSocket) ---------- */
  function kickRoom(slug) {
    if (KNOWN_KICK[slug]) return Promise.resolve(KNOWN_KICK[slug]);
    return fetch(CHAT_API + '/kick/' + encodeURIComponent(slug)).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'Kick lookup failed');
      KNOWN_KICK[slug] = j.chatroomId; return j.chatroomId;
    });
  }
  function kickConnect() {
    if (conn.kk) { try { conn.kk.onclose = null; conn.kk.close(); } catch (e) {} conn.kk = null; }
    var slug = String(set.kk || '').toLowerCase().trim();
    if (!slug) { setState('kick', 'off'); return; }
    kickRoom(slug).then(function (room) {
      var cl = cfg.kickPusherCluster || ls('kickCluster') || KICK_CLUSTERS[conn.kkTry || 0] || 'us2';
      var ws = new WebSocket(kickUrl(cl)); conn.kk = ws;
      ws.onmessage = function (ev) {
        var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg.event === 'pusher:connection_established') ws.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel: 'chatrooms.' + room + '.v2' } }));
        else if (msg.event === 'pusher_internal:subscription_succeeded') { ls('kickCluster', cl); conn.kkTry = 0; setState('kick', 'on'); sys('Reading Kick chat for ' + slug); }
        else if (msg.event === 'pusher:error') {
          var d0 = msg.data || {}; ws.lastErr = d0.message || d0.code || 'error';
          if (d0.code === 4001 && !cfg.kickPusherCluster) {
            ls('kickCluster', null); conn.kkTry = (KICK_CLUSTERS.indexOf(cl) + 1);
            if (conn.kkTry >= KICK_CLUSTERS.length) { conn.kkTry = 0; ws.fatal = true; }
            ws.quick = !ws.fatal;
          }
        }
        else if (msg.event === 'pusher:ping') ws.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
        else if (msg.event === 'App\\Events\\ChatMessageEvent') {
          var d; try { d = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data; } catch (e) { return; }
          var text = String(d.content || '').replace(/\[emote:\d+:([^\]]+)\]/g, ':$1:');
          var s = d.sender || {};
          add('kick', s.username || 'Viewer', text, { id: 'kk' + d.id, color: s.identity && s.identity.color });
        }
      };
      ws.onclose = function (e) {
        if (conn.kk !== ws) return;
        setState('kick', 'err', ws.fatal ? 'Kick changed its chat connection, update needed' : 'reconnecting (' + (ws.lastErr || ('code ' + e.code)) + ')');
        setTimeout(function () { if (conn.kk === ws) kickConnect(); }, ws.quick ? 300 : ws.fatal ? 120000 : 5000);
      };
    }).catch(function (e) { setState('kick', 'err', e.message); sys('Kick chat: ' + e.message); setTimeout(kickConnect, 60000); });
  }
  function kickSend(text) {
    if (!auth.kick || !auth.kick.token) return Promise.reject(new Error('Kick not connected'));
    return fetch(CHAT_API + '/kick/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: auth.kick.token, text: text, broadcasterId: auth.kick.userId || undefined }) })
      .then(function (r) { return r.json(); }).then(function (j) {
        if (!j.ok) { if (/401|unauth/i.test(j.error || '')) { auth.kick = null; ls('auth.kick', null); renderConn(); } throw new Error(j.error || 'Kick refused it'); }
      });
  }

  /* ---------- YouTube (polled through the chat helper) ---------- */
  function ytStop() { clearTimeout(conn.ytTimer); conn.ytTimer = null; conn.yt = null; }
  function ytConnect() {
    ytStop();
    var c = String(set.yt || '').trim();
    if (!c) { setState('youtube', 'off'); return; }
    var gen = conn.ytGen = (conn.ytGen || 0) + 1;
    var poll = function (q) {
      var url = CHAT_API + '/yt?' + new URLSearchParams(q).toString();
      fetch(url, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
        if (gen !== conn.ytGen) return;
        if (!j.ok) { setState('youtube', 'err', j.error); conn.ytTimer = setTimeout(function () { poll({ c: c }); }, 30000); return; }
        if (j.live === false) { setState('youtube', 'off', 'Not live on YouTube right now'); conn.yt = null; conn.ytTimer = setTimeout(function () { poll({ c: c }); }, 30000); return; }
        if (st.youtube !== 'on') { setState('youtube', 'on'); sys('Reading YouTube chat for ' + c); }
        conn.yt = { videoId: j.videoId };
        (j.msgs || []).forEach(function (m) { add('youtube', m.user, m.text, { id: 'yt' + m.id, amount: m.amount }); });
        if (!j.cont) { conn.ytTimer = setTimeout(function () { poll({ c: c }); }, 15000); return; }
        conn.ytTimer = setTimeout(function () { poll({ v: j.videoId, cont: j.cont, key: j.key || '', ver: j.ver || '' }); }, j.wait || 4000);
      }).catch(function () {
        if (gen !== conn.ytGen) return;
        setState('youtube', 'err', 'chat helper waking up');
        conn.ytTimer = setTimeout(function () { poll({ c: c }); }, 15000);
      });
    };
    poll({ c: c });
  }
  function ytLiveChatId() {
    if (!conn.yt || !conn.yt.videoId) return Promise.reject(new Error('You are not live on YouTube'));
    if (conn.yt.chatId) return Promise.resolve(conn.yt.chatId);
    return fetch('https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=' + conn.yt.videoId, { headers: { Authorization: 'Bearer ' + auth.youtube.token } })
      .then(function (r) { return r.json(); }).then(function (j) {
        var id = j.items && j.items[0] && j.items[0].liveStreamingDetails && j.items[0].liveStreamingDetails.activeLiveChatId;
        if (!id) throw new Error((j.error && j.error.message) || 'YouTube live chat not found');
        conn.yt.chatId = id; return id;
      });
  }
  function ytSend(text) {
    if (!auth.youtube || !auth.youtube.token || auth.youtube.exp < Date.now()) return Promise.reject(new Error('YouTube sign-in expired, connect again'));
    return ytLiveChatId().then(function (chatId) {
      return fetch('https://www.googleapis.com/youtube/v3/liveChat/messages?part=snippet', {
        method: 'POST', headers: { Authorization: 'Bearer ' + auth.youtube.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ snippet: { liveChatId: chatId, type: 'textMessageEvent', textMessageDetails: { messageText: text } } })
      }).then(function (r) { return r.json(); }).then(function (j) { if (j.error) throw new Error(j.error.message || 'YouTube refused it'); });
    });
  }

  /* ---------- Sign-in for replies ---------- */
  function rand(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function b64url(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function connectTwitch() {
    var state = rand(12); ls('oauth.state', { p: 'twitch', s: state });
    location.href = 'https://id.twitch.tv/oauth2/authorize?' + new URLSearchParams({ client_id: cfg.twitchClientId, redirect_uri: redirectUri(), response_type: 'token', scope: 'chat:read chat:edit', state: state, force_verify: 'true' }).toString();
  }
  function connectKick() {
    var verifier = rand(32), state = rand(12);
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function (h) {
      ls('oauth.state', { p: 'kick', s: state, v: verifier });
      location.href = 'https://id.kick.com/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: cfg.kickClientId, redirect_uri: redirectUri(), scope: 'user:read chat:write', code_challenge: b64url(h), code_challenge_method: 'S256', state: state }).toString();
    });
  }
  function connectYouTube() {
    var go = function () {
      var tc = window.google.accounts.oauth2.initTokenClient({ client_id: cfg.googleClientId, scope: 'https://www.googleapis.com/auth/youtube.force-ssl', callback: function (r) {
        if (!r || !r.access_token) { hint('YouTube sign-in was cancelled.'); return; }
        auth.youtube = { token: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3500) * 1000 }; ls('auth.youtube', auth.youtube);
        if (conn.yt) conn.yt.chatId = null; renderConn(); renderReplyTo(); hint('YouTube connected. Replies can go to YouTube now.');
      } });
      tc.requestAccessToken();
    };
    if (window.google && window.google.accounts) return go();
    var s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.onload = go; document.head.appendChild(s);
  }
  function finishOAuth() {
    var saved = ls('oauth.state'); if (!saved) return;
    var hash = new URLSearchParams(location.hash.replace(/^#/, '')), q = new URLSearchParams(location.search);
    var clean = function () { ls('oauth.state', null); history.replaceState(null, '', redirectUri()); };
    if (saved.p === 'twitch' && hash.get('access_token')) {
      if (hash.get('state') !== saved.s) { clean(); return; }
      var tok = hash.get('access_token'); clean();
      fetch('https://api.twitch.tv/helix/users', { headers: { Authorization: 'Bearer ' + tok, 'Client-Id': cfg.twitchClientId } }).then(function (r) { return r.json(); }).then(function (j) {
        var u = j.data && j.data[0]; if (!u) throw new Error('no user');
        auth.twitch = { token: tok, login: u.login }; ls('auth.twitch', auth.twitch); hint('Twitch connected as ' + u.display_name + '.'); twitchConnect(); renderConn();
      }).catch(function () { hint('Twitch sign-in did not finish. Try Connect Twitch again.'); });
    } else if (saved.p === 'kick' && q.get('code')) {
      if (q.get('state') !== saved.s) { clean(); return; }
      var code = q.get('code'); clean();
      fetch(CHAT_API + '/kick/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code, verifier: saved.v, redirect: redirectUri() }) })
        .then(function (r) { return r.json(); }).then(function (j) {
          if (!j.ok) throw new Error(j.error);
          auth.kick = { token: j.token, userId: j.user && j.user.id, name: j.user && j.user.name, exp: Date.now() + (j.expiresIn || 7200) * 1000 }; ls('auth.kick', auth.kick);
          hint('Kick connected' + (auth.kick.name ? ' as ' + auth.kick.name : '') + '.'); renderConn(); renderReplyTo();
        }).catch(function (e) { hint('Kick sign-in did not finish: ' + e.message); });
    } else if (q.get('error') || hash.get('error')) { clean(); hint('Sign-in was cancelled.'); }
  }
  function canConnect(p) { return p === 'twitch' ? !!cfg.twitchClientId : p === 'kick' ? !!cfg.kickReady : !!cfg.googleClientId; }
  function isAuthed(p) { var a = auth[p]; if (!a || !a.token) return false; if (a.exp && a.exp < Date.now()) return false; return true; }
  function renderConn() {
    var box = $('chatConn'); var html = '';
    var missing = [];
    ['twitch', 'kick', 'youtube'].forEach(function (p) {
      if (isAuthed(p)) html += '<button class="btn sm ghost" type="button" data-out="' + p + '">' + NAMES[p] + ' connected' + (auth[p].login || auth[p].name ? ' (' + esc(auth[p].login || auth[p].name) + ')' : '') + ', sign out</button>';
      else if (canConnect(p)) html += '<button class="btn sm" type="button" data-in="' + p + '">Connect ' + NAMES[p] + ' to reply</button>';
      else missing.push(NAMES[p]);
    });
    if (missing.length) html += '<small>Replying on ' + missing.join(', ') + ' turns on after a one-time app setup for each platform.</small>';
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('[data-in]'), function (b) { b.onclick = function () { ({ twitch: connectTwitch, kick: connectKick, youtube: connectYouTube })[b.dataset.in](); }; });
    Array.prototype.forEach.call(box.querySelectorAll('[data-out]'), function (b) { b.onclick = function () { var p = b.dataset.out; auth[p] = null; ls('auth.' + p, null); if (p === 'twitch') twitchConnect(); renderConn(); renderReplyTo(); }; });
  }

  /* ---------- Reply bar ---------- */
  function hint(t) { $('replyHint').textContent = t || ''; }
  function targets() { return ['twitch', 'kick', 'youtube'].filter(function (p) { return isAuthed(p) && sendTo[p] && st[p] === 'on'; }); }
  function renderReplyTo() {
    var box = $('replyTo');
    var html = '<span style="font-size:12px;color:var(--dim);margin-right:2px">Reply to</span>';
    var any = false;
    ['twitch', 'kick', 'youtube'].forEach(function (p) {
      var ok = isAuthed(p);
      if (ok) any = true;
      html += '<label class="' + (ok ? '' : 'off') + '" title="' + (ok ? (st[p] === 'on' ? 'Send replies to ' + NAMES[p] : NAMES[p] + ' chat is not open right now') : 'Connect ' + NAMES[p] + ' in chat settings to reply there') + '"><input type="checkbox" data-p="' + p + '"' + (ok && sendTo[p] ? ' checked' : '') + (ok ? '' : ' disabled') + '>' + NAMES[p] + '</label>';
    });
    if (!any) html += '<small>Connect a platform in settings to reply</small>';
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('input'), function (i) { i.onchange = function () { sendTo[i.dataset.p] = i.checked; ls('sendTo', sendTo); }; });
  }
  function doSend() {
    var ta = $('replyText'); var text = ta.value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    var to = targets();
    if (!to.length) {
      if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function () {});
      hint(['twitch', 'kick', 'youtube'].some(isAuthed) ? 'None of your connected platforms has chat open right now. Your message is copied.' : 'Connect Twitch, Kick or YouTube in chat settings (gear icon) to reply here. Your message is copied so you can paste it.');
      return;
    }
    $('sendBtn').disabled = true;
    var jobs = to.map(function (p) {
      var f = p === 'twitch' ? twitchSend : p === 'kick' ? kickSend : ytSend;
      return f(text).then(function () { return { p: p, ok: true }; }, function (e) { return { p: p, ok: false, e: e.message }; });
    });
    Promise.all(jobs).then(function (rs) {
      $('sendBtn').disabled = false;
      var ok = rs.filter(function (r) { return r.ok; }), bad = rs.filter(function (r) { return !r.ok; });
      if (ok.length) { add('me', 'You', text, {}); ta.value = ''; autoGrow(); }
      hint((ok.length ? 'Sent to ' + ok.map(function (r) { return NAMES[r.p]; }).join(', ') + '. ' : '') + bad.map(function (r) { return NAMES[r.p] + ' failed: ' + r.e; }).join(' '));
    });
  }
  function autoGrow() { var ta = $('replyText'); ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; }
  $('replyText').addEventListener('input', autoGrow);
  $('replyText').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); } });
  $('sendBtn').onclick = doSend;
  $('autoSend').checked = !!ls('autoSend');
  $('autoSend').onchange = function () { ls('autoSend', this.checked); };

  /* ---------- Mic: speech to text ---------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var rec = null, recOn = false, base = '';
  if (!SR) { $('micBtn').disabled = true; $('micBtn').title = 'Talking needs Chrome or Edge'; }
  $('micBtn').onclick = function () {
    if (!SR) { hint('Talking to chat works in Chrome or Edge.'); return; }
    if (recOn) { rec.stop(); return; }
    rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    base = $('replyText').value ? $('replyText').value.replace(/\s+$/, '') + ' ' : '';
    var finalText = '';
    rec.onstart = function () { recOn = true; $('micBtn').classList.add('rec'); hint('Listening... talk now. Click the mic again to stop.'); };
    rec.onresult = function (e) {
      var interim = ''; finalText = '';
      for (var i = 0; i < e.results.length; i++) { if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript; }
      $('replyText').value = base + finalText + interim; autoGrow();
    };
    rec.onerror = function (e) {
      hint(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Allow the microphone for this site (click the lock icon in the address bar), then try again.' : e.error === 'no-speech' ? 'I did not hear anything. Click the mic and talk again.' : 'Mic error: ' + e.error);
    };
    rec.onend = function () {
      recOn = false; $('micBtn').classList.remove('rec');
      var t = $('replyText').value.trim();
      if (t && $('autoSend').checked) doSend(); else if (t) hint('Check your message, then press Enter or Send.');
    };
    try { rec.start(); } catch (err) { hint('Mic could not start: ' + err.message); }
  };

  /* ---------- Settings ---------- */
  $('chatGear').onclick = function () { $('chatSet').classList.toggle('hidden'); };
  function fillSettings() { $('chTw').value = set.tw || ''; $('chKk').value = set.kk || ''; $('chYt').value = set.yt || ''; }
  $('chatSave').onclick = function () {
    set = { tw: $('chTw').value.trim().replace(/^.*twitch\.tv\//i, ''), kk: $('chKk').value.trim().replace(/^.*kick\.com\//i, ''), yt: $('chYt').value.trim().replace(/^.*youtube\.com\//i, '').replace(/\/.*$/, '') };
    ls('channels', set); fillSettings(); seen = {}; startAll(); $('chatSet').classList.add('hidden');
  };
  function startAll() { twitchConnect(); kickConnect(); ytConnect(); }

  /* ---------- Boot ---------- */
  fillSettings(); renderReplyTo(); renderConn();
  fetch(CHAT_API + '/config', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
    if (j && j.ok) cfg = j; renderConn(); finishOAuth();
  }).catch(function () { renderConn(); });
  startAll();
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (!conn.tw || conn.tw.readyState > 1) twitchConnect();
    if (!conn.kk || conn.kk.readyState > 1) kickConnect();
  });
})();
