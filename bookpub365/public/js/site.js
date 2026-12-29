/* BookPub365 site helpers: menu, owner PIN -> server session, toast. */
(function () {
  var b = document.querySelector('.burger'), n = document.querySelector('.nav');
  if (b && n) b.onclick = function () { var o = n.classList.toggle('open'); b.setAttribute('aria-expanded', o ? 'true' : 'false'); };
  function sync(on, token) {
    fetch('/api/owner/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: on ? token : '' }) })
      .then(function (r) { return r.json(); }).then(function (j) {
        var was = document.body.classList.contains('locked') || (document.getElementById('app') && document.getElementById('app').dataset.owner === '0');
        if (on && j.ok && was) location.reload();
        if (!on && !was && document.getElementById('app')) location.reload();
      }).catch(function () {});
  }
  window.addEventListener('hsw-owner', function (e) { var d = e.detail || {}; sync(!!d.owner, d.token); });
  window.bpToast = function (t) {
    var el = document.querySelector('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = t; el.classList.add('on'); clearTimeout(el._t); el._t = setTimeout(function () { el.classList.remove('on'); }, 3200);
  };
})();
