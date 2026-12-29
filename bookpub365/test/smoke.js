/* Smoke test: node test/smoke.js  (starts the server on a temp port with local storage, preview off) */
'use strict';
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-'));
const B = 'http://127.0.0.1:' + PORT;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
let jar = '';
async function req(method, p, body, type) {
  const r = await fetch(B + p, { method, redirect: 'manual', headers: Object.assign({ Cookie: jar }, body ? { 'Content-Type': type || 'application/json' } : {}), body: body ? (type ? body : JSON.stringify(body)) : undefined });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : []; sc.forEach((c) => { const kv = c.split(';')[0]; if (kv.startsWith('bp_s=')) jar = kv; });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text(), headers: r.headers };
}
function ok(c, m) { if (!c) { console.error('FAIL', m); process.exitCode = 1; throw new Error(m); } console.log('ok  ', m); }
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT, DATA_DIR: DATA, PREVIEW: '0', PUBLIC_URL: B, SESSION_SECRET: 'test', GITHUB_TOKEN: '', WORKER_KEY: 'wk', OWNER_API: 'http://127.0.0.1:1/owner' }), stdio: 'inherit' });
  await new Promise((r) => setTimeout(r, 700));
  try {
    let r = await req('GET', '/'); ok(r.status === 200 && r.body.includes('BookPub<b>365') && r.body.includes('application/ld+json'), 'home renders with SEO data');
    ok(r.body.includes('Hoodlum Soldier'), 'founder shelf seeded');
    r = await req('GET', '/book/hoodlum-soldier'); ok(r.status === 200 && r.body.includes('hsw365.net/collections/books-by-elvin-torres-sr'), 'founder book links to hsw365.net');
    r = await req('GET', '/pricing'); ok(r.body.includes('$26') && r.body.includes('$96'), 'pricing page');
    r = await req('POST', '/api/auth/signup', { name: 'Test Author', email: 'author@example.com', password: 'longpassword' }); ok(r.body.ok, 'author signup');
    r = await req('POST', '/api/books', { title: 'The Long Night' }); ok(r.body.ok, 'create book'); const id = r.body.book.id;
    r = await req('PUT', '/api/books/' + id + '/file/pdf', Buffer.from('not a pdf'), 'application/pdf'); ok(!r.body.ok, 'rejects non-PDF');
    r = await req('PUT', '/api/books/' + id + '/file/pdf', pdf, 'application/pdf'); ok(r.body.ok && r.body.book.hasFile, 'PDF upload');
    r = await req('PUT', '/api/books/' + id + '/file/cover', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg'); ok(r.body.ok && r.body.book.cover, 'cover upload');
    r = await req('POST', '/api/books/' + id + '/publish', { rights: true }); ok(!r.body.ok, 'publish blocked without description');
    r = await req('PATCH', '/api/books/' + id, { description: 'A night that never ends, a city that never sleeps, and a man who has to choose.', price: '0', genre: 'Thriller' }); ok(r.body.ok, 'save details');
    r = await req('POST', '/api/books/' + id + '/publish', {}); ok(!r.body.ok, 'publish needs rights box');
    r = await req('POST', '/api/books/' + id + '/publish', { rights: true }); ok(r.body.ok, 'publish');
    r = await req('GET', '/book/the-long-night'); ok(r.status === 200 && r.body.includes('"@type":"Book"') && r.body.includes('Get it free'), 'book page with Book schema');
    r = await req('GET', '/store?q=long'); ok(r.body.includes('The Long Night'), 'store search');
    r = await req('POST', '/api/checkout/book', { bookId: id }); ok(r.body.ok && r.body.url.startsWith('/order/'), 'free checkout');
    const ord = r.body.url; r = await req('GET', ord); ok(r.body.includes('Download the PDF'), 'order page');
    const dl = /href="(\/download\/[^"]+)"/.exec(r.body)[1].replace(/&amp;/g, '&');
    r = await req('GET', dl); ok(r.status === 200 && String(r.body).startsWith('%PDF'), 'download PDF');
    r = await req('GET', dl.replace(/t=.*/, 't=wrong')); ok(r.status === 403, 'bad download token refused');
    r = await req('GET', '/api/my/library'); ok(r.body.orders.length === 1, 'library lists purchase');
    r = await req('PATCH', '/api/books/' + id, { price: '9.99' }); ok(r.body.ok, 'set price');
    r = await req('POST', '/api/checkout/book', { bookId: id }); ok(r.status === 503, 'paid checkout waits for payments');
    r = await req('POST', '/api/series', { bookId: id, episodes: 5, film: 1 }); ok(r.body.ok && r.body.series.status === 'queued', 'series queued');
    const sid = r.body.series.id;
    r = await req('POST', '/api/series', { bookId: id, episodes: 5, film: 1 }); ok(!r.body.ok, 'free plan episode limit');
    const wk = { 'X-Worker-Key': 'wk' };
    let w = await fetch(B + '/api/worker/series/' + sid, { headers: wk }); let wj = await w.json(); ok(wj.ok && wj.series.pdf.includes('/worker/pdf/'), 'worker reads job');
    const pdfUrl = new URL(wj.series.pdf); w = await fetch(B + pdfUrl.pathname + pdfUrl.search); ok(w.status === 200, 'worker downloads PDF');
    w = await fetch(B + '/api/worker/series/' + sid, { headers: Object.assign({ 'Content-Type': 'application/json' }, wk), method: 'POST', body: JSON.stringify({ status: 'rendering', eps: [{ n: 1, title: 'Cold open' }, { n: 2, title: 'The deal' }] }) }); ok((await w.json()).ok, 'worker progress');
    w = await fetch(B + '/api/worker/series/' + sid + '/episode/1', { headers: Object.assign({ 'Content-Type': 'video/mp4' }, wk), method: 'PUT', body: Buffer.alloc(2048, 1) }); ok((await w.json()).ok, 'worker uploads episode');
    w = await fetch(B + '/api/worker/series/' + sid, { headers: { 'X-Worker-Key': 'nope' } }); ok(w.status === 403, 'worker key required');
    r = await req('GET', '/api/series'); ok(r.body.series[0].eps[0].video, 'episode video listed');
    r = await req('GET', r.body.series[0].eps[0].video, null); ok(r.status === 200, 'author streams episode');
    r = await req('GET', '/sitemap.xml'); ok(r.body.includes('/book/the-long-night'), 'sitemap');
    r = await req('GET', '/api/admin/overview'); ok(r.status === 403, 'owner desk locked');
  } finally { srv.kill(); fs.rmSync(DATA, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
