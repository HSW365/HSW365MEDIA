/* BookPub365 author app: sign in, books, upload, sales, payouts, Movie Studio, library, owner desk. */
(function () {
  'use strict';
  var root = document.getElementById('app');
  var S = { me: null, owner: false, plan: null, cfg: null, epsLeft: 0 };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var money = function (c) { return '$' + (Number(c || 0) / 100).toFixed(2); };
  var $ = function (s, el) { return (el || root).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || root).querySelectorAll(s)); };
  var toast = function (t) { window.bpToast && window.bpToast(t); };

  function api(path, body, method) {
    return fetch(path, { method: method || (body ? 'POST' : 'GET'), headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return { ok: false, error: 'Try again.' }; }); })
      .catch(function () { return { ok: false, error: 'No connection. Check your internet.' }; });
  }
  function put(path, blob, type, onProgress) {
    return new Promise(function (resolve) {
      var x = new XMLHttpRequest(); x.open('PUT', path); x.setRequestHeader('Content-Type', type);
      x.upload.onprogress = function (e) { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      x.onload = function () { try { resolve(JSON.parse(x.responseText)); } catch (e) { resolve({ ok: false, error: 'Upload failed.' }); } };
      x.onerror = function () { resolve({ ok: false, error: 'Upload failed. Check your connection.' }); };
      x.send(blob);
    });
  }
  function load() {
    return Promise.all([api('/api/me'), api('/api/config')]).then(function (r) {
      S.me = r[0].user; S.owner = !!r[0].owner; S.plan = r[0].plan; S.epsLeft = r[0].epsLeft; S.cfg = r[1];
    });
  }
  function typeCover(b, w) {
    if (b.cover) return '<div class="book3d" style="--w:' + w + 'px"><div class="book3d-in"><img src="' + esc(b.cover) + '" alt=""><span class="book3d-spine"></span></div></div>';
    var p = b.palette || ['#111014', '#f4eee3', '#ff4d2e'];
    return '<div class="book3d" style="--w:' + w + 'px"><div class="book3d-in"><div class="type-cover" style="--bg:' + p[0] + ';--fg:' + p[1] + ';--ac:' + p[2] + '"><span class="tc-genre">' + esc(b.genre) + '</span><span class="tc-title">' + esc(b.title) + '</span><span class="tc-rule"></span><span class="tc-author">' + esc(b.author) + '</span></div><span class="book3d-spine"></span></div></div>';
  }

  /* ---------- shell ---------- */
  var NAV = [['dashboard', 'Dashboard'], ['books', 'My books'], ['studio', 'Movie Studio'], ['sales', 'Sales & payouts'], ['library', 'My library'], ['settings', 'Settings']];
  function shell(active, inner) {
    var nav = NAV.concat(S.owner ? [['owner', 'Owner desk']] : []).map(function (n) { return '<a href="#/' + n[0] + '" class="' + (n[0] === active ? 'on' : '') + '">' + n[1] + '</a>'; }).join('');
    root.innerHTML = '<div class="wrap app-shell"><aside class="side">' + nav + '<a href="#" id="out">Sign out</a><p class="plan-pill">Plan: <b>' + esc(S.plan.name) + '</b>' +
      (S.owner ? '' : ' · <a href="/pricing">Change</a>') + '</p></aside><section>' + inner + '</section></div>';
    $('#out').onclick = function (e) { e.preventDefault(); api('/api/auth/logout', {}).then(function () { location.hash = '#/login'; load().then(route); }); };
  }

  /* ---------- auth ---------- */
  function authView(kind) {
    var up = kind === 'signup';
    root.innerHTML = '<div class="wrap"><form class="auth panel" id="af" novalidate><p class="eyebrow"><span class="dot"></span>' + (up ? 'Free to join' : 'Welcome back') + '</p>' +
      '<h1 class="display sm">' + (up ? 'Start publishing' : 'Sign in') + '</h1><p class="sub">' + (up ? 'Sell your first book today. No card needed.' : 'Your books, sales and studio are waiting.') + '</p>' +
      (up ? '<div class="field"><label for="n">Name or pen name</label><input id="n" autocomplete="name" required></div>' : '') +
      '<div class="field"><label for="e">Email</label><input id="e" type="email" autocomplete="email" required></div>' +
      '<div class="field"><label for="p">Password</label><input id="p" type="password" autocomplete="' + (up ? 'new-password' : 'current-password') + '" minlength="8" required>' + (up ? '<span class="hint">At least 8 characters.</span>' : '') + '</div>' +
      (up ? '<label class="check"><input type="checkbox" id="agree"> <span>I agree to the <a href="/terms" target="_blank">terms</a> and will only sell books I have the rights to.</span></label>' : '') +
      '<p class="msg" id="m" role="alert"></p><button class="btn btn-accent btn-lg">' + (up ? 'Create my free account' : 'Sign in') + '</button>' +
      '<p class="alt">' + (up ? 'Have an account? <a href="#/login">Sign in</a>' : 'New here? <a href="#/signup">Start free</a>') + '</p></form></div>';
    $('#af').onsubmit = function (e) {
      e.preventDefault(); var m = $('#m'); m.textContent = '';
      if (up && !$('#agree').checked) { m.textContent = 'Please agree to the terms first.'; return; }
      var btn = $('button', $('#af')); btn.disabled = true;
      api('/api/auth/' + kind, { name: up ? $('#n').value : undefined, email: $('#e').value, password: $('#p').value }).then(function (j) {
        btn.disabled = false;
        if (!j.ok) { m.textContent = j.error; return; }
        load().then(function () { location.hash = up ? '#/books/new' : '#/dashboard'; });
      });
    };
  }

  /* ---------- dashboard ---------- */
  function dashboard() {
    shell('dashboard', '<div class="app-loading"><span class="spinner"></span></div>');
    Promise.all([api('/api/my/books'), api('/api/my/sales')]).then(function (r) {
      var books = r[0].books || [], s = r[1];
      var live = books.filter(function (b) { return b.status === 'published'; }).length;
      $('section').innerHTML = '<h1 class="display sm">Hi, ' + esc((S.me.name || '').split(' ')[0]) + '.</h1>' +
        '<div class="stats"><div class="stat"><span>Earned</span><b>' + money(s.earned) + '</b></div><div class="stat"><span>Available</span><b>' + money(s.available) + '</b></div>' +
        '<div class="stat"><span>Books live</span><b>' + live + '</b></div><div class="stat"><span>Episodes left</span><b>' + (S.epsLeft == null ? '∞' : S.epsLeft) + '</b></div></div>' +
        '<div class="panel"><h2>' + (books.length ? 'Keep going' : 'Publish your first book') + '</h2><p class="sub">' + (books.length ? 'Add another book or turn one into a series.' : 'Upload your PDF, write a description and set a price. It takes about five minutes.') + '</p>' +
        '<a class="btn btn-accent" href="#/books/new">Upload a book</a> <a class="btn btn-line" href="#/studio">Open the Movie Studio</a></div>' +
        (s.sales && s.sales.length ? '<div class="panel"><h2>Latest sales</h2><table class="t"><tr><th>Date</th><th>Book</th><th>Price</th><th>You earn</th></tr>' +
          s.sales.slice(0, 8).map(function (x) { return '<tr><td>' + new Date(x.at).toLocaleDateString() + '</td><td>' + esc(x.title) + '</td><td>' + money(x.amount) + '</td><td><b>' + money(x.net) + '</b></td></tr>'; }).join('') + '</table></div>' : '');
    });
  }

  /* ---------- books ---------- */
  function books() {
    shell('books', '<div class="app-loading"><span class="spinner"></span></div>');
    api('/api/my/books').then(function (r) {
      var list = r.books || [];
      $('section').innerHTML = '<div class="panel"><h2>My books</h2><p class="sub">' + (S.plan.books ? list.length + ' of ' + S.plan.books + ' on your plan' : list.length + ' books') + '</p>' +
        '<a class="btn btn-accent" href="#/books/new">Upload a book</a></div><div class="list">' +
        (list.length ? list.map(function (b) {
          return '<div class="item">' + typeCover(b, 70) + '<div><h3>' + esc(b.title) + '</h3><p><span class="badge ' + (b.status === 'published' ? 'live' : '') + '">' + (b.status === 'published' ? 'Live' : 'Draft') + '</span> · ' + (b.price ? money(b.price) : 'Free') + ' · ' + (b.sales || 0) + ' sold</p></div>' +
            '<div class="acts"><a class="btn btn-line" href="#/books/' + b.id + '">Edit</a>' + (b.status === 'published' ? '<a class="btn btn-ghost" href="/book/' + b.slug + '" target="_blank">View</a>' : '') + '</div></div>';
        }).join('') : '<p class="sub">No books yet.</p>') + '</div>';
    });
  }
  function newBook() {
    shell('books', '<form class="panel" id="nb"><h2>New book</h2><p class="sub">Start with the title. You can change everything later.</p><div class="field"><label for="t">Title</label><input id="t" required maxlength="140"></div><p class="msg" id="m"></p><button class="btn btn-accent">Continue</button></form>');
    $('#nb').onsubmit = function (e) {
      e.preventDefault();
      api('/api/books', { title: $('#t').value }).then(function (j) { if (!j.ok) { $('#m').textContent = j.error; return; } location.hash = '#/books/' + j.book.id; });
    };
  }
  function editBook(id) {
    shell('books', '<div class="app-loading"><span class="spinner"></span></div>');
    api('/api/my/books').then(function (r) {
      var b = (r.books || []).filter(function (x) { return x.id === id; })[0];
      if (!b) { $('section').innerHTML = '<div class="panel"><h2>Book not found</h2></div>'; return; }
      var gen = (S.cfg.genres || []).map(function (g) { return '<option' + (g === b.genre ? ' selected' : '') + '>' + esc(g) + '</option>'; }).join('');
      $('section').innerHTML =
        '<div class="panel"><div style="display:flex;gap:26px;align-items:center;flex-wrap:wrap"><div id="cv">' + typeCover(b, 120) + '</div><div><h2>' + esc(b.title) + '</h2><p class="sub"><span class="badge ' + (b.status === 'published' ? 'live' : '') + '">' + (b.status === 'published' ? 'Live' : 'Draft') + '</span> ' +
        (b.status === 'published' ? '<a href="/book/' + b.slug + '" target="_blank">View book page</a>' : '') + '</p></div></div></div>' +
        '<div class="panel"><h2>1. Your book file</h2><p class="sub">PDF up to 50 MB. We read the page count and make your cover and sample pages from it.</p>' +
        '<div class="drop" id="drop" tabindex="0" role="button"><b>' + (b.hasFile ? 'PDF uploaded. Drop a new one to replace it' : 'Drop your PDF here') + '</b><span>or click to choose a file</span></div>' +
        '<input type="file" id="pdf" accept="application/pdf" hidden><div class="prog" id="pg" hidden><i></i></div><p class="msg" id="um" role="status"></p>' +
        '<div class="field" style="margin-top:14px"><label>Cover image (optional)</label><input type="file" id="cov" accept="image/jpeg,image/png,image/webp"><span class="hint">Leave empty to use page 1 of your PDF. Best size: 1600 × 2400.</span></div></div>' +
        '<form class="panel" id="meta"><h2>2. Details readers see</h2>' +
        '<div class="field"><label for="ti">Title</label><input id="ti" value="' + esc(b.title) + '" maxlength="140"></div>' +
        '<div class="field"><label for="su">Subtitle</label><input id="su" value="' + esc(b.subtitle) + '" maxlength="180"></div>' +
        '<div class="row2"><div class="field"><label for="ge">Genre</label><select id="ge">' + gen + '</select></div>' +
        '<div class="field"><label for="pr">Price (USD)</label><input id="pr" type="number" min="0" max="999.99" step="0.01" value="' + (b.price / 100).toFixed(2) + '"><span class="hint">0 makes it free. Most ebooks sell at $4.99 to $14.99.</span></div></div>' +
        '<div class="field"><label for="de">Description</label><textarea id="de" maxlength="6000" placeholder="What is the book about, who is it for, and why should they read it now?">' + esc(b.description) + '</textarea><span class="hint">This text helps Google and readers find your book. Lead with the hook.</span></div>' +
        '<p class="msg" id="mm" role="status"></p><button class="btn btn-ink">Save details</button></form>' +
        '<div class="panel"><h2>3. ' + (b.status === 'published' ? 'It is live' : 'Publish') + '</h2>' +
        (b.status === 'published' ? '<p class="sub">Readers can buy it now.</p><button class="btn btn-line" id="unpub">Unpublish</button>' :
          '<label class="check"><input type="checkbox" id="rights"><span>I own the rights to sell this book, or I have permission from the person who does.</span></label><button class="btn btn-accent btn-lg" id="pub">Publish to the bookstore</button>') +
        ' <button class="btn btn-ghost" id="del">Delete</button><p class="msg" id="pm" role="status"></p></div>';
      wireUpload(b);
      $('#meta').onsubmit = function (e) {
        e.preventDefault();
        api('/api/books/' + id, { title: $('#ti').value, subtitle: $('#su').value, genre: $('#ge').value, price: $('#pr').value, description: $('#de').value }, 'PATCH').then(function (j) {
          var m = $('#mm'); m.className = 'msg' + (j.ok ? ' ok' : ''); m.textContent = j.ok ? 'Saved.' : j.error;
        });
      };
      if ($('#pub')) $('#pub').onclick = function () {
        api('/api/books/' + id, { title: $('#ti').value, subtitle: $('#su').value, genre: $('#ge').value, price: $('#pr').value, description: $('#de').value }, 'PATCH').then(function (j) {
          if (!j.ok) { $('#pm').textContent = j.error; return; }
          api('/api/books/' + id + '/publish', { rights: $('#rights').checked }).then(function (k) {
            if (!k.ok) { $('#pm').textContent = k.error; return; }
            toast('Your book is live.'); editBook(id);
          });
        });
      };
      if ($('#unpub')) $('#unpub').onclick = function () { api('/api/books/' + id + '/unpublish', {}).then(function () { editBook(id); }); };
      $('#del').onclick = function () { if (confirm('Delete this book? Readers who bought it keep their copy.')) api('/api/books/' + id + '/delete', {}).then(function () { location.hash = '#/books'; }); };
    });
  }
  function wireUpload(b) {
    var drop = $('#drop'), inp = $('#pdf'), pg = $('#pg'), um = $('#um');
    drop.onclick = function () { inp.click(); };
    drop.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); } };
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer.files[0]) go(e.dataTransfer.files[0]); });
    inp.onchange = function () { if (inp.files[0]) go(inp.files[0]); };
    $('#cov').onchange = function () {
      var f = this.files[0]; if (!f) return;
      if (f.size > 4 * 1048576) { um.textContent = 'Cover must be under 4 MB.'; return; }
      um.textContent = 'Uploading cover…';
      put('/api/books/' + b.id + '/file/cover', f, f.type).then(function (j) { um.textContent = j.ok ? 'Cover saved.' : j.error; um.className = 'msg' + (j.ok ? ' ok' : ''); if (j.ok) $('#cv').innerHTML = typeCover(j.book, 120); });
    };
    function go(f) {
      um.className = 'msg'; um.textContent = '';
      if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) { um.textContent = 'That file is not a PDF.'; return; }
      if (f.size > 50 * 1048576) { um.textContent = 'PDF must be under 50 MB.'; return; }
      pg.hidden = false; $('i', pg).style.width = '0';
      um.textContent = 'Uploading ' + f.name + '…';
      put('/api/books/' + b.id + '/file/pdf', f, 'application/pdf', function (p) { $('i', pg).style.width = Math.round(p * 85) + '%'; }).then(function (j) {
        if (!j.ok) { um.textContent = j.error; pg.hidden = true; return; }
        um.textContent = 'Making your cover and sample pages…';
        return previews(f, b, !b.cover).then(function () { $('i', pg).style.width = '100%'; um.className = 'msg ok'; um.textContent = 'Uploaded. Fill in the details below, then publish.'; editBook(b.id); });
      }).catch(function () { um.textContent = 'Upload failed. Try again.'; });
    }
  }
  /* Page count, page-1 cover and the first sample pages, rendered in the browser with PDF.js. */
  function previews(file, b, makeCover) {
    if (!window.pdfjsLib) return Promise.resolve();
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/static/js/vendor/pdf.worker.min.js';
    return file.arrayBuffer().then(function (buf) { return window.pdfjsLib.getDocument({ data: buf }).promise; }).then(function (pdf) {
      var jobs = [api('/api/books/' + b.id, { pages: pdf.numPages }, 'PATCH')];
      var pages = [];
      for (var i = 1; i <= Math.min(pdf.numPages, 5); i++) pages.push(i);
      return pages.reduce(function (p, n) {
        return p.then(function () {
          return pdf.getPage(n).then(function (page) {
            var vp = page.getViewport({ scale: 1 }); var scale = 1400 / vp.height; var v = page.getViewport({ scale: scale });
            var c = document.createElement('canvas'); c.width = v.width; c.height = v.height;
            var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
            return page.render({ canvasContext: ctx, viewport: v }).promise.then(function () {
              return new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.86); });
            }).then(function (blob) {
              if (n === 1 && makeCover) jobs.push(put('/api/books/' + b.id + '/file/cover', blob, 'image/jpeg'));
              if (n >= 2 || !makeCover) jobs.push(put('/api/books/' + b.id + '/file/sample/' + (makeCover ? n - 2 : n - 1), blob, 'image/jpeg'));
            });
          });
        });
      }, Promise.resolve()).then(function () { return Promise.all(jobs); });
    }).catch(function () {});
  }

  /* ---------- sales ---------- */
  function sales() {
    shell('sales', '<div class="app-loading"><span class="spinner"></span></div>');
    api('/api/my/sales').then(function (s) {
      $('section').innerHTML = '<div class="stats"><div class="stat"><span>Earned</span><b>' + money(s.earned) + '</b></div><div class="stat"><span>Paid out</span><b>' + money(s.paidOut) + '</b></div>' +
        '<div class="stat"><span>On the way</span><b>' + money(s.pending) + '</b></div><div class="stat"><span>Available</span><b>' + money(s.available) + '</b></div></div>' +
        '<div class="panel"><h2>Get paid</h2><p class="sub">' + (S.me.payout && S.me.payout.handle ? 'Payouts go to ' + esc(S.me.payout.method) + ': ' + esc(S.me.payout.handle) + '. <a href="#/settings">Change</a>' : 'Add where you want your money in <a href="#/settings">Settings</a>.') + ' Minimum $25.</p>' +
        '<button class="btn btn-accent" id="po"' + (s.available >= 2500 ? '' : ' disabled') + '>Request ' + money(s.available) + '</button><p class="msg" id="m"></p></div>' +
        '<div class="panel"><h2>Sales</h2>' + (s.sales.length ? '<table class="t"><tr><th>Date</th><th>Book</th><th>Price</th><th>Fee</th><th>You earn</th></tr>' + s.sales.map(function (x) {
          return '<tr><td>' + new Date(x.at).toLocaleDateString() + '</td><td>' + esc(x.title) + '</td><td>' + money(x.amount) + '</td><td>' + money(x.fee) + '</td><td><b>' + money(x.net) + '</b></td></tr>'; }).join('') + '</table>' : '<p class="sub">No sales yet. Share your book link to get the first one.</p>') + '</div>' +
        (s.payouts.length ? '<div class="panel"><h2>Payouts</h2><table class="t"><tr><th>Requested</th><th>Amount</th><th>To</th><th>Status</th></tr>' + s.payouts.map(function (p) {
          return '<tr><td>' + new Date(p.at).toLocaleDateString() + '</td><td>' + money(p.amount) + '</td><td>' + esc(p.method) + '</td><td><span class="badge ' + (p.status === 'paid' ? 'live' : 'work') + '">' + esc(p.status) + '</span></td></tr>'; }).join('') + '</table></div>' : '');
      $('#po').onclick = function () { api('/api/payouts', {}).then(function (j) { if (!j.ok) { $('#m').textContent = j.error; return; } toast('Payout requested.'); sales(); }); };
    });
  }

  /* ---------- library ---------- */
  function library() {
    shell('library', '<div class="app-loading"><span class="spinner"></span></div>');
    api('/api/my/library').then(function (r) {
      var o = r.orders || [];
      $('section').innerHTML = '<div class="panel"><h2>My library</h2><p class="sub">Every book you bought or got free, ready to download again.</p></div><div class="list">' +
        (o.length ? o.map(function (x) { var b = x.book || { title: 'Book', genre: '', author: '' };
          return '<div class="item">' + typeCover(b, 70) + '<div><h3>' + esc(b.title) + '</h3><p>' + esc(b.author) + ' · ' + new Date(x.at).toLocaleDateString() + '</p></div><div class="acts"><a class="btn btn-accent" href="' + esc(x.url) + '">Download</a></div></div>'; }).join('') :
          '<p class="sub">Nothing here yet. <a href="/store">Browse the bookstore</a>.</p>') + '</div>';
    });
  }

  /* ---------- Movie Studio ---------- */
  var pollT = null;
  function studio() {
    clearTimeout(pollT);
    shell('studio', '<div class="app-loading"><span class="spinner"></span></div>');
    Promise.all([api('/api/my/books'), api('/api/series')]).then(function (r) {
      var mine = (r[0].books || []).filter(function (b) { return b.hasFile; }), list = r[1].series || [];
      var left = r[1].left;
      var opts = mine.map(function (b) { return '<option value="' + b.id + '">' + esc(b.title) + '</option>'; }).join('');
      var yt = S.me.yt && S.me.yt.channel ? 'Posting to <b>' + esc(S.me.yt.channel) + '</b>. <a href="/yt/connect">Switch</a>' :
        (S.cfg.youtube ? '<a class="btn btn-line" href="/yt/connect">Connect your YouTube</a>' : 'Download episodes and upload them to your channel. One-tap posting opens soon.');
      $('section').innerHTML =
        '<div class="panel"><h2>Movie Studio</h2><p class="sub">Turn a book into a short series. ' + (left == null ? 'Unlimited episodes on your plan.' : left + ' episode(s) left this period.') + '</p>' +
        (S.cfg.studio ? '' : '<p class="note">The studio films once it is connected at launch. You can line up a series now.</p>') +
        (mine.length ? '<form id="sf"><div class="row2"><div class="field"><label for="sb">Book</label><select id="sb">' + opts + '</select></div>' +
          '<div class="field"><label for="se">Episodes in the series</label><select id="se">' + [3, 4, 5, 6, 8, 10, 12].map(function (n) { return '<option' + (n === 5 ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></div></div>' +
          '<div class="field"><label>Format</label><div class="seg" id="sa"><button type="button" class="on" data-v="9:16">Vertical · Shorts</button><button type="button" data-v="16:9">Widescreen · YouTube</button></div></div>' +
          '<div class="field"><label>Look</label><div class="seg" id="sl"><button type="button" class="on" data-v="cinematic">Cinematic</button><button type="button" data-v="noir">Noir</button><button type="button" data-v="documentary">Documentary</button><button type="button" data-v="anime">Animated</button></div></div>' +
          '<div class="field"><label for="sfilm">Film now</label><select id="sfilm">' + [1, 2, 3].map(function (n) { return '<option>' + n + '</option>'; }).join('') + '</select><span class="hint">The script covers every episode. You choose how many to film now; film the rest later.</span></div>' +
          (S.owner ? '<label class="check"><input type="checkbox" id="hs"><span>Post finished episodes to @HOODSTAR365 after I approve each one.</span></label>' : '') +
          '<p class="msg" id="m"></p><button class="btn btn-accent btn-lg">Make my series</button></form>' : '<p class="sub">Upload a book PDF first. <a href="#/books/new">Upload a book</a></p>') +
        '<p class="note">' + yt + '</p></div><div id="sl2">' + list.map(seriesCard).join('') + '</div>';
      $$('.seg').forEach(function (g) { $$('button', g).forEach(function (bt) { bt.onclick = function () { $$('button', g).forEach(function (x) { x.classList.toggle('on', x === bt); }); }; }); });
      if ($('#sf')) $('#sf').onsubmit = function (e) {
        e.preventDefault();
        api('/api/series', { bookId: $('#sb').value, episodes: $('#se').value, film: $('#sfilm').value, aspect: $('#sa .on').dataset.v, look: $('#sl .on').dataset.v, postHoodstar: $('#hs') && $('#hs').checked })
          .then(function (j) { if (!j.ok) { $('#m').textContent = j.error; return; } toast('Your series is in the studio.'); studio(); });
      };
      wireSeries();
      if (list.some(function (s) { return /queued|adapting|rendering|post_queued/.test(s.status); })) pollT = setTimeout(function () { if (location.hash.indexOf('#/studio') === 0) studio(); }, 30000);
    });
  }
  function seriesCard(s) {
    var badge = { queued: ['Queued', 'work'], adapting: ['Writing the script', 'work'], ready: ['Ready', 'live'], render_queued: ['Filming queued', 'work'], rendering: ['Filming', 'work'], post_queued: ['Posting', 'work'], failed: ['Needs a retry', 'bad'] }[s.status] || [s.status, ''];
    var eps = (s.eps || []).map(function (e) {
      var acts = e.video ? '<a class="btn btn-ghost" href="' + e.video + '?dl=1">Download</a>' +
        (e.youtube ? '<a class="btn btn-line" href="' + esc(e.youtube) + '" target="_blank" rel="noopener">On YouTube</a>' : e.posting ? '<span class="badge work">Posting</span>' :
          ((S.me.yt && S.me.yt.channel) || S.owner ? '<button class="btn btn-accent" data-yt="' + s.id + '" data-n="' + e.n + '">Post to YouTube</button>' : '')) :
        (s.renderEps.indexOf(e.n) >= 0 ? '<span class="badge work">Filming</span>' : '<button class="btn btn-line" data-film="' + s.id + '" data-n="' + e.n + '">Film this</button>');
      return '<div class="ep' + (s.aspect === '16:9' ? ' wide' : '') + '">' + (e.video ? '<video src="' + e.video + '" controls preload="metadata" playsinline></video>' : '') +
        '<h4>EP ' + e.n + ' · ' + esc(e.title) + '</h4>' + (e.logline ? '<p>' + esc(e.logline) + '</p>' : '') + '<div>' + acts + '</div></div>';
    }).join('');
    return '<div class="panel"><h2>' + esc(s.title) + '</h2><p class="sub"><span class="badge ' + badge[1] + '">' + badge[0] + '</span> · ' + s.episodes + ' episodes · ' + (s.aspect === '9:16' ? 'Vertical' : 'Widescreen') + ' · ' + esc(s.progress || '') + '</p>' +
      (s.error ? '<p class="msg">' + esc(s.error) + ' <button class="btn btn-line" data-retry="' + s.id + '">Retry</button></p>' : '') + (s.logline ? '<p>' + esc(s.logline) + '</p>' : '') + (eps ? '<div class="eps">' + eps + '</div>' : '') + '</div>';
  }
  function wireSeries() {
    $$('[data-retry]').forEach(function (b) { b.onclick = function () { b.disabled = true; api('/api/series/' + b.dataset.retry + '/retry', {}).then(function () { studio(); }); }; });
    $$('[data-film]').forEach(function (b) { b.onclick = function () { b.disabled = true; api('/api/series/' + b.dataset.film + '/film', { episodes: [Number(b.dataset.n)] }).then(function (j) { if (!j.ok) { toast(j.error); b.disabled = false; return; } studio(); }); }; });
    $$('[data-yt]').forEach(function (b) {
      b.onclick = function () {
        var hs = S.owner && !(S.me.yt && S.me.yt.channel);
        if (!confirm('Post episode ' + b.dataset.n + ' publicly to ' + (hs ? '@HOODSTAR365' : 'your YouTube channel') + '?')) return;
        b.disabled = true; b.textContent = 'Posting…';
        api('/api/series/' + b.dataset.yt + '/youtube/' + b.dataset.n, { privacy: 'public', channel: hs ? 'hoodstar365' : '' }).then(function (j) {
          if (!j.ok) { toast(j.error); b.disabled = false; b.textContent = 'Post to YouTube'; return; } toast(j.queued ? 'Posting to @HOODSTAR365.' : 'Posted to YouTube.'); studio();
        });
      };
    });
  }

  /* ---------- settings & upgrade ---------- */
  function settings() {
    var p = S.me.payout || {};
    shell('settings', '<form class="panel" id="st"><h2>Settings</h2><p class="sub">' + esc(S.me.email) + '</p>' +
      '<div class="field"><label for="n">Name or pen name</label><input id="n" value="' + esc(S.me.name) + '"></div>' +
      '<div class="field"><label for="bio">Author bio</label><textarea id="bio" maxlength="1200">' + esc(S.me.bio) + '</textarea></div>' +
      '<div class="row2"><div class="field"><label for="pm">Get paid with</label><select id="pm">' + [['paypal', 'PayPal'], ['cashapp', 'Cash App'], ['zelle', 'Zelle'], ['venmo', 'Venmo']].map(function (o) { return '<option value="' + o[0] + '"' + (p.method === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="ph">Your PayPal email, $cashtag, Zelle or Venmo handle</label><input id="ph" value="' + esc(p.handle || '') + '"></div></div>' +
      '<p class="msg" id="m"></p><button class="btn btn-ink">Save</button> <a class="btn btn-line" href="/author/' + esc(S.me.id) + '" target="_blank">My author page</a></form>' +
      '<div class="panel"><h2>Plan</h2><p class="sub">You are on <b>' + esc(S.plan.name) + '</b>.</p><a class="btn btn-accent" href="/pricing">See plans</a></div>');
    $('#st').onsubmit = function (e) {
      e.preventDefault();
      api('/api/profile', { name: $('#n').value, bio: $('#bio').value, payout: { method: $('#pm').value, handle: $('#ph').value } }).then(function (j) {
        $('#m').className = 'msg' + (j.ok ? ' ok' : ''); $('#m').textContent = j.ok ? 'Saved.' : j.error; if (j.ok) S.me = j.user;
      });
    };
  }
  function upgrade(plan) {
    shell('settings', '<div class="panel"><h2>Opening checkout…</h2><p class="msg" id="m"></p></div>');
    api('/api/checkout/plan', { plan: plan }).then(function (j) { if (j.url) location.href = j.url; else $('#m').textContent = j.error; });
  }

  /* ---------- owner desk ---------- */
  function owner() {
    if (!S.owner) { location.hash = '#/dashboard'; return; }
    shell('owner', '<div class="app-loading"><span class="spinner"></span></div>');
    api('/api/admin/overview').then(function (o) {
      var t = o.totals || {};
      $('section').innerHTML = '<h1 class="display sm">Owner desk</h1>' +
        '<div class="stats"><div class="stat"><span>Authors</span><b>' + t.authors + '</b></div><div class="stat"><span>Books live</span><b>' + t.books + '</b></div>' +
        '<div class="stat"><span>Sales</span><b>' + money(t.gross) + '</b></div><div class="stat"><span>Plan revenue / mo</span><b>$' + (t.mrr || 0) + '</b></div></div>' +
        '<div class="panel"><h2>Status</h2><table class="t"><tr><td>Storage</td><td>' + (o.storage === 'github' ? '<span class="badge live">Private GitHub vault</span>' : '<span class="badge work">Server disk (preview only, resets on restart)</span>') + '</td></tr>' +
        '<tr><td>Card payments</td><td>' + (o.payments ? '<span class="badge live">On</span>' : '<span class="badge work">Off</span>') + '</td></tr>' +
        '<tr><td>Site</td><td>' + (o.preview ? '<span class="badge work">Private preview</span>' : '<span class="badge live">Public</span>') + '</td></tr>' +
        '<tr><td>Plan checkout</td><td>' + (o.plansLive ? '<span class="badge live">On</span>' : '<span class="badge work">Off until you approve prices</span>') + '</td></tr></table></div>' +
        '<div class="panel"><h2>Payout requests</h2>' + (o.payouts.length ? '<table class="t"><tr><th>Author</th><th>Amount</th><th>Send to</th><th></th></tr>' + o.payouts.map(function (p) {
          return '<tr><td>' + esc(p.name) + '<br><small>' + esc(p.email) + '</small></td><td><b>' + money(p.amount) + '</b></td><td>' + esc(p.method) + ': ' + esc(p.handle) + '</td><td><button class="btn btn-accent" data-paid="' + p.id + '">Mark paid</button></td></tr>'; }).join('') + '</table>' : '<p class="sub">None waiting.</p>') + '</div>' +
        '<div class="panel"><h2>Books</h2>' + (o.books.length ? '<table class="t"><tr><th>Book</th><th>Author</th><th>Status</th><th>Sold</th><th></th></tr>' + o.books.map(function (b) {
          return '<tr><td><a href="/book/' + esc(b.slug) + '" target="_blank">' + esc(b.title) + '</a></td><td>' + esc(b.author) + '<br><small>' + esc(b.authorEmail || '') + '</small></td><td>' + esc(b.status) + '</td><td>' + (b.sales || 0) + '</td><td>' +
            (b.status !== 'removed' ? '<button class="btn btn-ghost" data-take="' + b.id + '">Take down</button>' : '') + '</td></tr>'; }).join('') + '</table>' : '<p class="sub">No author books yet.</p>') + '</div>';
      $$('[data-paid]').forEach(function (b) { b.onclick = function () { if (confirm('Did you send this payout?')) api('/api/admin/payouts/' + b.dataset.paid + '/paid', {}).then(owner); }; });
      $$('[data-take]').forEach(function (b) { b.onclick = function () { if (confirm('Take this book down from the store?')) api('/api/admin/books/' + b.dataset.take + '/takedown', {}).then(owner); }; });
    });
  }

  /* ---------- router ---------- */
  function route() {
    var h = (location.hash || '#/dashboard').slice(2).split('/');
    if (!S.me && h[0] !== 'signup' && h[0] !== 'login') { if (h[0] === 'upgrade') sessionStorage.setItem('bpNext', location.hash); location.hash = '#/signup'; return; }
    if (S.me && (h[0] === 'signup' || h[0] === 'login')) { var nx = sessionStorage.getItem('bpNext'); sessionStorage.removeItem('bpNext'); location.hash = nx || '#/dashboard'; return; }
    window.scrollTo(0, 0);
    switch (h[0]) {
      case 'signup': return authView('signup');
      case 'login': return authView('login');
      case 'books': return h[1] === 'new' ? newBook() : h[1] ? editBook(h[1]) : books();
      case 'sales': return sales();
      case 'library': return library();
      case 'studio': return studio();
      case 'settings': return settings();
      case 'upgrade': return upgrade(h[1]);
      case 'owner': return owner();
      default: return dashboard();
    }
  }
  window.addEventListener('hashchange', route);
  load().then(route);
})();
