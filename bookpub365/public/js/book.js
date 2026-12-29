(function () {
  var btn = document.getElementById('buy'); if (!btn) return;
  var msg = document.getElementById('buyMsg'), em = document.getElementById('buyEmail');
  btn.onclick = function () {
    msg.textContent = '';
    var email = em ? em.value.trim() : '';
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.textContent = 'Enter your email so the book stays in your library.'; em.focus(); return; }
    btn.disabled = true; var label = btn.textContent; btn.textContent = 'Opening checkout…';
    fetch('/api/checkout/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookId: btn.dataset.book, email: email }) })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.url) { location.href = j.url; return; } msg.textContent = j.error || 'Checkout did not open. Try again.'; btn.disabled = false; btn.textContent = label; })
      .catch(function () { msg.textContent = 'No connection. Try again.'; btn.disabled = false; btn.textContent = label; });
  };
})();
