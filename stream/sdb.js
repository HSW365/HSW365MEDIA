/* HSW365 Stream data client. Talks to the free HSW365 service and keeps the same
 * calls the app already uses (from/select/insert/rpc/auth/storage/channel). */
(function () {
  'use strict';
  var API = window.HSW_SDB_API || 'https://hsw365-chat.onrender.com/sdb';
  var SKEY = 'hsw365stream-session';

  function load() { try { return JSON.parse(localStorage.getItem(SKEY) || 'null'); } catch (e) { return null; } }
  function store(s) { try { if (s) localStorage.setItem(SKEY, JSON.stringify(s)); else localStorage.removeItem(SKEY); } catch (e) {} }
  var session = load(), listeners = [];
  function token() { return session && session.access_token; }
  function emit(ev) { listeners.forEach(function (cb) { try { cb(ev, session); } catch (e) { console.error(e); } }); }

  function post(path, body, tries) {
    tries = tries || 0;
    var h = { 'Content-Type': 'application/json' };
    if (token()) h.Authorization = 'Bearer ' + token();
    return fetch(API + path, { method: 'POST', headers: h, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .catch(function (e) {
        // the free service sleeps when idle; the first call can take up to a minute
        if (tries < 4) return new Promise(function (res) { setTimeout(res, 2500 * (tries + 1)); }).then(function () { return post(path, body, tries + 1); });
        return { error: { message: 'Connection problem. Check your internet and try again.' } };
      });
  }

  function Q(table) { this.q = { table: table, op: 'select', select: '*', filters: [], order: [] }; }
  Q.prototype = {
    select: function (cols, o) {
      if (this.q.op === 'select') { this.q.select = cols || '*'; if (o && o.count) this.q.count = true; if (o && o.head) this.q.head = true; }
      else this.q.returning = cols || '*';
      return this;
    },
    insert: function (v) { this.q.op = 'insert'; this.q.values = v; return this; },
    update: function (v) { this.q.op = 'update'; this.q.values = v; return this; },
    delete: function () { this.q.op = 'delete'; return this; },
    eq: function (c, v) { this.q.filters.push(['eq', c, v]); return this; },
    neq: function (c, v) { this.q.filters.push(['neq', c, v]); return this; },
    in: function (c, v) { this.q.filters.push(['in', c, v]); return this; },
    is: function (c, v) { this.q.filters.push(['is', c, v]); return this; },
    ilike: function (c, v) { this.q.filters.push(['ilike', c, v]); return this; },
    or: function (s) { this.q.filters.push(['or', '', s]); return this; },
    order: function (c, o) { this.q.order.push([c, !(o && o.ascending === false)]); return this; },
    range: function (a, b) { this.q.range = [a, b]; return this; },
    limit: function (n) { this.q.limit = n; return this; },
    single: function () { this.q.single = 'single'; return this; },
    maybeSingle: function () { this.q.single = 'maybe'; return this; },
    then: function (ok, bad) {
      return post('/q', this.q).then(function (r) { return { data: r.data === undefined ? null : r.data, error: r.error || null, count: r.count == null ? null : r.count }; }).then(ok, bad);
    }
  };

  /* live channels: polled every second */
  function Channel(name, cfg) {
    this.name = name;
    this.key = (cfg && cfg.config && cfg.config.presence && cfg.config.presence.key) || ('k' + Math.random().toString(36).slice(2, 10));
    this.h = []; this.since = -1; this.pres = {}; this.presJson = ''; this.on_ = false; this.meta = null; this.timer = null;
  }
  Channel.prototype = {
    on: function (type, filter, cb) { this.h.push({ type: type, f: filter || {}, cb: cb }); return this; },
    subscribe: function (cb) {
      var self = this;
      if (this.on_) return this;
      this.on_ = true;
      var first = true;
      (function loop() {
        if (!self.on_) return;
        post('/rt', { a: 'poll', ch: self.name, key: self.key, since: self.since }).then(function (r) {
          if (!self.on_) return;
          if (r && r.ok) {
            if (self.since >= 0) (r.ev || []).forEach(function (e) { self.fire(e); });
            self.since = r.n;
            self.pres = r.pres || {};
            var pj = JSON.stringify(self.pres);
            if (pj !== self.presJson) { self.presJson = pj; self.h.forEach(function (x) { if (x.type === 'presence') x.cb({}); }); }
            if (first) { first = false; if (cb) cb('SUBSCRIBED'); }
          }
          self.timer = setTimeout(loop, document.hidden ? 2000 : 1000);
        });
      })();
      return this;
    },
    fire: function (e) {
      this.h.forEach(function (x) {
        if (e.type === 'broadcast' && x.type === 'broadcast' && (!x.f.event || x.f.event === e.event)) x.cb({ event: e.event, payload: e.payload });
        if (e.type === 'pg' && x.type === 'postgres_changes' && (x.f.event === '*' || x.f.event === e.event)) {
          var row = e.payload.new || e.payload.old || {};
          var m = /^(\w+)=eq\.(.+)$/.exec(x.f.filter || '');
          if (!m || String(row[m[1]]) === m[2] || e.event === 'DELETE') x.cb(e.payload);
        }
      });
    },
    send: function (m) { return post('/rt', { a: 'send', ch: this.name, key: this.key, event: m.event, payload: m.payload }); },
    track: function (meta) {
      var self = this; self.meta = meta;
      var p = post('/rt', { a: 'track', ch: self.name, key: self.key, meta: meta });
      clearInterval(self.tk);
      self.tk = setInterval(function () { post('/rt', { a: 'track', ch: self.name, key: self.key, meta: self.meta }); }, 8000);
      return p;
    },
    presenceState: function () { return this.pres; },
    unsubscribe: function () {
      this.on_ = false; clearTimeout(this.timer); clearInterval(this.tk);
      if (this.meta) post('/rt', { a: 'leave', ch: this.name, key: this.key });
    }
  };

  var client = {
    from: function (t) { return new Q(t); },
    rpc: function (fn, args) { return post('/rpc', { fn: fn, args: args || {} }).then(function (r) { return { data: r.data === undefined ? null : r.data, error: r.error || null }; }); },
    channel: function (name, cfg) { return new Channel(name, cfg); },
    removeChannel: function (ch) { if (ch) ch.unsubscribe(); return Promise.resolve(); },
    apiBase: API,
    accessToken: function () { return token(); },
    auth: {
      getSession: function () { return Promise.resolve({ data: { session: session }, error: null }); },
      signInWithPassword: function (c) {
        return post('/auth', { a: 'login', email: c.email, password: c.password }).then(function (r) {
          if (r.error) return { data: {}, error: r.error };
          session = r.session; store(session); emit('SIGNED_IN');
          return { data: { user: session.user, session: session }, error: null };
        });
      },
      signUpFull: function (body) {
        var b = Object.assign({ a: 'signup' }, body);
        return post('/auth', b).then(function (r) {
          if (r.error) return { data: {}, error: r.error };
          session = r.session; store(session); emit('SIGNED_IN');
          return { data: { user: session.user, session: session }, error: null };
        });
      },
      signOut: function () { session = null; store(null); emit('SIGNED_OUT'); return Promise.resolve({ error: null }); },
      onAuthStateChange: function (cb) { listeners.push(cb); return { data: { subscription: { unsubscribe: function () { listeners = listeners.filter(function (x) { return x !== cb; }); } } } }; },
      check: function () {
        if (!session) return Promise.resolve(null);
        return post('/auth', { a: 'user', token: token() }).then(function (r) {
          if (r.error && /expired/i.test(r.error.message)) { session = null; store(null); }
          return session;
        });
      }
    },
    storage: {
      from: function () {
        return {
          upload: function (path, blob, o) {
            return fetch(API + '/file/' + path.split('/').map(encodeURIComponent).join('/'), { method: 'PUT', headers: { Authorization: 'Bearer ' + token(), 'Content-Type': (o && o.contentType) || blob.type || 'application/octet-stream' }, body: blob })
              .then(function (r) { return r.json().then(function (j) { return r.ok ? { data: { path: path }, error: null } : { data: null, error: { message: j.message || 'Upload failed' } }; }); })
              .catch(function () { return { data: null, error: { message: 'Upload failed' } }; });
          },
          remove: function (paths) { return post('/rm', { paths: paths }).then(function () { return { data: null, error: null }; }); }
        };
      }
    }
  };
  window.supabase = { createClient: function () { return client; } };
})();
