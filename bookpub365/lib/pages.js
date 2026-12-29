'use strict';
const { esc, money, palette } = require('./util');

const SITE = 'BookPub365';
const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
  '<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,800;9..144,900&family=Instrument+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">';

function layout(v, o) {
  const title = o.title ? o.title + ' | ' + SITE : 'Self-Publish and Sell Your Ebook Free | ' + SITE;
  const desc = o.desc || 'Self-publish your ebook free: upload your PDF, sell it worldwide and keep up to 100% of sales. Then turn your book into a YouTube series. Start today.';
  const url = v.base + (o.path || '/');
  const img = o.image ? (o.image.startsWith('http') ? o.image : v.base + o.image) : v.base + '/static/img/og.jpg';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + '</title><meta name="description" content="' + esc(desc) + '">' +
    '<link rel="canonical" href="' + esc(url) + '">' + (v.preview || o.noindex ? '<meta name="robots" content="noindex,nofollow">' : '') +
    '<meta property="og:type" content="' + (o.ogType || 'website') + '"><meta property="og:site_name" content="' + SITE + '"><meta property="og:title" content="' + esc(title) + '">' +
    '<meta property="og:description" content="' + esc(desc) + '"><meta property="og:url" content="' + esc(url) + '"><meta property="og:image" content="' + esc(img) + '">' +
    '<meta name="twitter:card" content="summary_large_image"><meta name="theme-color" content="#111014">' +
    '<link rel="icon" href="/static/img/favicon.png">' + FONTS + '<link rel="stylesheet" href="/static/css/site.css?v=4">' +
    (o.jsonld ? '<script type="application/ld+json">' + JSON.stringify(o.jsonld).replace(/</g, '\\u003c') + '</script>' : '') +
    '</head><body class="' + (o.bodyClass || '') + '">' + header(v, o) + '<main id="main">' + o.body + '</main>' + footer(v) +
    '<script>window.HSW_OWNER_STAY=true;</script><script src="/static/js/owner-login.js?v=5" defer></script><script src="/static/js/site.js?v=3" defer></script>' +
    (o.scripts || '') + '</body></html>';
}

function header(v, o) {
  const signed = v.user ? '<a class="btn btn-ghost" href="/app#/dashboard">Dashboard</a>' : '<a class="nav-link" href="/app#/login">Sign in</a><a class="btn btn-ink" href="/app#/signup">Start free</a>';
  return '<a class="skip" href="#main">Skip to content</a>' + (v.preview ? '<div class="preview-bar">Private preview. Only you can see this until launch.</div>' : '') +
    '<header class="hdr' + (o.dark ? ' hdr-dark' : '') + '"><div class="wrap hdr-in">' +
    '<a class="brand" href="/" aria-label="BookPub365 home"><span class="brand-mark">B</span><span class="brand-word">BookPub<b>365</b></span></a>' +
    '<a class="brand-by" href="https://hsw365.net" aria-label="HSW365 Media"><img src="/static/img/hsw365media-logo.jpg" alt="HSW365 Media logo" width="34" height="29"><span>by HSW365<br>Media</span></a>' +
    '<nav class="nav" aria-label="Main"><a class="nav-link" href="/store">Bookstore</a><a class="nav-link" href="/studio">Movie Studio</a><a class="nav-link" href="/pricing">Pricing</a></nav>' +
    '<div class="hdr-cta">' + signed + '</div><button class="burger" aria-label="Menu" aria-expanded="false"><span></span><span></span></button></div></header>';
}
function footer(v) {
  return '<footer class="ftr"><div class="wrap ftr-in"><div class="ftr-brand"><img src="/static/img/hsw365media-logo.jpg" alt="HSW365 Media" width="88" height="75" loading="lazy">' +
    '<p>BookPub365 is built by HSW365 Media. Founded by Elvin Torres Sr., U.S. Army veteran, author and speaker. Turn negative into positive.</p></div>' +
    '<div class="ftr-cols"><div><h4>Publish</h4><a href="/app#/signup">Start free</a><a href="/pricing">Pricing</a><a href="/studio">Movie Studio</a><a href="/spines-alternative">Spines alternative</a></div>' +
    '<div><h4>Read</h4><a href="/store">Bookstore</a><a href="/app#/library">My library</a><a href="https://hsw365.net/collections/books-by-elvin-torres-sr">Founder\'s books</a></div>' +
    '<div><h4>Company</h4><a href="https://hsw365.net">HSW365 Media</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="mailto:hsw365media@gmail.com">Contact</a></div></div></div>' +
    '<div class="wrap ftr-base"><span>&copy; ' + new Date().getFullYear() + ' HSW365 Media LLC</span><span>Authors keep their copyright. Always.</span></div></footer>';
}

