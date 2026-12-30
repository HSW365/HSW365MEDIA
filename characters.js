/* HSW365 Stream Characters: original cartoon characters that follow your face live.
 * Runs in the browser. Face tracking happens on the device.
 *
 *   HSWChar.wrap(cameraTrack, {width,height,fps}) -> MediaStreamTrack showing the character
 *   HSWChar.pick(id | '')   HSWChar.current()   HSWChar.setScene('set' | 'room')
 *   HSWChar.panel(element, onChange)   renders search + character grid
 *
 * All characters are invented. They are not based on any real person.
 */
(function () {
  'use strict';
  var MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
  var MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
  var INK = '#17131c';

  /* ---------- Cast ---------- */
  var CAST = [
    { id: 'senator', name: 'Senator Slick', tags: 'politician senator government congress washington election debate campaign', skin: '#f0b893', hair: 'pomp', hc: '#d9dce4', brow: 1.3, nose: 'bulb', chin: 1.12, body: 'suit', c1: '#1f2f5c', c2: '#2fa866', bg: 'flags' },
    { id: 'president', name: 'President Whoever', tags: 'politician president government white house leader election commander', skin: '#c98a5e', hair: 'side', hc: '#5b5f6b', stache: '#5b5f6b', brow: 1.2, nose: 'long', chin: 1.05, hat: 'top', body: 'suit', c1: '#23232b', c2: '#d33a3a', sash: 1, bg: 'flags' },
    { id: 'mayor', name: 'Mayor Maybe', tags: 'politician mayor governor city government woman lady campaign', skin: '#8d5a3b', hair: 'bob', hc: '#2a1a16', lash: 1, lips: '#c2264b', brow: .8, nose: 'small', chin: .98, body: 'suit', c1: '#b3243f', c2: '#f3e3c8', pearls: 1, bg: 'city' },
    { id: 'anchor', name: 'Chip Breaking', tags: 'news anchor reporter journalist tv host breaking media', skin: '#eeb48c', hair: 'swoop', hc: '#6b3d1f', brow: 1, nose: 'long', chin: 1.16, teeth: 1, body: 'suit', c1: '#39406b', c2: '#ef4444', bg: 'news' },
    { id: 'mogul', name: 'Big Fortune', tags: 'rapper rap mogul hip hop music artist celebrity star producer boss', skin: '#7a4a2e', hair: 'fade', hc: '#17120f', beard: '#17120f', brow: 1.1, nose: 'wide', glasses: 'shades', hat: 'snap', hatc: '#a855f7', body: 'hoodie', c1: '#191921', c2: '#fbbf24', chain: 1, bg: 'stage' },
    { id: 'diva', name: 'Diva Deluxe', tags: 'singer pop star celebrity diva music actress famous woman queen', skin: '#a9673f', hair: 'big', hc: '#8b2fd6', lash: 1, lips: '#ff3d8b', brow: .8, nose: 'small', chin: .96, glasses: 'star', body: 'gown', c1: '#ff3d8b', c2: '#fbbf24', bg: 'stage' },
    { id: 'actor', name: 'Rock Leadman', tags: 'actor movie star hollywood celebrity action hero famous', skin: '#d99b6c', hair: 'swoop', hc: '#15110f', stubble: 1, brow: 1.4, nose: 'long', chin: 1.2, teeth: 1, body: 'jacket', c1: '#5a3522', c2: '#f1f1f6', bg: 'red' },
    { id: 'mogultech', name: 'Zed Rocket', tags: 'billionaire tech ceo businessman rich entrepreneur business startup', skin: '#f3c6a5', hair: 'spike', hc: '#c7ced9', brow: .7, nose: 'small', chin: 1.05, glasses: 'visor', body: 'turtle', c1: '#2b3040', c2: '#22d3ee', bg: 'space' },
    { id: 'coach', name: 'Coach Whistle', tags: 'coach sports basketball football athlete player trainer', skin: '#94593a', hair: 'fade', hc: '#221814', stache: '#221814', brow: 1.3, nose: 'wide', chin: 1.06, hat: 'snap', hatc: '#ef4444', body: 'track', c1: '#ef4444', c2: '#f1f1f6', whistle: 1, bg: 'court' },
    { id: 'wrestler', name: 'The Masked Hammer', tags: 'wrestler fighter boxer athlete sports mma champion mask', skin: '#d79a6e', hair: 'none', mask: '#1f6fe0', mask2: '#fbbf24', brow: 0, nose: 'none', chin: 1.14, body: 'bare', c1: '#d79a6e', c2: '#fbbf24', bg: 'stage' },
    { id: 'judge', name: 'Judge Nope', tags: 'judge court lawyer law tv host justice', skin: '#e9b796', hair: 'wig', hc: '#eceaf1', brow: 1.4, bc: '#8b8792', nose: 'long', chin: 1.02, glasses: 'half', body: 'robe', c1: '#1b1820', c2: '#ffffff', bg: 'court2' },
    { id: 'granny', name: 'Granny Smoke', tags: 'grandma granny old lady woman funny auntie elder', skin: '#b87a55', hair: 'bun', hc: '#cfd1da', lash: 1, lips: '#b4324f', brow: .7, bc: '#a5a7b2', nose: 'bulb', chin: .96, glasses: 'round', wrinkles: 1, body: 'gown', c1: '#5d7f63', c2: '#f1e2ef', pearls: 1, bg: 'room' },
    { id: 'robot', name: 'RO-365', tags: 'robot ai android machine future tech', type: 'robot', skin: '#aab4c6', body: 'metal', c1: '#7c879c', c2: '#22d3ee', bg: 'space' },
    { id: 'alien', name: 'Zorp', tags: 'alien space ufo monster green creature', type: 'alien', skin: '#79cf6b', body: 'turtle', c1: '#4a2a86', c2: '#a7f3d0', bg: 'space' },
    { id: 'lion', name: 'King Leo', tags: 'lion king animal cat royal crown beast', type: 'lion', skin: '#e9a94b', hat: 'crown', body: 'robe', c1: '#8f1d3a', c2: '#fbbf24', bg: 'red' }
  ];
  var byId = {}; CAST.forEach(function (c) { byId[c.id] = c; });
  // Words people type that mean the same thing.
  var ALSO = { rap: 'rapper', politics: 'politician', celeb: 'celebrity', celebs: 'celebrity', politicians: 'politician', celebrities: 'celebrity', rappers: 'rapper', prez: 'president', ball: 'basketball', funny: '' };

  function load(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  var cur = load('hsw-char', ''); if (!byId[cur]) cur = '';
  var scene = load('hsw-char-scene', 'set') === 'room' ? 'room' : 'set';

  /* ---------- Colour and shape helpers ---------- */
  function mix(hex, to, a) {
    var p = function (h, i) { return parseInt(h.substr(1 + i * 2, 2), 16); }, o = '#';
    for (var i = 0; i < 3; i++) o += Math.round(p(hex, i) * (1 - a) + p(to, i) * a).toString(16).padStart(2, '0');
    return o;
  }
  function dk(c, a) { return mix(c, '#120a1a', a == null ? .25 : a); }
  function lt(c, a) { return mix(c, '#ffffff', a == null ? .25 : a); }
  function shape(g, fill, fn, line) {
    g.beginPath(); fn(g); if (fill) { g.fillStyle = fill; g.fill(); }
    if (line !== 0) { g.strokeStyle = INK; g.lineWidth = line || .045; g.lineJoin = g.lineCap = 'round'; g.stroke(); }
  }
  function stroke(g, col, w, fn) { g.beginPath(); fn(g); g.strokeStyle = col; g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.stroke(); }
  function ell(x, y, rx, ry, r) { return function (g) { g.ellipse(x, y, Math.max(.001, rx), Math.max(.001, ry), r || 0, 0, 6.2832); }; }
  function rr(x, y, w, h, r) { return function (g) { g.roundRect(x, y, w, h, r); }; }
  function star(g, x, y, r, n, inner) { for (var i = 0; i <= n * 2; i++) { var a = -Math.PI / 2 + i * Math.PI / n, q = i % 2 ? r * (inner || .45) : r; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * q, y + Math.sin(a) * q); } g.closePath(); }

  /* ---------- Sets behind the character ---------- */
  function backdrop(g, c, W, H, t) {
    var grad = function (a, b) { var l = g.createLinearGradient(0, 0, 0, H); l.addColorStop(0, a); l.addColorStop(1, b); g.fillStyle = l; g.fillRect(0, 0, W, H); };
    var i, x, k = c.bg;
    if (k === 'flags') {
      grad('#24386b', '#101a36');
      for (i = 0; i < 9; i++) { g.fillStyle = i % 2 ? 'rgba(255,255,255,.045)' : 'rgba(0,0,0,.12)'; g.fillRect(i * W / 9, 0, W / 9, H); }
      [[.03, 1], [.79, -1]].forEach(function (f) {
        var fx = W * f[0], fw = W * .18;
        g.fillStyle = '#c9a24a'; g.fillRect(f[1] > 0 ? fx : fx + fw, H * .1, W * .008, H * .9);
        for (var s = 0; s < 6; s++) {
          g.fillStyle = s % 2 ? '#f1ead9' : '#b7313f'; g.beginPath();
          var y0 = H * (.16 + s * .075), wv = function (u) { return Math.sin(u * 5 + t * 1.4) * H * .012; };
          for (var u = 0; u <= 1.001; u += .1) g[u ? 'lineTo' : 'moveTo'](fx + u * fw, y0 + wv(u));
          for (u = 1; u >= -.001; u -= .1) g.lineTo(fx + u * fw, y0 + H * .078 + wv(u));
          g.fill();
        }
      });
    } else if (k === 'news') {
      grad('#15275e', '#070d25');
      for (i = 0; i < 16; i++) { x = ((i * 137 + t * 14 * (1 + i % 3)) % (W * 1.2)) - W * .1; g.fillStyle = 'rgba(80,150,255,' + (.06 + (i % 4) * .03) + ')'; g.fillRect(x, H * ((i * 29) % 80) / 100, W * .13, H * .035); }
      stroke(g, 'rgba(120,180,255,.25)', H * .006, function () { g.arc(W * .82, H * .32, H * .2, 0, 6.3); g.moveTo(W * .82 + H * .2, H * .32); g.ellipse(W * .82, H * .32, H * .2, H * .07, 0, 0, 6.3); g.moveTo(W * .82 + H * .08, H * .32); g.ellipse(W * .82, H * .32, H * .08, H * .2, 0, 0, 6.3); });
    } else if (k === 'stage') {
      grad('#2a1048', '#0b0614');
      for (i = 0; i < 5; i++) {
        var a = Math.sin(t * .7 + i * 1.3) * .25, bx = W * (i + .5) / 5; g.fillStyle = ['rgba(34,211,238,.16)', 'rgba(168,85,247,.2)', 'rgba(239,68,68,.16)', 'rgba(251,191,36,.14)', 'rgba(168,85,247,.2)'][i];
        g.beginPath(); g.moveTo(bx, -10); g.lineTo(bx + (a - .16) * H * 1.3, H); g.lineTo(bx + (a + .16) * H * 1.3, H); g.fill();
      }
    } else if (k === 'space') {
      grad('#151038', '#05060f');
      for (i = 0; i < 70; i++) { g.globalAlpha = .35 + .5 * Math.abs(Math.sin(t + i)); g.fillStyle = '#fff'; g.fillRect((i * 97.3) % W, (i * 53.7) % H, 1 + i % 3, 1 + i % 3); }
      g.globalAlpha = 1; g.fillStyle = '#6a3fb5'; g.beginPath(); g.arc(W * .84, H * .24, H * .13, 0, 7); g.fill(); stroke(g, '#fbbf24', H * .012, function () { g.ellipse(W * .84, H * .24, H * .21, H * .04, -.3, 0, 7); });
    } else if (k === 'court') {
      grad('#c98238', '#7c4518'); g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = H * .008;
      g.beginPath(); g.arc(W * .5, H * .95, H * .62, Math.PI, 0); g.stroke(); g.fillStyle = 'rgba(0,0,0,.08)'; for (i = 0; i < 14; i += 2) g.fillRect(i * W / 14, 0, W / 14, H);
    } else if (k === 'court2') {
      grad('#5b321d', '#28130a'); g.fillStyle = 'rgba(0,0,0,.22)'; for (i = 0; i < 6; i++) g.fillRect(W * (i / 6 + .015), H * .06, W * .137, H * .6);
      g.fillStyle = '#d9c9a3'; for (i = 0; i < 2; i++) g.fillRect(W * (i ? .92 : .02), 0, W * .06, H);
    } else if (k === 'city') {
      grad('#ff9d6c', '#7a3f7c');
      for (i = 0; i < 15; i++) { var bh = H * (.25 + ((i * 37) % 40) / 100); g.fillStyle = i % 2 ? '#3a2354' : '#2c1a44'; g.fillRect(i * W / 15, H - bh, W / 14, bh); g.fillStyle = 'rgba(255,220,140,.6)'; for (var w = 0; w < 5; w++) g.fillRect(i * W / 15 + W * .012 + (w % 2) * W * .025, H - bh + H * .04 + w * H * .06, W * .01, H * .02); }
    } else if (k === 'red') {
      grad('#a01c33', '#4a0a1a'); for (i = 0; i < 12; i++) { g.fillStyle = i % 2 ? 'rgba(0,0,0,.18)' : 'rgba(255,255,255,.04)'; g.fillRect(i * W / 12, 0, W / 12, H); }
    } else {
      grad('#d8b48a', '#9c6d4c'); g.fillStyle = 'rgba(255,255,255,.12)'; for (i = 0; i < 40; i++) { g.beginPath(); g.arc((i % 8 + .5 + (i >> 3) % 2 * .5) * W / 8, ((i >> 3) + .5) * H / 5, H * .02, 0, 7); g.fill(); }
    }
    var v = g.createRadialGradient(W / 2, H * .45, H * .2, W / 2, H * .5, W * .7); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.5)'); g.fillStyle = v; g.fillRect(0, 0, W, H);
  }

  /* ---------- Body (drawn in head units, chin near y = 1) ---------- */
  function body(g, c) {
    var b = c.body, neck = b === 'bare' ? c.c1 : c.skin;
    shape(g, dk(neck, .2), rr(-.42, .55, .84, 1.1, .2));
    var sh = function (g) { g.moveTo(-.42, 1.28); g.bezierCurveTo(-1.2, 1.42, -1.95, 1.5, -2.15, 2.5); g.lineTo(-2.3, 5); g.lineTo(2.3, 5); g.lineTo(2.15, 2.5); g.bezierCurveTo(1.95, 1.5, 1.2, 1.42, .42, 1.28); g.quadraticCurveTo(0, 1.7, -.42, 1.28); };
    var l = g.createLinearGradient(-2, 0, 2, 0); l.addColorStop(0, lt(c.c1, .1)); l.addColorStop(.6, c.c1); l.addColorStop(1, dk(c.c1, .4));
    shape(g, l, sh);
    if (b === 'suit' || b === 'jacket') {
      shape(g, '#f6f3ee', function () { g.moveTo(-.46, 1.24); g.lineTo(0, 3.4); g.lineTo(.46, 1.24); g.quadraticCurveTo(0, 1.6, -.46, 1.24); });
      if (b === 'suit') { shape(g, c.c2, function () { g.moveTo(-.15, 1.56); g.lineTo(.15, 1.56); g.lineTo(.1, 1.8); g.lineTo(.22, 3); g.lineTo(0, 3.3); g.lineTo(-.22, 3); g.lineTo(-.1, 1.8); g.closePath(); }); }
      [-1, 1].forEach(function (s) { shape(g, lt(c.c1, .12), function () { g.moveTo(s * .46, 1.22); g.lineTo(s * 1.0, 1.9); g.lineTo(s * .72, 2.05); g.lineTo(s * .86, 2.25); g.lineTo(0, 3.6); g.closePath(); }); shape(g, '#fff', function () { g.moveTo(s * .44, 1.18); g.lineTo(s * .6, 1.5); g.lineTo(s * .2, 1.72); g.lineTo(s * .06, 1.5); g.closePath(); }, .035); });
      if (c.sash) stroke(g, c.c2, .3, function () { g.moveTo(-1.35, 1.6); g.lineTo(1.2, 4); });
    } else if (b === 'hoodie') {
      stroke(g, INK, .5, function () { g.arc(0, 1.12, .62, .35, Math.PI - .35); }); stroke(g, lt(c.c1, .1), .4, function () { g.arc(0, 1.12, .62, .35, Math.PI - .35); });
      [-1, 1].forEach(function (s) { stroke(g, '#eee', .05, function () { g.moveTo(s * .3, 1.75); g.lineTo(s * .34, 2.5); }); });
    } else if (b === 'track') {
      [-1, 1].forEach(function (s) { stroke(g, c.c2, .1, function () { g.moveTo(s * 1.25, 1.55); g.lineTo(s * 1.75, 3.6); }); }); stroke(g, c.c2, .07, function () { g.moveTo(0, 1.6); g.lineTo(0, 4); });
      shape(g, lt(c.c1, .15), function () { g.moveTo(-.5, 1.18); g.quadraticCurveTo(0, 1.75, .5, 1.18); g.lineTo(.55, 1.45); g.quadraticCurveTo(0, 2.1, -.55, 1.45); g.closePath(); });
    } else if (b === 'turtle') {
      shape(g, lt(c.c1, .1), rr(-.52, 1.05, 1.04, .45, .14)); stroke(g, c.c2, .05, function () { g.moveTo(-.4, 1.28); g.lineTo(.4, 1.28); });
    } else if (b === 'robe') {
      shape(g, c.c2, function () { g.moveTo(-.5, 1.2); g.quadraticCurveTo(0, 1.7, .5, 1.2); g.lineTo(.75, 1.5); g.quadraticCurveTo(0, 2.3, -.75, 1.5); g.closePath(); });
      if (c.id === 'judge') shape(g, '#fff', function () { g.moveTo(-.16, 1.8); g.lineTo(.16, 1.8); g.lineTo(.26, 2.6); g.lineTo(-.26, 2.6); g.closePath(); });
      else for (var i = -3; i < 4; i++) shape(g, '#2a1a10', ell(i * .2, 1.78 - Math.abs(i) * .09, .04, .07), 0);
    } else if (b === 'gown') {
      shape(g, c.skin, function () { g.moveTo(-.42, 1.26); g.quadraticCurveTo(-.7, 1.4, -.75, 1.45); g.quadraticCurveTo(0, 2.6, .75, 1.45); g.quadraticCurveTo(.6, 1.35, .42, 1.26); });
      g.fillStyle = lt(c.c1, .45); for (i = 0; i < 26; i++) { g.beginPath(); star(g, Math.sin(i * 7.1) * 1.8, 2.1 + (i % 7) * .33, .05, 4, .3); g.fill(); }
    } else if (b === 'bare') {
      stroke(g, dk(c.c1, .35), .05, function () { g.moveTo(-1.2, 2.4); g.quadraticCurveTo(-.5, 2.8, -.05, 2.35); g.quadraticCurveTo(.5, 2.8, 1.2, 2.4); });
    } else if (b === 'metal') {
      shape(g, '#1b2233', rr(-.55, 2, 1.1, .7, .1)); for (i = 0; i < 5; i++) { g.fillStyle = [c.c2, '#ef4444', '#fbbf24', '#22c55e', '#a855f7'][i]; g.fillRect(-.42 + i * .18, 2.2, .1, .3); }
    }
    if (c.chain) { stroke(g, INK, .17, chain); stroke(g, '#fbbf24', .11, chain); shape(g, '#fbbf24', function () { star(g, 0, 2.72, .3, 5, .5); }); }
    if (c.pearls) for (i = -5; i < 6; i++) shape(g, '#fbf6ee', ell(i * .11, 1.62 - i * i * .014, .065, .065), .02);
    if (c.whistle) { stroke(g, '#fbbf24', .05, function () { g.moveTo(-.45, 1.3); g.lineTo(0, 2.35); g.lineTo(.45, 1.3); }); shape(g, '#d5dbe6', rr(-.16, 2.32, .32, .2, .09), .03); }
    function chain() { g.moveTo(-.62, 1.4); g.quadraticCurveTo(-.3, 2.4, 0, 2.5); g.quadraticCurveTo(.3, 2.4, .62, 1.4); }
  }

  /* ---------- Head ---------- */
  function headPath(c, jaw) {
    var ch = (c.chin || 1) + jaw * .2;
    return function (g) { g.moveTo(-.86, -.25); g.bezierCurveTo(-.9, -1.22, .9, -1.22, .86, -.25); g.bezierCurveTo(.88, .35, .72, ch * .8, .34, ch); g.quadraticCurveTo(0, ch + .1, -.34, ch); g.bezierCurveTo(-.72, ch * .8, -.88, .35, -.86, -.25); };
  }
  function skinFill(g, col) { var r = g.createRadialGradient(-.25, -.35, .1, 0, 0, 1.4); r.addColorStop(0, lt(col, .22)); r.addColorStop(.55, col); r.addColorStop(1, dk(col, .32)); return r; }

  function backHair(g, c) {
    var h = c.hair, f = dk(c.hc || '#000000', .2);
    if (h === 'bob') shape(g, f, function () { g.moveTo(-1.02, .75); g.bezierCurveTo(-1.35, -1.55, 1.35, -1.55, 1.02, .75); g.closePath(); });
    if (h === 'big') [[0, -.85, .8], [-.8, -.6, .62], [.8, -.6, .62], [-1.1, 0, .6], [1.1, 0, .6], [-1.05, .65, .52], [1.05, .65, .52]].forEach(function (b) { shape(g, f, ell(b[0], b[1], b[2], b[2])); });
    if (h === 'wig') for (var s = -1; s < 2; s += 2) for (var i = 0; i < 5; i++) shape(g, c.hc, ell(s * .92, -.35 + i * .33, .27, .2));
    if (h === 'bun') { shape(g, c.hc, ell(0, -1.25, .42, .36)); shape(g, f, ell(0, -.35, .98, .82)); }
    if (c.type === 'lion') { for (i = 0; i < 18; i++) { var a = i / 18 * 6.283; shape(g, i % 2 ? '#a4531c' : '#c26a22', ell(Math.cos(a) * 1.02, -.02 + Math.sin(a) * 1.08, .42, .26, a)); } }
  }
  function frontHair(g, c) {
    var h = c.hair, col = c.hc, hi = col && lt(col, .3);
    if (h === 'pomp' || h === 'swoop' || h === 'side') {
      var top = h === 'pomp' ? -1.75 : h === 'swoop' ? -1.5 : -1.2;
      shape(g, col, function () { g.moveTo(-.9, .02); g.bezierCurveTo(-1.08, -.75, -.95, top, .1, top); g.bezierCurveTo(1.0, top, 1.1, -.7, .9, .02); g.quadraticCurveTo(.8, -.4, .74, -.52); g.bezierCurveTo(.35, -.92, -.3, -.5, -.62, -.8); g.quadraticCurveTo(-.78, -.4, -.9, .02); });
      stroke(g, hi, .05, function () { g.moveTo(-.55, -.98); g.bezierCurveTo(-.3, top + .25, .35, top + .2, .66, -.92); g.moveTo(-.3, -.9); g.bezierCurveTo(0, top + .5, .3, top + .45, .5, -.9); });
    } else if (h === 'fade') shape(g, col, function () { g.moveTo(-.88, -.15); g.bezierCurveTo(-1, -1.35, 1, -1.35, .88, -.15); g.quadraticCurveTo(.76, -.6, .68, -.66); g.quadraticCurveTo(0, -.84, -.68, -.66); g.quadraticCurveTo(-.76, -.6, -.88, -.15); });
    else if (h === 'bob') shape(g, col, function () { g.moveTo(-1, .4); g.bezierCurveTo(-1.2, -1.5, 1.2, -1.5, 1, .4); g.quadraticCurveTo(.86, -.3, .62, -.58); g.quadraticCurveTo(-.1, -.3, -.7, -.62); g.quadraticCurveTo(-.86, -.2, -1, .4); });
    else if (h === 'big') { [[-.62, -.88, .42], [0, -1.0, .46], [.62, -.88, .42]].forEach(function (b) { shape(g, col, ell(b[0], b[1], b[2], b[2] * .75)); }); stroke(g, hi, .05, function () { g.arc(0, -1, .28, 3.6, 5.6); }); }
    else if (h === 'spike') shape(g, col, function () { g.moveTo(-.9, -.1); g.lineTo(-1.12, -.75); g.lineTo(-.78, -.8); g.lineTo(-.72, -1.45); g.lineTo(-.3, -1.1); g.lineTo(0, -1.72); g.lineTo(.28, -1.12); g.lineTo(.74, -1.42); g.lineTo(.76, -.82); g.lineTo(1.12, -.75); g.lineTo(.9, -.1); g.quadraticCurveTo(.7, -.68, 0, -.7); g.quadraticCurveTo(-.7, -.68, -.9, -.1); });
    else if (h === 'wig') for (var i = 0; i < 6; i++) shape(g, col, ell(-.78 + i * .312, -.82 - Math.sin(i / 5 * 3.14) * .24, .26, .24));
    else if (h === 'bun') shape(g, col, function () { g.moveTo(-.9, 0); g.bezierCurveTo(-1.05, -1.35, 1.05, -1.35, .9, 0); g.quadraticCurveTo(.6, -.75, 0, -.82); g.quadraticCurveTo(-.6, -.75, -.9, 0); });
  }
  function hat(g, c) {
    if (c.hat === 'top') { shape(g, '#23232b', function () { g.moveTo(-.78, -.85); g.lineTo(-.72, -2.0); g.quadraticCurveTo(0, -2.12, .72, -2.0); g.lineTo(.78, -.85); g.closePath(); }); shape(g, c.c2, function () { g.moveTo(-.78, -.9); g.lineTo(-.76, -1.16); g.quadraticCurveTo(0, -1.26, .76, -1.16); g.lineTo(.78, -.9); g.closePath(); }); shape(g, '#2d2d38', ell(0, -.86, 1.25, .17)); }
    if (c.hat === 'snap') { shape(g, c.hatc, function () { g.moveTo(-.95, -.6); g.bezierCurveTo(-1, -1.65, 1, -1.65, .95, -.6); g.quadraticCurveTo(0, -.85, -.95, -.6); }); shape(g, dk(c.hatc, .3), function () { g.moveTo(-.95, -.6); g.quadraticCurveTo(0, -.95, .95, -.6); g.quadraticCurveTo(1.05, -.42, .85, -.42); g.quadraticCurveTo(0, -.68, -.85, -.42); g.quadraticCurveTo(-1.05, -.42, -.95, -.6); }); g.fillStyle = '#fff'; g.font = '800 .34px "Barlow Condensed",sans-serif'; g.textAlign = 'center'; g.fillText('365', 0, -.92); }
    if (c.hat === 'crown') { shape(g, '#fbbf24', function () { g.moveTo(-.72, -.82); g.lineTo(-.86, -1.62); g.lineTo(-.4, -1.24); g.lineTo(0, -1.8); g.lineTo(.4, -1.24); g.lineTo(.86, -1.62); g.lineTo(.72, -.82); g.quadraticCurveTo(0, -1.02, -.72, -.82); }); ['#ef4444', '#22d3ee', '#a855f7'].forEach(function (k, i) { shape(g, k, ell(-.4 + i * .4, -1.06, .09, .09), .025); }); }
  }

  function eye(g, x, y, r, open, p, c) {
    var o = Math.max(0, Math.min(1, open));
    if (o < .16) { stroke(g, INK, .06, function () { g.moveTo(x - r, y); g.quadraticCurveTo(x, y + r * .5, x + r, y); }); }
    else {
      g.save(); g.beginPath(); g.ellipse(x, y, r, r * .95 * o, 0, 0, 7); g.fillStyle = '#fff'; g.fill(); g.clip();
      shape(g, c.iris || '#4a2f1d', ell(x + p.gx * r * .5, y + p.gy * r * .4, r * .5, r * .5), 0); shape(g, '#0b0810', ell(x + p.gx * r * .5, y + p.gy * r * .4, r * .27, r * .27), 0); shape(g, '#fff', ell(x + p.gx * r * .5 - r * .16, y + p.gy * r * .4 - r * .18, r * .13, r * .13), 0);
      g.restore(); shape(g, null, ell(x, y, r, r * .95 * o), .045);
      stroke(g, INK, .075, function () { g.ellipse(x, y, r, r * .95 * o, 0, Math.PI * 1.08, Math.PI * 1.92); });
    }
    if (c.lash) { var s = x < 0 ? -1 : 1; stroke(g, INK, .045, function () { g.moveTo(x + s * r * .8, y - r * .5 * o); g.lineTo(x + s * r * 1.35, y - r * .85 * o - .02); g.moveTo(x + s * r * .95, y - r * .2 * o); g.lineTo(x + s * r * 1.45, y - r * .4 * o); }); }
  }
  function mouth(g, y, p, c) {
    var open = p.jaw, w = .36 + p.smile * .14 - p.pucker * .2, sm = p.smile * .17 - p.frown * .12, h = open * .46, lip = c.lips;
    if (h < .035) {
      if (lip) shape(g, lip, function () { g.moveTo(-w, y - sm); g.quadraticCurveTo(-w * .4, y - .12, 0, y - .05); g.quadraticCurveTo(w * .4, y - .12, w, y - sm); g.quadraticCurveTo(0, y + .24, -w, y - sm); }, .035);
      if (c.teeth && p.smile > .3) shape(g, '#fff', function () { g.moveTo(-w, y - sm); g.quadraticCurveTo(0, y + .06, w, y - sm); g.quadraticCurveTo(0, y + .32, -w, y - sm); });
      else stroke(g, INK, .055, function () { g.moveTo(-w, y - sm); g.quadraticCurveTo(0, y + sm * .9 + .02, w, y - sm); });
      return;
    }
    var path = function () { g.moveTo(-w, y - sm); g.quadraticCurveTo(0, y - .09 + sm * .3, w, y - sm); g.bezierCurveTo(w * .95, y + h, -w * .95, y + h, -w, y - sm); };
    if (lip) stroke(g, lip, .15, path);
    g.save(); g.beginPath(); path(); g.fillStyle = '#4a0f1c'; g.fill(); g.clip();
    g.fillStyle = '#fff'; g.fillRect(-w, y - .22, w * 2, .22 + Math.min(.09, h * .25)); shape(g, '#e2596b', ell(0, y + h * .82, w * .6, h * .34), 0); g.restore();
    shape(g, null, path, .05);
  }
  function brows(g, y, p, c) {
    if (!c.brow) return; var col = c.bc || dk(c.hc || '#2a1a16', .25), b = p.brow * .2, a = p.angry * .16;
    [-1, 1].forEach(function (s) { stroke(g, col, .085 * c.brow + .02, function () { g.moveTo(s * .17, y - b + a); g.quadraticCurveTo(s * .4, y - .1 - b, s * .62, y + .02 - b * .8 - a * .4); }); });
  }

  function human(g, c, p) {
    var fx = p.yaw * .26, fy = p.pitch * .16, sk = c.skin;
    [-1, 1].forEach(function (s) { shape(g, dk(sk, .08), ell(s * .9 - p.yaw * .1, .08, .17, .25)); stroke(g, dk(sk, .4), .04, function () { g.arc(s * .9 - p.yaw * .1, .08, .09, 1, 5); }); if (c.id === 'diva' || c.id === 'granny') shape(g, '#fbbf24', ell(s * .93 - p.yaw * .1, .46, .09, .13), .03); });
    shape(g, skinFill(g, sk), headPath(c, p.jaw), .055);
    if (c.mask) {
      g.save(); g.beginPath(); headPath(c, p.jaw)(g); g.clip(); g.fillStyle = skinFill(g, c.mask); g.fillRect(-1.2, -1.5, 2.4, 3.2);
      g.translate(fx, fy); shape(g, c.mask2, function () { star(g, 0, -.66, .3, 5, .45); }, .035);
      [-1, 1].forEach(function (s) { shape(g, c.mask2, function () { g.moveTo(s * .08, .04); g.quadraticCurveTo(s * .3, -.42, s * .84, -.34); g.quadraticCurveTo(s * .72, .36, s * .28, .26); g.closePath(); }); });
      shape(g, sk, ell(0, .64 + p.jaw * .1, .52, .27 + p.jaw * .16)); g.restore();
    }
    var ch = (c.chin || 1) + p.jaw * .2;
    if (c.stubble) { g.save(); g.beginPath(); headPath(c, p.jaw)(g); g.clip(); g.globalAlpha = .2; shape(g, '#1a1210', ell(fx * .6, ch * .72, .85, .5), 0); g.restore(); }
    if (c.beard) { shape(g, c.beard, function () { g.moveTo(-.86, .05); g.bezierCurveTo(-.86, .7, -.62, ch + .16, 0, ch + .22); g.bezierCurveTo(.62, ch + .16, .86, .7, .86, .05); g.bezierCurveTo(.76, .42, .56, .42, .36 + fx, .43 + fy); g.quadraticCurveTo(fx, .34 + fy, -.36 + fx, .43 + fy); g.bezierCurveTo(-.56, .42, -.76, .42, -.86, .05); }, .03); shape(g, dk(sk, .05), ell(fx, .64 + fy + p.jaw * .08, .4, .15 + p.jaw * .2), 0); }
    g.save(); g.translate(fx, fy);
    if (!c.mask) { g.globalAlpha = .28; [-1, 1].forEach(function (s) { shape(g, '#ef5a5a', ell(s * .53, .34 - p.smile * .04, .19, .12), 0); }); g.globalAlpha = 1; }
    if (c.wrinkles) stroke(g, dk(sk, .35), .03, function () { [-1, 1].forEach(function (s) { g.moveTo(s * .3, .34); g.quadraticCurveTo(s * .5, .5, s * .46, .72); g.moveTo(s * .7, -.02); g.lineTo(s * .8, -.08); g.moveTo(s * .7, .05); g.lineTo(s * .8, .06); }); g.moveTo(-.3, -.56); g.quadraticCurveTo(0, -.62, .3, -.56); });
    if (c.glasses !== 'shades' && c.glasses !== 'visor') { eye(g, -.36, -.04, .205, p.eyeL, p, c); eye(g, .36, -.04, .205, p.eyeR, p, c); }
    brows(g, -.36, p, c); mouth(g, .64, p, c);
    var n = c.nose, nx = p.yaw * .1, nc = dk(sk, .1);
    if (n === 'bulb') { shape(g, mix(sk, '#e0524f', .4), ell(nx, .24, .2, .17)); shape(g, 'rgba(255,255,255,.5)', ell(nx - .07, .18, .05, .035), 0); }
    if (n === 'wide') shape(g, nc, function () { g.moveTo(nx - .1, .06); g.quadraticCurveTo(nx - .33, .3, nx - .17, .36); g.quadraticCurveTo(nx, .43, nx + .17, .36); g.quadraticCurveTo(nx + .33, .3, nx + .1, .06); }, .04);
    if (n === 'long') shape(g, nc, function () { g.moveTo(nx - .07, -.08); g.quadraticCurveTo(nx - .24, .32, nx - .1, .37); g.quadraticCurveTo(nx + .05, .43, nx + .17, .34); g.quadraticCurveTo(nx + .16, .2, nx + .07, -.08); }, .04);
    if (n === 'small') stroke(g, dk(sk, .5), .05, function () { g.moveTo(nx - .1, .29); g.quadraticCurveTo(nx, .38, nx + .1, .29); });
    if (c.stache) shape(g, c.stache, function () { g.moveTo(0, .4); g.bezierCurveTo(.22, .33, .4, .44, .5, .56 - p.smile * .07); g.quadraticCurveTo(.2, .6, 0, .52); g.quadraticCurveTo(-.2, .6, -.5, .56 - p.smile * .07); g.bezierCurveTo(-.4, .44, -.22, .33, 0, .4); }, .035);
    var gl = c.glasses;
    if (gl === 'round' || gl === 'half') { [-1, 1].forEach(function (s) { stroke(g, gl === 'half' ? '#c9a24a' : '#7a2f4c', .055, gl === 'round' ? ell(s * .36, -.03, .29, .29) : function () { g.arc(s * .36, .06, .26, 0, Math.PI); g.closePath(); }); }); stroke(g, gl === 'half' ? '#c9a24a' : '#7a2f4c', .055, function () { g.moveTo(-.08, -.01); g.quadraticCurveTo(0, -.07, .08, -.01); }); }
    if (gl === 'shades') { stroke(g, '#fbbf24', .07, function () { g.moveTo(-.88, -.14); g.lineTo(.88, -.14); }); [-1, 1].forEach(function (s) { shape(g, '#14121c', rr(s * .4 - .32, -.2 - p.brow * .03, .64, .42, .14), .05); stroke(g, 'rgba(255,255,255,.45)', .045, function () { g.moveTo(s * .4 - .2, .06); g.lineTo(s * .4 - .02, -.11); }); }); }
    if (gl === 'visor') { shape(g, '#0c2230', rr(-.74, -.24, 1.48, .42, .2)); g.shadowColor = c.c2; g.shadowBlur = 14; [[-.34, p.eyeL], [.34, p.eyeR]].forEach(function (e) { shape(g, c.c2, rr(e[0] - .13 + p.gx * .1, -.03 - .11 * Math.max(.15, e[1]), .26, .22 * Math.max(.15, e[1]), .05), 0); }); g.shadowBlur = 0; }
    if (gl === 'star') [-1, 1].forEach(function (s) { stroke(g, INK, .15, function () { star(g, s * .4, -.05, .4, 5, .58); }); stroke(g, '#fbbf24', .085, function () { star(g, s * .4, -.05, .4, 5, .58); }); });
    g.restore();
    frontHair(g, c); hat(g, c);
  }
  function robot(g, c, p, t) {
    var fx = p.yaw * .24, fy = p.pitch * .14, on = c.c2;
    stroke(g, INK, .09, function () { g.moveTo(0, -1.05); g.lineTo(0, -1.5); }); shape(g, Math.sin(t * 5) > 0 ? '#ef4444' : '#7f1d1d', ell(0, -1.56, .12, .12));
    [-1, 1].forEach(function (s) { shape(g, '#69758c', rr(s * .98 - .14, -.25, .28, .55, .08)); });
    shape(g, '#76829a', rr(-.6, .72 + p.jaw * .28, 1.2, .36, .12)); shape(g, skinFill(g, c.skin), rr(-.92, -1.05, 1.84, 1.86, .3), .055);
    g.save(); g.translate(fx, fy); shape(g, '#10182a', rr(-.7, -.5, 1.4, .72, .2)); g.shadowColor = on; g.shadowBlur = 18;
    [[-.33, p.eyeL], [.33, p.eyeR]].forEach(function (e) { var h = .32 * Math.max(.12, e[1]); shape(g, on, rr(e[0] - .15 + p.gx * .1, -.14 - h / 2 + p.gy * .06, .3, h, .08), 0); });
    if (p.brow > .15 || p.angry > .2) stroke(g, on, .05, function () { [-1, 1].forEach(function (s) { g.moveTo(s * .17, -.4 + p.angry * .1 - p.brow * .04); g.lineTo(s * .5, -.4 - p.brow * .04); }); });
    g.shadowBlur = 0; shape(g, '#10182a', rr(-.48, .38, .96, .3, .08)); for (var i = 0; i < 9; i++) { var h = .04 + p.jaw * .22 * (.5 + .5 * Math.abs(Math.sin(i * 1.9 + t * 14))); g.fillStyle = on; g.fillRect(-.41 + i * .094, .53 - h / 2, .06, h); } g.restore();
  }
  function alien(g, c, p) {
    var fx = p.yaw * .24, fy = p.pitch * .16;
    [-1, 1].forEach(function (s) { stroke(g, INK, .13, function () { g.moveTo(s * .35, -1.1); g.quadraticCurveTo(s * .45, -1.6, s * .72, -1.72); }); stroke(g, c.skin, .07, function () { g.moveTo(s * .35, -1.1); g.quadraticCurveTo(s * .45, -1.6, s * .72, -1.72); }); shape(g, '#fbbf24', ell(s * .74, -1.74, .13, .13)); });
    shape(g, skinFill(g, c.skin), function () { var j = p.jaw * .16; g.moveTo(-1.02, -.45); g.bezierCurveTo(-1.02, -1.5, 1.02, -1.5, 1.02, -.45); g.bezierCurveTo(1, .2, .5, 1 + j, 0, 1.04 + j); g.bezierCurveTo(-.5, 1 + j, -1, .2, -1.02, -.45); }, .055);
    g.save(); g.translate(fx, fy); [[-1, p.eyeL], [1, p.eyeR]].forEach(function (e) { var s = e[0], o = Math.max(.08, e[1]); shape(g, '#0d0a16', ell(s * .43, -.14, .33, .43 * o, s * -.45)); shape(g, '#fff', ell(s * .43 - .1 + p.gx * .1, -.26 * o - .02, .08, .1 * o), 0); shape(g, '#8b5cf6', ell(s * .43 + .06 + p.gx * .1, -.02, .06, .05 * o), 0); });
    stroke(g, dk(c.skin, .5), .05, function () { g.moveTo(-.06, .3); g.lineTo(-.05, .34); g.moveTo(.06, .3); g.lineTo(.05, .34); }); g.translate(0, .02); g.scale(.75, .85); mouth(g, .72, p, {}); g.restore();
  }
  function lion(g, c, p) {
    var fx = p.yaw * .26, fy = p.pitch * .16;
    [-1, 1].forEach(function (s) { shape(g, c.skin, ell(s * .74, -.82, .26, .26)); shape(g, '#a4531c', ell(s * .74, -.82, .13, .13), 0); });
    shape(g, skinFill(g, c.skin), ell(0, 0 + p.jaw * .06, .92, .95 + p.jaw * .08), .055);
    g.save(); g.translate(fx, fy); eye(g, -.36, -.14, .2, p.eyeL, p, { iris: '#3f8a3a' }); eye(g, .36, -.14, .2, p.eyeR, p, { iris: '#3f8a3a' }); brows(g, -.46, p, { brow: 1.2, bc: '#8a4214' });
    g.save(); g.translate(0, .06); mouth(g, .56, p, {}); g.restore();
    [-1, 1].forEach(function (s) { shape(g, '#f8dfae', ell(s * .2, .42, .26, .2), .04); for (var i = 0; i < 3; i++) { stroke(g, INK, .025, function () { g.moveTo(s * .4, .38 + i * .07); g.lineTo(s * .95, .28 + i * .12); }); } });
    shape(g, '#5a2618', function () { g.moveTo(-.18, .14); g.quadraticCurveTo(0, .08, .18, .14); g.quadraticCurveTo(.12, .3, 0, .34); g.quadraticCurveTo(-.12, .3, -.18, .14); }); g.restore(); hat(g, c);
  }

  var REST = { x: .5, y: .43, s: .2, roll: 0, yaw: 0, pitch: 0, jaw: 0, smile: .35, frown: 0, pucker: 0, eyeL: 1, eyeR: 1, brow: .1, angry: 0, gx: 0, gy: 0 };
  // p.x and p.y are fractions of the picture; p.s is half the head width as a fraction of picture height.
  function draw(g, c, p, W, H, t, room, plate) {
    if (!room) backdrop(g, c, W, H, t);
    var u = H * p.s, X = W * p.x, Y = H * p.y;
    if (!room) { g.save(); g.translate(W * .5 + (X - W * .5) * .6, Y + (H * .43 - Y) * .3); g.scale(u, u); body(g, c); g.restore(); }
    g.save(); g.translate(X, Y); g.rotate(p.roll); g.scale(u, u); backHair(g, c); (c.type === 'robot' ? robot : c.type === 'alien' ? alien : c.type === 'lion' ? lion : human)(g, c, p, t); g.restore();
    if (plate) {
      var f = Math.round(Math.min(W, H) * .052), nm = c.name.toUpperCase(); g.font = '800 ' + f + 'px "Barlow Condensed","Arial Narrow",sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
      var w = g.measureText(nm).width + f * 1.3, x = W * .035, y = H * .93 - f * 1.5; g.fillStyle = 'rgba(8,8,14,.86)'; g.fillRect(x, y, w, f * 1.5); g.fillStyle = '#22d3ee'; g.fillRect(x, y, f * .18, f * 1.5); g.fillStyle = '#fff'; g.fillText(nm, x + f * .65, y + f * .8); g.textBaseline = 'alphabetic';
    }
  }

  /* ---------- Face tracking ---------- */
  var tracker = null, mode = 'GPU';
  function getTracker() {
    if (!tracker) tracker = import(MP + '/vision_bundle.mjs').then(function (v) {
      return v.FilesetResolver.forVisionTasks(MP + '/wasm').then(function (fs) {
        var mk = function (d) { return v.FaceLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: MODEL, delegate: d }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true }); };
        return mk(mode).catch(function () { return mk('CPU'); });
      });
    }).catch(function (e) { tracker = null; throw e; });
    return tracker;
  }
  function read(res, W, H, flip) {
    var l = res.faceLandmarks && res.faceLandmarks[0]; if (!l) return null;
    var b = {}; ((res.faceBlendshapes && res.faceBlendshapes[0] || {}).categories || []).forEach(function (x) { b[x.categoryName] = x.score; });
    var P = function (i) { return { x: (flip ? 1 - l[i].x : l[i].x) * W, y: l[i].y * H }; };
    var a = P(flip ? 454 : 234), z = P(flip ? 234 : 454), top = P(10), chin = P(152), nose = P(1), e1 = P(flip ? 263 : 33), e2 = P(flip ? 33 : 263);
    var w = Math.hypot(z.x - a.x, z.y - a.y), h = Math.hypot(chin.x - top.x, chin.y - top.y), size = Math.max(w, h * .74), roll = Math.atan2(e2.y - e1.y, e2.x - e1.x);
    var mx = (a.x + z.x) / 2, my = (a.y + z.y) / 2, cl = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }, v = function (k) { return b[k] || 0; };
    var L = flip ? 'Left' : 'Right', R = flip ? 'Right' : 'Left', dx = nose.x - mx, dy = nose.y - my, along = dx * Math.cos(roll) + dy * Math.sin(roll), down = -dx * Math.sin(roll) + dy * Math.cos(roll);
    var gx = ((v('eyeLookIn' + L) + v('eyeLookOut' + R)) - (v('eyeLookOut' + L) + v('eyeLookIn' + R))) / 2;
    return { x: (mx + (e1.x + e2.x) / 2) / 2 / W, y: (e1.y + e2.y) / 2 / H, s: size / 2 / H * 1.12, roll: roll, yaw: cl(along / (size * .5), -1, 1), pitch: cl((down / size - .12) * 3.2, -1, 1),
      jaw: cl(v('jawOpen') * 1.5 - .04, 0, 1), smile: cl((v('mouthSmileLeft') + v('mouthSmileRight')) * .6, 0, 1), frown: cl((v('mouthFrownLeft') + v('mouthFrownRight')) * .9, 0, 1), pucker: cl(v('mouthPucker'), 0, 1),
      eyeL: cl(1.12 - v('eyeBlink' + L) * 1.6, 0, 1), eyeR: cl(1.12 - v('eyeBlink' + R) * 1.6, 0, 1), brow: cl(v('browInnerUp') + (v('browOuterUpLeft') + v('browOuterUpRight')) / 2, 0, 1), angry: cl((v('browDownLeft') + v('browDownRight')) / 1.4, 0, 1), gx: cl(gx * 1.4, -1, 1), gy: cl((v('eyeLookDownLeft') - v('eyeLookUpLeft')) * 1.4, -1, 1) };
  }
  // Worker clock: normal page timers slow to a crawl when the tab is minimized, and people stream that way.
  function clock(ms, fn) {
    try {
      var url = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},' + ms + ')'], { type: 'text/javascript' })), w = new Worker(url); w.onmessage = fn;
      return function () { w.terminate(); URL.revokeObjectURL(url); };
    } catch (e) { var iv = setInterval(fn, ms); return function () { clearInterval(iv); }; }
  }

  /* ---------- Camera in, character out ---------- */
  function wrap(track, opts) {
    opts = opts || {}; var st = track.getSettings ? track.getSettings() : {}, W = st.width || opts.width || 1280, H = st.height || opts.height || 720, k = Math.min(1, 1280 / Math.max(W, H)), fps = Math.min(30, opts.fps || 30);
    W = Math.round(W * k / 2) * 2; H = Math.round(H * k / 2) * 2;
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H; var g = cv.getContext('2d'), t0 = performance.now();
    var vid = document.createElement('video'); vid.muted = true; vid.playsInline = true; vid.autoplay = true; vid.srcObject = new MediaStream([track]); vid.play().catch(function () {});
    var lm = null, goal = Object.assign({}, REST), p = Object.assign({}, REST), lastT = -1, lastTs = 0, seen = 0, busy = false, stopped = false, told = '', nextAt = 0, detAt = 0, cost = 0, runs = 0;
    var say = function (s) { if (s !== told) { told = s; window.dispatchEvent(new CustomEvent('hsw-char-status', { detail: s })); } };
    say('loading'); getTracker().then(function (x) { lm = x; }, function (e) { console.error(e); say('failed'); });
    var frame = function () {
      if (stopped || busy || performance.now() < nextAt) return; if (track.readyState === 'ended') { stop(); out.dispatchEvent(new Event('ended')); return; }
      busy = true; var now = performance.now();
      try {
        var room = scene === 'room', c = byId[cur] || CAST[0];
        if (lm && now >= detAt && vid.readyState >= 2 && vid.videoWidth && vid.currentTime !== lastT) {
          lastT = vid.currentTime; lastTs = Math.max(lastTs + 1, Math.round(now));
          var got = null; try { got = read(lm.detectForVideo(vid, lastTs), W, H, !room); } catch (e) { console.warn(e); }
          // Slow machine: track less often so the page and the stream stay smooth. Very slow graphics: move tracking to the processor.
          var took = performance.now() - now; if (++runs > 3) cost = cost ? cost * .8 + took * .2 : took; detAt = cost > 18 ? performance.now() + cost * 1.2 : 0;
          if (mode === 'GPU' && runs > 7 && cost > 70) { mode = 'CPU'; tracker = null; cost = runs = 0; getTracker().then(function (x) { lm = x; }, function () {}); }
          if (got) { if (!room) { got.s = Math.max(.15, Math.min(.27, got.s)); got.y = Math.max(.36, Math.min(.56, got.y)); got.x = Math.max(.22, Math.min(.78, got.x)); } goal = got; if (!seen && room) p = Object.assign({}, got); seen = now; say('tracking'); }
          else if (now - seen > 1200) { if (told !== 'loading' || lm) say('noface'); if (!room) goal = Object.assign({}, REST); }
        }
        Object.keys(REST).forEach(function (q) { var a = q === 'jaw' || q === 'eyeL' || q === 'eyeR' ? .75 : room && /^(x|y|s|roll)$/.test(q) ? .8 : .45; p[q] += (goal[q] - p[q]) * a; });
        // In room mode the real picture is only shown while the face is covered. No face found means the set is shown instead.
        var cover = room && seen && now - seen < 250;
        if (cover) g.drawImage(vid, 0, 0, W, H);
        var q = p; if (cover) { q = Object.assign({}, p); q.s = p.s * 1.12; q.y = p.y; }
        else if (room) { q = Object.assign({}, REST); }
        draw(g, c, q, W, H, (now - t0) / 1000, cover, true);
      } finally { busy = false; var end0 = performance.now(); nextAt = end0 + Math.min(120, (end0 - now) * .4); }
    };
    draw(g, byId[cur] || CAST[0], p, W, H, 0, false, true);
    var out = cv.captureStream(fps).getVideoTracks()[0], halt = clock(Math.round(1000 / fps), frame), end = out.stop.bind(out);
    function stop() { if (stopped) return; stopped = true; halt(); vid.srcObject = null; end(); track.stop(); say(''); }
    out.stop = stop; return out;
  }

  /* ---------- Picker ---------- */
  function find(q) {
    var words = q.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean).map(function (w) { return w in ALSO ? ALSO[w] : w; }).filter(Boolean);
    if (!words.length) return CAST;
    return CAST.map(function (c) { var hay = (c.name + ' ' + c.tags).toLowerCase().split(' '), n = 0; words.forEach(function (w) { if (hay.some(function (h) { return h.indexOf(w) === 0; })) n++; }); return { c: c, n: n }; }).filter(function (x) { return x.n; }).sort(function (a, b) { return b.n - a.n; }).map(function (x) { return x.c; });
  }
  function css() {
    if (document.getElementById('hswCharCss')) return; var s = document.createElement('style'); s.id = 'hswCharCss';
    s.textContent = '.hc{margin:16px 0 22px}.hc-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px}.hc-bar input[type=search]{flex:1 1 220px;min-width:0;height:44px;padding:0 14px;font-size:16px;font-family:inherit;color:#f1f1f6;background:#12121a;border:1px solid #262633;border-radius:4px;outline:none}.hc-bar input:focus{border-color:#22d3ee}.hc-seg{display:flex;border:1px solid #262633;border-radius:4px;overflow:hidden}.hc-seg button{height:42px;padding:0 14px;border:0;background:#12121a;color:#9a9ab0;font:600 13px/1 inherit;font-family:inherit;cursor:pointer}.hc-seg button[aria-pressed=true]{background:#22d3ee;color:#04121a}.hc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:10px;max-height:420px;overflow:auto;padding:2px}.hc-c{display:flex;flex-direction:column;justify-content:flex-start;padding:0;border:1px solid #262633;border-radius:6px;overflow:hidden;background:#12121a;color:#f1f1f6;cursor:pointer;text-align:left}.hc-c:hover{border-color:#9a9ab0}.hc-c:focus-visible{outline:2px solid #22d3ee}.hc-c[aria-pressed=true]{border-color:#22d3ee;box-shadow:0 0 0 1px #22d3ee}.hc-c canvas{display:block;width:100%;aspect-ratio:1}.hc-c b{display:block;padding:8px 10px;font:700 16px/1.1 "Barlow Condensed","Arial Narrow",sans-serif;letter-spacing:.02em}.hc-off{width:100%;aspect-ratio:1;display:grid;place-items:center;color:#9a9ab0;background:#1a1a25;font-size:13px}.hc-none{color:#9a9ab0;margin:4px 0;font-size:14px;grid-column:1/-1}.hc-st{min-height:20px;font-size:13px;color:#9a9ab0;margin:10px 0 0}';
    document.head.appendChild(s);
  }
  function panel(el, onChange, opts) {
    css(); opts = opts || {}; var shots = {};
    el.innerHTML = '<div class="hc"><div class="hc-bar"><input type="search" placeholder="Search characters: politician, rapper, news" aria-label="Search characters" autocomplete="off"><div class="hc-seg" role="group" aria-label="Background"><button type="button" data-sc="set">Cartoon set</button><button type="button" data-sc="room">My room</button></div></div><div class="hc-grid"></div><p class="hc-st" role="status"></p></div>';
    var inp = el.querySelector('input'), grid = el.querySelector('.hc-grid'), stat = el.querySelector('.hc-st');
    function marks() { [].forEach.call(grid.querySelectorAll('.hc-c'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-id') === cur)); }); [].forEach.call(el.querySelectorAll('[data-sc]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-sc') === scene)); }); }
    function shot(c) { if (!shots[c.id]) { var v = document.createElement('canvas'); v.width = v.height = 260; draw(v.getContext('2d'), c, Object.assign({}, REST, { y: .5, s: .22, smile: .7 }), 260, 260, 1, false, false); shots[c.id] = v; } return shots[c.id]; }
    function paint() {
      var list = find(inp.value); grid.innerHTML = '';
      if (!opts.required && !inp.value.trim()) { var o = document.createElement('button'); o.type = 'button'; o.className = 'hc-c'; o.setAttribute('data-id', ''); o.innerHTML = '<span class="hc-off">Your camera</span><b>No character</b>'; grid.appendChild(o); }
      if (!list.length) { grid.innerHTML = '<p class="hc-none">No match. These are original characters, so search by type: politician, president, rapper, singer, actor, news, coach, judge, robot.</p>'; return; }
      list.forEach(function (c) { var b = document.createElement('button'); b.type = 'button'; b.className = 'hc-c'; b.setAttribute('data-id', c.id); b.appendChild(shot(c)); var n = document.createElement('b'); n.textContent = c.name; b.appendChild(n); grid.appendChild(b); }); marks();
    }
    inp.oninput = paint; inp.onkeydown = function (e) { if (e.key === 'Enter') e.preventDefault(); };
    el.addEventListener('click', function (e) {
      var b = e.target.closest('.hc-c,[data-sc]'); if (!b) return; e.stopPropagation();
      if (b.hasAttribute('data-sc')) { scene = b.getAttribute('data-sc'); save('hsw-char-scene', scene); marks(); return; }
      var was = cur; pick(b.getAttribute('data-id')); marks(); if (onChange && was !== cur) onChange(cur, was);
    });
    var onS = function (e) { if (!el.isConnected) return window.removeEventListener('hsw-char-status', onS); stat.textContent = { loading: 'Loading face tracking. First time takes a few seconds.', tracking: 'Tracking your face.', noface: 'Can\'t see your face. Look at the camera and add some light.', failed: 'Face tracking did not load. Check your internet and reload the page.' }[e.detail] || ''; };
    window.addEventListener('hsw-char-status', onS); marks(); paint();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { shots = {}; if (el.isConnected) paint(); });
  }
  function pick(id) { cur = byId[id] ? id : ''; save('hsw-char', cur); }
  window.HSWChar = { mode: function () { return mode; }, cast: CAST, wrap: wrap, pick: pick, current: function () { return cur; }, setScene: function (s) { scene = s === 'room' ? 'room' : 'set'; }, panel: panel, find: find, _draw: draw, _rest: REST };
})();
