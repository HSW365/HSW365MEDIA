# BookPub365

Self-publishing for ebooks by HSW365 Media. Authors sign up free, upload a PDF, set a price and sell it; readers pay by
card (Stripe) and download instantly. The Movie Studio turns a book into ~1-minute episodes with iRun's Book to Movie
engine (`HSW365/iRUN` → `.github/workflows/bookpub-series.yml`) and posts to the author's own YouTube channel.

- `server.js` web server and API (Node 20, no dependencies). `lib/pages.js` server-rendered pages with SEO.
- `lib/store.js` storage: private GitHub vault repo when `GITHUB_TOKEN` is set, server disk otherwise (preview only).
- `public/` styles, the author app (`js/app.js`), PDF.js (vendored) for cover and sample pages.
- `test/smoke.js` end-to-end test: `node test/smoke.js`.

Plans: Free (5% fee, 3 books, 1 episode), Author Pro $26/mo (2%, 4 episodes/mo), Studio $96/mo (0%, 20 episodes/mo).
Launch switches: `PREVIEW=0` (public), `PLANS_LIVE=1` (plan checkout), `STRIPE_SECRET_KEY`, `GITHUB_TOKEN`.