/* A book: real cover image, or a cover set in type. */
function cover(b, size) {
  const [bg, fg, ac] = b.palette || palette(b.id);
  const inner = b.cover ? '<img src="' + esc(b.cover) + '" alt="' + esc(b.title) + ' cover" loading="lazy">' :
    '<div class="type-cover" style="--bg:' + bg + ';--fg:' + fg + ';--ac:' + ac + '"><span class="tc-genre">' + esc(b.genre && b.genre !== 'Other' ? b.genre : 'A book') + '</span>' +
    '<span class="tc-title">' + esc(b.title) + '</span><span class="tc-rule"></span><span class="tc-author">' + esc(b.author) + '</span></div>';
  return '<div class="book3d ' + (size || '') + '"><div class="book3d-in">' + inner + '<span class="book3d-spine"></span></div></div>';
}
function card(b) {
  const price = b.external ? 'hsw365.net' : money(b.price);
  return '<a class="bcard" href="/book/' + esc(b.slug) + '">' + cover(b) + '<div class="bcard-meta"><span class="bcard-title">' + esc(b.title) + '</span>' +
    '<span class="bcard-author">' + esc(b.author) + '</span><span class="bcard-price">' + esc(price) + '</span></div></a>';
}

function home(v, books) {
  const shelf = books.map((b) => v.bv(b));
  const stack = shelf.slice(0, 5).map((b, i) => '<div class="stack-b s' + i + '">' + cover(b, 'lg') + '</div>').join('');
  const p = v.plans;
  const faq = [
    ['Does it cost anything to start?', 'No. Sign up free, upload your PDF and start selling. On the Free plan BookPub365 keeps ' + p.free.fee + '% of each sale. Paid plans lower that to ' + p.pro.fee + '% or ' + p.studio.fee + '%.'],
    ['Who owns my book?', 'You do. You keep your copyright and can unpublish any time. You only sell books you have the rights to.'],
    ['How do I get paid?', 'Your earnings add up in your dashboard. Once you reach $25, request a payout to PayPal, Cash App, Zelle or Venmo.'],
    ['How do readers get the book?', 'They pay by card and download the PDF right away. It stays in their library, so they can download it again later.'],
    ['What is the Movie Studio?', 'It reads your book, writes a screenplay and films it as short episodes with narration and music, sized for YouTube Shorts or regular YouTube. You review every episode before it posts.'],
  ];
  const ld = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', name: 'BookPub365', url: v.base, logo: v.base + '/static/img/hsw365media-logo.jpg', parentOrganization: { '@type': 'Organization', name: 'HSW365 Media', url: 'https://hsw365.net' } },
    { '@type': 'WebSite', name: 'BookPub365', url: v.base, potentialAction: { '@type': 'SearchAction', target: v.base + '/store?q={q}', 'query-input': 'required name=q' } },
    { '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ] };
  const body =
    '<section class="hero"><div class="wrap hero-in"><div class="hero-copy">' +
    '<p class="eyebrow"><span class="dot"></span>Self-publishing, without the $3,000 package</p>' +
    '<h1 class="display">Self-publish your book.<br>Sell it <em>tonight.</em><br>Film it <em>next.</em></h1>' +
    '<p class="lede">BookPub365 is a free self-publishing platform for ebooks. Upload your PDF, set your price and sell it to readers anywhere. Then turn your story into a short film series and grow an audience that buys the book.</p>' +
    '<div class="hero-cta"><a class="btn btn-accent btn-lg" href="/app#/signup">Publish free</a><a class="btn btn-line btn-lg" href="/store">Browse the bookstore</a></div>' +
    '<ul class="hero-proof"><li><b>$0</b> to start</li><li><b>' + (100 - p.studio.fee) + '%</b> of sales on Studio</li><li><b>~1 min</b> episodes for YouTube</li></ul></div>' +
    '<div class="hero-art" aria-hidden="true"><div class="stack">' + stack + '</div><div class="hero-ticket"><span>New sale</span><b>' + (shelf[0] ? esc(shelf[0].title) : 'Your book') + '</b><i>+ royalties to you</i></div>' +
    '<div class="hero-reel"><span class="rec"></span>EP 1 · Ready for YouTube</div></div></div></section>' +

    '<section class="steps"><div class="wrap"><h2 class="h2">From manuscript to money in three moves</h2><ol class="steps-row">' +
    '<li><span class="n">01</span><h3>Upload your PDF</h3><p>Drop in the finished book. We read the page count, set the first page as your cover and pull sample pages so readers can look inside.</p></li>' +
    '<li><span class="n">02</span><h3>Set your price</h3><p>Free or $0.99 to $999.99. Your book page goes up with search-ready details so readers and Google can find it.</p></li>' +
    '<li><span class="n">03</span><h3>Get paid</h3><p>Readers pay by card and download instantly. Your earnings build in your dashboard and pay out to PayPal, Cash App, Zelle or Venmo.</p></li></ol></div></section>' +

    '<section class="studio-band"><div class="wrap studio-in"><div><p class="eyebrow light"><span class="dot"></span>BookPub365 Movie Studio</p><h2 class="h2 light">Turn chapters into a series people binge.</h2>' +
    '<p class="lede light">The studio reads your book, writes the screenplay, casts your characters and films each part as a one-minute episode with narration, sound and music. Post it to your YouTube channel when you are happy with it, and every episode sends viewers back to your book page.</p>' +
    '<a class="btn btn-accent" href="/studio">See how the studio works</a></div><div class="reel-grid" aria-hidden="true">' +
    ['Cold open', 'The deal', 'No way out'].map((t, i) => '<div class="reel r' + i + '"><span class="reel-ep">EP ' + (i + 1) + '</span><span class="reel-t">' + t + '</span><span class="reel-bar"><i style="width:' + (30 + i * 25) + '%"></i></span></div>').join('') +
    '</div></div></section>' +

    (shelf.length ? '<section class="shelf"><div class="wrap"><div class="shelf-head"><h2 class="h2">On the shelf</h2><a class="link-arrow" href="/store">Whole bookstore</a></div><div class="grid">' + shelf.slice(0, 8).map(card).join('') + '</div></div></section>' : '') +

    '<section class="plans-teaser"><div class="wrap"><h2 class="h2">Pick a plan when you are ready. Start free today.</h2><div class="plan-row">' + planCards(v, true) + '</div></div></section>' +

    '<section class="faq"><div class="wrap faq-in"><h2 class="h2">Questions authors ask</h2><div>' +
    faq.map(([q, a]) => '<details><summary>' + esc(q) + '</summary><p>' + esc(a) + '</p></details>').join('') + '</div></div></section>' +

    '<section class="cta-final"><div class="wrap"><h2 class="display sm">Every story deserves readers.<br><em>Put yours out tonight.</em></h2><a class="btn btn-accent btn-lg" href="/app#/signup">Publish free</a></div></section>';
  return layout(v, { body, jsonld: ld, bodyClass: 'home' });
}

function planCards(v, compact) {
  const p = v.plans;
  const row = (x, feats, hot) => '<div class="plan' + (hot ? ' hot' : '') + '">' + (hot ? '<span class="plan-tag">Most authors pick this</span>' : '') +
    '<h3>' + esc(x.name) + '</h3><p class="plan-price"><b>' + (x.price ? '$' + x.price : '$0') + '</b><span>' + (x.price ? '/month' : 'forever') + '</span></p>' +
    '<p class="plan-blurb">' + esc(x.blurb) + '</p>' + (compact ? '' : '<ul>' + feats.map((f) => '<li>' + esc(f) + '</li>').join('') + '</ul>') +
    '<a class="btn ' + (hot ? 'btn-accent' : 'btn-ink') + '" href="/app#/' + (x.id === 'free' ? 'signup' : 'upgrade/' + x.id) + '">' + (x.id === 'free' ? 'Start free' : 'Choose ' + esc(x.name)) + '</a></div>';
  return row(p.free, ['Sell up to 3 books', p.free.fee + '% fee on each sale', 'Book page with sample pages', '1 free Movie Studio episode', 'Payouts from $25'], false) +
    row(p.pro, ['Unlimited books', p.pro.fee + '% fee on each sale', '4 series episodes a month', 'Post episodes to your YouTube', 'Author page and sales dashboard'], true) +
    row(p.studio, ['Unlimited books', p.studio.fee + '% fee: keep every dollar', '20 series episodes a month', 'Post episodes to your YouTube', 'Priority filming'], false);
}

function pricing(v) {
  const body = '<section class="page-head"><div class="wrap"><p class="eyebrow"><span class="dot"></span>Pricing</p><h1 class="display sm">Free to publish. Pay only when you want more.</h1>' +
    '<p class="lede">No setup fee, no contract. Change or cancel your plan any time from your dashboard. Card processing by Stripe is included in the fee shown.</p></div></section>' +
    '<section class="plans-full"><div class="wrap plan-row">' + planCards(v, false) + '</div>' +
    (v.plansLive ? '' : '<p class="wrap note">Paid plans open at launch. Everything on the Free plan works today.</p>') + '</section>';
  const ld = { '@context': 'https://schema.org', '@type': 'Product', name: 'BookPub365 author plans', brand: 'HSW365 Media',
    offers: Object.values(v.plans).map((x) => ({ '@type': 'Offer', name: x.name, price: String(x.price), priceCurrency: 'USD' })) };
  return layout(v, { title: 'Ebook Publishing Plans and Pricing', path: '/pricing', desc: 'BookPub365 plans: Free, Author Pro $' + v.plans.pro.price + '/mo, Studio $' + v.plans.studio.price + '/mo. Sell your ebook and turn it into a YouTube series.', body, jsonld: ld });
}

function store(v, list, q, g) {
  const body = '<section class="page-head"><div class="wrap"><h1 class="display sm">The bookstore</h1><p class="lede">Books straight from independent authors. Buy once, download instantly, read anywhere.</p>' +
    '<form class="search" action="/store" role="search"><input name="q" value="' + esc(q) + '" placeholder="Search titles and authors" aria-label="Search books">' +
    '<select name="genre" aria-label="Genre"><option value="">All genres</option>' + v.genres.map((x) => '<option' + (x === g ? ' selected' : '') + '>' + esc(x) + '</option>').join('') + '</select>' +
    '<button class="btn btn-ink">Search</button></form></div></section>' +
    '<section class="shelf"><div class="wrap">' + (list.length ? '<div class="grid">' + list.map((b) => card(v.bv(b))).join('') + '</div>' : '<p class="empty">No books match that yet. Try another search.</p>') + '</div></section>';
  return layout(v, { title: g ? g + ' Ebooks from Independent Authors' : 'Buy Ebooks from Independent Authors', path: '/store', desc: 'Buy ebooks straight from independent authors on BookPub365. Pay once by card, download the PDF instantly and keep it in your library forever.', body });
}

function book(v, raw, more) {
  const b = v.bv(raw);
  const buy = b.external ? '<a class="btn btn-accent btn-lg" href="' + esc(b.external) + '" rel="noopener">Buy at the HSW365 store</a>' :
    '<button class="btn btn-accent btn-lg" id="buy" data-book="' + esc(b.id) + '" data-price="' + b.price + '">' + (b.price ? 'Buy for ' + money(b.price) : 'Get it free') + '</button>' +
    (v.user ? '' : '<input class="buy-email" id="buyEmail" type="email" placeholder="Your email for your library" aria-label="Your email">');
  const desc = (b.description || '').split(/\n{2,}/).map((x) => '<p>' + esc(x).replace(/\n/g, '<br>') + '</p>').join('');
  const ld = { '@context': 'https://schema.org', '@type': 'Book', name: b.title, alternateName: b.subtitle || undefined, author: { '@type': 'Person', name: b.author },
    bookFormat: 'https://schema.org/EBook', genre: b.genre, numberOfPages: b.pages || undefined, image: b.cover ? v.base + b.cover : undefined, url: v.base + '/book/' + b.slug,
    publisher: { '@type': 'Organization', name: 'BookPub365' }, description: (b.description || '').slice(0, 500),
    offers: b.external ? undefined : { '@type': 'Offer', price: (b.price / 100).toFixed(2), priceCurrency: 'USD', availability: 'https://schema.org/InStock', url: v.base + '/book/' + b.slug } };
  const body = '<section class="bk"><div class="wrap bk-in"><div class="bk-art">' + cover(b, 'xl') + '</div><div class="bk-info">' +
    '<p class="eyebrow"><span class="dot"></span>' + esc(b.genre || 'Ebook') + (b.pages ? ' · ' + b.pages + ' pages' : '') + ' · PDF</p>' +
    '<h1 class="display sm">' + esc(b.title) + '</h1>' + (b.subtitle ? '<p class="bk-sub">' + esc(b.subtitle) + '</p>' : '') +
    '<p class="bk-by">by <a href="/author/' + esc(b.authorId) + '">' + esc(b.author) + '</a></p>' +
    (raw.status !== 'published' ? '<p class="note">Draft: only you can see this page.</p>' : '') +
    '<div class="bk-buy">' + buy + '<p class="buy-msg" id="buyMsg" role="status"></p></div>' +
    (b.external ? '' : '<ul class="bk-perks"><li>Instant download after checkout</li><li>Yours to keep in your library</li><li>Secure card payment by Stripe</li></ul>') +
    '<div class="bk-desc">' + desc + '</div></div></div></section>' +
    (b.samples.length ? '<section class="sample"><div class="wrap"><h2 class="h2">Look inside</h2><div class="sample-row">' + b.samples.map((s, i) => '<img src="' + esc(s) + '" alt="Sample page ' + (i + 1) + ' of ' + esc(b.title) + '" loading="lazy">').join('') + '</div></div></section>' : '') +
    (more.length ? '<section class="shelf"><div class="wrap"><h2 class="h2">More from ' + esc(b.author) + '</h2><div class="grid">' + more.map((x) => card(v.bv(x))).join('') + '</div></div></section>' : '');
  return layout(v, { title: b.title + ' by ' + b.author + (b.external ? '' : ' (ebook)'), path: '/book/' + b.slug, desc: (b.subtitle ? b.subtitle + '. ' : '') + (b.description || '').slice(0, 140),
    image: b.cover, ogType: 'book', body, jsonld: ld, scripts: '<script src="/static/js/book.js?v=2" defer></script>' });
}

function author(v, a, list) {
  const body = '<section class="page-head"><div class="wrap"><p class="eyebrow"><span class="dot"></span>Author</p><h1 class="display sm">' + esc(a.name) + '</h1>' +
    (a.bio ? '<p class="lede">' + esc(a.bio) + '</p>' : '') + '</div></section><section class="shelf"><div class="wrap"><div class="grid">' + list.map((b) => card(v.bv(b))).join('') + '</div></div></section>';
  return layout(v, { title: a.name + ', author', path: '/author/' + a.id, desc: 'Books by ' + a.name + ' on BookPub365.', body,
    jsonld: { '@context': 'https://schema.org', '@type': 'Person', name: a.name, url: v.base + '/author/' + a.id } });
}

function studioPage(v) {
  const steps = [['Reads your book', 'Chapter by chapter, it learns your characters, places and turning points.'], ['Writes the screenplay', 'Each episode gets a hook in the first seconds and a cliffhanger at the end.'],
    ['Casts and films', 'Original characters, consistent from episode to episode, with narration, sound design and a score.'], ['You review, then post', 'Watch every episode first. Post it to your YouTube channel with a link back to your book.']];
  const body = '<section class="studio-hero"><div class="wrap"><p class="eyebrow light"><span class="dot"></span>Movie Studio</p><h1 class="display light">Your book is already a series.<br><em>We just film it.</em></h1>' +
    '<p class="lede light">Short episodes are how new readers find stories now. The studio turns your book into one-minute episodes sized for YouTube Shorts, or widescreen for regular YouTube.</p>' +
    '<a class="btn btn-accent btn-lg" href="/app#/studio">Open the studio</a></div></section>' +
    '<section class="steps"><div class="wrap"><ol class="steps-row four">' + steps.map(([h, p], i) => '<li><span class="n">0' + (i + 1) + '</span><h3>' + h + '</h3><p>' + p + '</p></li>').join('') + '</ol>' +
    '<p class="note">Episodes per plan: Free ' + v.plans.free.eps + ' to try, Author Pro ' + v.plans.pro.eps + ' a month, Studio ' + v.plans.studio.eps + ' a month. Nothing posts without your OK.</p></div></section>';
  return layout(v, { title: 'Turn Your Book Into a YouTube Series', path: '/studio', desc: 'Turn your book into a short film series for YouTube with BookPub365 Movie Studio. Screenplay, cast, narration and music from your PDF.', body, dark: true });
}

function alternative(v) {
  const rows = [['Cost to start', '$0', 'From about $3,300 per book package'], ['Monthly plans', 'Free, $' + v.plans.pro.price + ' or $' + v.plans.studio.price, 'None. Packages are one-time'],
    ['Time to go on sale', 'Minutes after you upload', 'About three months'], ['Your share of each sale', '95% to 100%', '70% of net royalties while a member'],
    ['Book to YouTube series', 'Built in', 'Video trailer in top package only'], ['Copyright', 'Yours', 'Yours']];
  const body = '<section class="page-head"><div class="wrap narrow"><p class="eyebrow"><span class="dot"></span>Compare</p><h1 class="display sm">A Spines alternative for authors who are ready now</h1>' +
    '<p class="lede">Spines sells publishing packages that start in the thousands and take months. BookPub365 is free to start, puts your ebook on sale the day you upload it, and turns it into a YouTube series.</p>' +
    '<table class="t cmp"><tr><th></th><th>BookPub365</th><th>Spines</th></tr>' + rows.map((r) => '<tr><td>' + r[0] + '</td><td><b>' + r[1] + '</b></td><td>' + r[2] + '</td></tr>').join('') + '</table>' +
    '<p class="note">Spines figures are from its public pricing and reviews as of December 2026. Spines offers print and editing services that BookPub365 does not.</p>' +
    '<a class="btn btn-accent btn-lg" href="/app#/signup">Publish free</a></div></section>';
  return layout(v, { title: 'Spines Alternative: Self-Publish Free', path: '/spines-alternative', desc: 'Compare BookPub365 and Spines: publish your ebook free, sell it the same day, keep up to 100% of sales and turn it into a YouTube series.', body });
}

function app(v) {
  const body = '<div id="app" class="app" data-owner="' + (v.owner ? 1 : 0) + '"><div class="app-loading"><span class="spinner"></span></div></div>';
  return layout(v, { title: 'Your studio', path: '/app', noindex: true, body, bodyClass: 'app-body',
    scripts: '<script src="/static/js/vendor/pdf.min.js" defer></script><script src="/static/js/app.js?v=3" defer></script>' });
}

function order(v, o, raw) {
  const b = raw ? v.bv(raw) : null;
  const body = '<section class="order"><div class="wrap order-in">' + (b ? cover(b, 'lg') : '') + '<div>' +
    (o.status === 'paid' ? '<p class="eyebrow"><span class="dot ok"></span>Payment received</p><h1 class="display sm">' + (b ? esc(b.title) : 'Your book') + ' is yours.</h1>' +
      '<p class="lede">Download it now. Keep this page: the link works whenever you need the file again.' + (v.user ? ' It is also saved in your library.' : ' Create a free account with ' + esc(o.email) + ' and it will show up in your library.') + '</p>' +
      '<a class="btn btn-accent btn-lg" href="/download/' + esc(o.id) + '?t=' + esc(o.token) + '">Download the PDF</a>' + (v.user ? '' : ' <a class="btn btn-line btn-lg" href="/app#/signup">Create my library</a>') :
      '<p class="eyebrow"><span class="dot"></span>Waiting for payment</p><h1 class="display sm">We have not received the payment yet.</h1><p class="lede">If you just paid, refresh this page in a moment.</p>') +
    '</div></div></section>';
  return layout(v, { title: 'Your download', path: '/order/' + o.id, noindex: true, body });
}

function legal(v, which) {
  const terms = [
    ['Who we are', 'BookPub365 is operated by HSW365 Media LLC. Contact: hsw365media@gmail.com.'],
    ['Your books', 'You keep the copyright to everything you upload. By publishing, you confirm you own the rights to sell the book and give BookPub365 permission to show, sell and deliver it, and to make the series episodes you ask for.'],
    ['What is not allowed', 'Books you do not have the rights to, sexual content involving minors, content that promotes violence or hate, scams and malware. We remove books that break these rules and may close the account.'],
    ['Copyright complaints', 'If you believe a book on BookPub365 infringes your copyright, email hsw365media@gmail.com with the book link and proof of ownership. We review every notice and remove infringing books.'],
    ['Sales and fees', 'Readers pay by card through Stripe. Your plan sets the BookPub365 fee on each sale. Earnings can be paid out once they reach $25. Plans renew monthly until you cancel.'],
    ['Refunds', 'Because ebooks download instantly, sales are final unless the file is damaged or not as described. Email us and we will make it right.'],
    ['Movie Studio', 'Episodes are generated from your book. You decide what posts and where. You are responsible for what you publish on your own channels.'],
  ];
  const privacy = [
    ['What we collect', 'Your name, email, the books you upload, your sales and your payout details. Card details go to Stripe and never touch our servers.'],
    ['How we use it', 'To run your account, deliver purchases, pay authors and keep the site safe. We do not sell your data.'],
    ['YouTube', 'If you connect YouTube, we use that access only to upload the episodes you choose. You can remove access any time in your Google account.'],
    ['Your choices', 'Email hsw365media@gmail.com to get a copy of your data or close your account.'],
  ];
  const list = which === 'terms' ? terms : privacy;
  const body = '<section class="page-head"><div class="wrap narrow"><h1 class="display sm">' + (which === 'terms' ? 'Terms of use' : 'Privacy') + '</h1>' +
    list.map(([h, p]) => '<h2 class="h3">' + h + '</h2><p>' + p + '</p>').join('') + '</div></section>';
  return layout(v, { title: which === 'terms' ? 'Terms' : 'Privacy', path: '/' + which, body });
}

function notFound(v) { return layout(v, { title: 'Not found', noindex: true, body: '<section class="page-head"><div class="wrap"><h1 class="display sm">That page is not on the shelf.</h1><a class="btn btn-ink" href="/store">Go to the bookstore</a></div></section>' }); }
function error(msg) { return '<!doctype html><meta charset="utf-8"><title>BookPub365</title><link rel="stylesheet" href="/static/css/site.css"><div class="wrap" style="padding:80px 0"><h1 class="display sm">' + esc(msg) + '</h1><a class="btn btn-ink" href="/">Home</a></div>'; }

function locked() {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>BookPub365 · Private preview</title>' +
    '<link rel="icon" href="/static/img/favicon.png">' + FONTS + '<link rel="stylesheet" href="/static/css/site.css?v=4"></head><body class="locked">' +
    '<div class="lock"><img src="/static/img/hsw365media-logo.jpg" alt="HSW365 Media" width="120" height="102"><span class="brand-word big">BookPub<b>365</b></span>' +
    '<p>Private preview. Sign in with your owner PIN to look around.</p><button class="btn btn-accent btn-lg" id="lockIn">Owner login</button></div>' +
    '<script>window.HSW_OWNER_STAY=true;</script><script src="/static/js/owner-login.js?v=5"></script><script src="/static/js/site.js?v=3"></script>' +
    '<script>document.getElementById("lockIn").onclick=function(){window.hswOwner&&window.hswOwner.open()};</script></body></html>';
}

function sitemap(base, books) {
  const urls = ['/', '/store', '/pricing', '/studio', '/spines-alternative', '/terms', '/privacy'].concat(books.filter((b) => !b.external).map((b) => '/book/' + b.slug));
  return '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls.map((u) => '<url><loc>' + esc(base + u) + '</loc></url>').join('') + '</urlset>';
}

module.exports = { alternative, home, pricing, store, book, author, studioPage, app, order, legal, notFound, error, locked, sitemap };
