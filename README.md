# Social Sync — synthetic, read-only demo dashboard

A self-contained, runnable rebuild of the "Social Sync" social-listening and threat-analysis dashboard.
Everything it shows comes from a **synthetic seed pack** plus a **deterministic simulator**. There are no
real users, platforms, incidents, API keys, external services or runtime dependencies.

The rebuild keeps the three views of the original (Overview, Individual Apps, Threat Analysis) and its
visual design, while fixing the realism, consistency, correctness and production issues listed at the end.

---

## Quick start

Requirements: **Node.js 18 or newer** (tested on Node 26). Nothing else — no database, no `npm install`
needed to run.

```bash
cd social-sync-fixed
npm start
# → http://localhost:3000
```

Environment variables (all optional):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `ALLOWED_ORIGINS` | *(empty)* | Comma-separated origins allowed to call the API cross-origin. Empty = same-origin only, no CORS headers. `*` is ignored. |

On a host such as Render/Fly/Railway just run `node server.js` (or `npm start`); the server honours the
platform's `PORT`. Behind a TLS-terminating proxy it uses `X-Forwarded-Proto`/`X-Forwarded-Host` for the
canonical URLs in `robots.txt` and `sitemap.xml`.

### Scripts

```bash
npm start          # run the server (no dependencies)
npm test           # node --test test/  (analytics, HTTP and static-content checks)
npm run build:css  # rebuild static/assets/app.css from src/input.css with Tailwind 3.4.17 (dev only)
```

`static/assets/app.css` is **committed**, so the app runs without installing anything. `npm install` is
only needed if you want to change the CSS.

---

## What is real and what is synthetic

- **Synthetic:** every post, author, trend, forecast, platform, city and threat signal in the UI, and
  every simulated event added while the server runs. The seed pack is `database/*.json`
  (`social-sync-synthetic`, 30 platforms, 80 locations, 80 trends, 80 predictions, 800 posts,
  500 threats). The UI labels this in the entry screen, header, app cards, threat feed and the
  **About this data** panel in the sidebar.
- **Real:** the maths on top of that data. Counts, charts, averages, orderings, percentages, peak
  windows, threat scores and evidence coverage are all computed from the filtered records. No KPI is
  hard-coded, no number is randomly perturbed per request.

### Read-only by construction

- The API answers **GET** (and HEAD) only. Every other verb gets `405` with `Allow: GET, HEAD`.
- There is no database, no file writes and no server-side session. The seed JSON is loaded once into
  memory; analytics read from an immutable snapshot.
- `/api/live-feed` (the original client's ingestion endpoint that used to mutate the database on every
  auto-refresh) is retired: `GET` returns `410 Gone`, `POST` returns `405`.
- `/api/state` returns neutral defaults with `persisted: false`. View and filter choices live in the
  browser's `localStorage` only, so one visitor can never change what another visitor sees.
- The client auto-refresh is a plain `GET` every 60 seconds (plus a `GET /api/health` probe every 30 s),
  paused while the tab is hidden. Reading never changes the data.

---

## The rolling demo clock (deterministic simulation)

The seed pack is "re-anchored" when the engine is created: the newest seed record is placed at
`anchor − 120 s`, so the newest post is always a couple of minutes old at boot instead of looking
months stale. All seed timestamps shift by the same amount.

After the anchor, a deterministic simulator adds events on fixed buckets measured from the anchor (UTC):

| Event | Bucket | Rate | ID | Retention |
| --- | --- | --- | --- | --- |
| Synthetic post | 15 minutes | 72 % of completed buckets (1 post) | `SIM-P-00000…` | 180 days |
| Synthetic threat signal | 4 hours | 40 % of completed buckets (1 signal) | `SIM-T-00000…` | 180 days |

- An event for a bucket exists only **after** that bucket has completed. Two requests in the same
  15-minute bucket see identical data; a request in a later bucket sees the events that completed
  in between. Counts therefore grow slowly and monotonically during normal operation, as a real feed
  would. Simulated records older than 180 days age out, so the simulated tail stays bounded.
- Events are a pure function of `(anchor, bucket index)`: restarting the server re-anchors the seed, and
  the same wall-clock moment always yields the same numbers.
- Simulated posts reuse real seed topics, hashtags, platforms, locations and authors; simulated threats
  are generated on the same seed catalogue and draw a category/topic from a seed trend (the platform's
  own trends when available), so every threat has a category that maps to the audience filters. Simulated
  records are tagged `simulated: true` internally.
- This is why totals in the sidebar ("Dataset totals (synthetic)") can tick up during a long demo.
  That is the simulator, not ingestion — and the About panel says so.

Why the simulator exists at all: with a frozen seed, every timestamp would drift further into the past
the longer the demo is online, and "30-day" metrics would slowly empty out. The simulator keeps the
"last 30 days" windows meaningful indefinitely while remaining 100 % deterministic and read-only.

---

## Data definitions (also in the in-app "About this data" panel)

| Concept | Definition |
| --- | --- |
| Interactions | `likes + comments + shares` on a post |
| Active trend | A trend whose `status` is not `expired` |
| Active forecast | A prediction on an active trend whose target date is today or later (UTC). The 8 stale "stable" predictions in the seed are therefore not shown as live guidance. |
| Forecast growth | `(predicted_value − volume) / volume × 100`, rounded to 1 dp. `direction` is `up` when positive and `down` when negative, so sign and label always agree. |
| Sentiment | Post tone score in `[−1, 1]`: `> 0.1` positive, `< −0.1` negative, otherwise neutral |
| Audience segments | Topic-category bundles: `all`; Content Creator (Entertainment, Gaming, Music, Sports, Internet Culture, Lifestyle); Brands (Business, Fashion, Food, Automotive, Travel, Lifestyle); Startups (Technology, Science, Crypto, Finance, Business, Cybersecurity); Students (Education, Health, Environment, Politics, Science, Travel, Technology) |
| Platform scope | `global` (all 30 platforms) or any of the 30 platform slugs. All 30 appear in the scope picker and the threat platform filter. |
| Regions | The 6 continents derived from each location's ISO country code. Every region has locations and threats; region breakdowns and filters use the same six. |
| Global platform chart | Top 8 platforms by posts in scope + one `Other (N platforms)` row |
| App cards | Global view: the top 8 platforms by interactions in scope. Focused platform view: that platform only. |
| Peak window | Busiest 2-hour UTC bucket (`HH:00–HH:00 UTC`) for posts (needs ≥ 3 posts) or threat signals (needs ≥ 5 signals), otherwise "not enough data" |
| Threat type | One of the six seed signal types (phishing, scams, botnets, disinformation, malware, radicalization). This is what the "Threat Category" filter selects. |
| Threat audience category | A topic category (Crypto, Cybersecurity, …) that maps the signal to the audience segments. A seed threat inherits its linked post's category; posts without a trend are categorised by hashtag, keyword or a deterministic fallback. Unlinked and simulated threats draw a category/topic from a seed trend (the platform's own trends when available for simulated ones). |
| Threat evidence verified | Evidence hash of ≥ 32 characters **and** at least one indicator |
| Threat delta | Signals detected in the last 30 days vs the 30 days before that (`null` when there is no prior baseline) |
| Fastest-rising vector | Threat type with the largest positive change in signals over the last 30 days vs the prior 30 days (or "none rising") |

### Threat score (0–100)

A transparent mean risk weight over **non-false-positive** signals in the selected scope:

```
weight = severity × status × coordinated-multiplier, capped at 1.0
  severity : critical 1.00 · high 0.75 · medium 0.45 · low 0.20
  status   : open 1.00 · investigating 0.90 · contained 0.60 · resolved 0.35
  coordinated ×1.10
score    = round(100 × mean(weight))
bands    : Low < 15 · Moderate 15–29 · Elevated 30–49 · High 50–69 · Critical ≥ 70
```

The score, the number of scored signals and the risk band are returned with every summary, and vary by
filter because they are recomputed from the matching records.

### Forecast chart

A simple, clearly-labelled 90-day extrapolation of **post interactions** for up to two platforms in
scope (the two largest by current interactions that also have active forecasts):

```
data[day] = round(baseline × (1 + 0.85 × g_platform × day / 90)),  day ∈ {0,3,7,14,21,30,45,60,75,90}
```

where `baseline` is current interactions in scope, and `g_platform` is the volume-weighted growth of
that platform's active forecasts. The first point is "Now"; the rest is a dashed projection. The chart is
labelled as an extrapolation, not a promise. The **average forecast confidence** KPI is the unweighted
mean confidence of active forecasts in scope (and shows "no active forecasts" when there are none).

---

## API reference

All responses are JSON with `Cache-Control: no-store`, security headers, and `Vary: Origin`.
No authentication is needed because nothing can be written and nothing private is stored.

| Route | Result |
| --- | --- |
| `GET /api/health` | `{ status, mode, data_source, database, timestamp, counts }` |
| `GET /api/filters` | 30 platforms, 6 regions, 6 threat types, severities, statuses, 5 segments |
| `GET /api/analytics/overview?platform=global\|<slug>&segment=<id>` | KPIs, popularity mix, category demand, compare chart, sampled post, top forecasts, peak window, app cards, forecast chart |
| `GET /api/summary?platform=…&segment=…` | KPIs, sentiment, platform distribution, location hotspots, cyber layer (threat counts, score, priority signals) |
| `GET /api/analytics/threats?platform=all\|<slug>&type=all\|<type>` | KPIs + 30-day delta, monitoring block, category/region/platform bars, priority feed |
| `GET /api/state` | Neutral defaults, `persisted: false` (no server-side visitor state) |
| `GET /api/live-feed` | `410 Gone` — live ingestion is retired |
| anything else under `/api/*` | `404` JSON listing valid routes |
| non-GET on any API route | `405` JSON with `Allow: GET, HEAD` |

Missing parameters fall back to `global` / `all`. Unknown platform, segment or threat type returns
`400` with `details.parameter` and `details.allowed`. Zero-match combinations return valid, honest
zeros (empty charts + an explanatory empty state), never a `500`.

Other routes: `GET /` (dashboard), `/api-client.js`, `/assets/app.css`, `/assets/fonts.css`,
`/vendor/chart.umd.min.js` (Chart.js 4.4.4), `/vendor/lucide.min.js` (Lucide 1.96.0),
`/fonts/*.woff2` (Inter + Manrope, self-hosted), `/favicon.svg`, `/favicon.ico`, `/robots.txt`,
`/sitemap.xml`.

### Response notes

- `overview.predictions` contains up to 3 forecasts. In the worldwide view each comes from a different
  platform; in a focused platform view it is that platform's top 3. Ranked by
  `confidence × (growth_percent + 30)`.
- `app_cards[].advice` is generated from that card's own numbers (leading category and interaction
  share, that platform's peak window, its sentiment split and its fastest-rising topic). No
  cross-platform copy-paste.
- `threats.priority_feed` is sorted by severity (critical → low), then most recent detection, then risk
  score; it is never "newest first".
- `sampled_post` is a deterministic pick among the 5 newest **published** posts in scope (flagged or
  removed posts are not sampled); `null` when nothing published matches.
- All timestamps are ISO-8601 UTC. The UI shows UTC everywhere (`HH:MM:SS UTC`, `UTC` peak windows).

---

## Security & production details

- **Security headers** on every response: `Content-Security-Policy` (`default-src 'self'; script-src
  'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self';
  object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`),
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`,
  `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, no
  `X-Powered-By`.
- **CORS** is closed by default (`Vary: Origin`, no `Access-Control-Allow-Origin` for foreign origins).
  Set `ALLOWED_ORIGINS` to allow specific origins; credentials are never allowed.
- **No third-party runtime**: Tailwind is compiled ahead of time (no Play CDN, no console warning),
  Chart.js and Lucide are self-hosted at pinned versions, fonts are self-hosted `.woff2` files, and the
  page loads nothing from other origins.
- **Caching**: `/` and `/api-client.js` are `no-cache` (revalidate); `/vendor/*` and `/fonts/*` are
  `immutable` for a year; `/assets/*.css` and favicons are cached for a day; `/api/*` is `no-store`.
- **Static server**: path traversal is blocked by resolving inside `static/` and rejecting escapes, NUL
  bytes and malformed encodings; unknown paths return plain `404`; `HEAD` is supported; non-GET on
  static files is `405`.
- **SEO / metadata**: title, meta description, Open Graph/Twitter tags, theme colour, `robots.txt`
  (API disallowed, sitemap advertised), `sitemap.xml`, SVG + ICO favicons; the page has a single `<h1>`
  on the entry screen and labelled sections/controls elsewhere.
- **Accessibility**: selects have real `<label for>`s, buttons have text labels, charts have
  `role="img"` + `aria-label`, icon-only elements are avoided, motion is reduced under
  `prefers-reduced-motion`, and focus styles are kept visible.
- **No secrets, no telemetry, no outbound requests** at runtime.

---

## Project layout

```
social-sync-fixed/
├─ server.js               zero-dependency HTTP server (static + read-only API + security headers)
├─ lib/
│  ├─ seed.js              loads/normalises database/*.json; platform icons, audience bundles, threat types
│  ├─ world.js             re-anchoring + deterministic rolling simulator; snapshot(now)
│  ├─ analytics.js         filters, health, overview, summary, threats; validation; threat score
│  └─ util.js              deterministic hash/PRNG, UTC & rounding helpers
├─ database/               synthetic seed pack (30 platforms, 80 locations, 80 trends, 80 predictions, 800 posts, 500 threats)
├─ static/
│  ├─ index.html           dashboard shell (Tailwind-compiled classes, self-hosted assets)
│  ├─ api-client.js        client: GET-only fetching, charts, rendering, localStorage preferences
│  ├─ assets/app.css       compiled Tailwind 3.4.17 output + custom components (committed)
│  ├─ assets/fonts.css     self-hosted @font-face declarations
│  ├─ fonts/*.woff2        Inter + Manrope (latin, latin-ext)
│  ├─ vendor/              chart.umd.min.js (Chart.js 4.4.4), lucide.min.js (Lucide 1.96.0)
│  ├─ favicon.svg / favicon.ico
├─ src/input.css           Tailwind source (directives + custom CSS)
├─ tailwind.config.js      content scan of static/index.html + static/api-client.js
├─ test/                   node --test suites (analytics invariants, HTTP contract, static content)
├─ package.json            scripts + tailwindcss devDependency; no runtime dependencies
└─ README.md
```

The server's `createServer(options)`/`createApp(options)` are exported for tests; `options` accepts
`anchorMs`, `clock`, `staticDir`, `allowedOrigins`, `logger`, `accessLog`.

---

## Tests

```bash
npm test
```

- `test/analytics.test.js` — filter coverage (30 platforms, 6 regions, 6 threat types, 5 segments), all
  155 overview/summary combos and 217 threat filter combos, recomputation of KPIs/score/deltas from raw
  records, direction↔growth consistency, severity ordering, rolling simulation (bucket boundaries,
  monotonic counts, retention, valid categories/evidence/timestamps), determinism, no mutation, no
  truncation artifacts or "live" claims, zero-post behavior, per-platform app card advice.
- `test/server.test.js` — HTTP status codes (200/204/400/404/405/410), read-only enforcement, no
  mutation, CSP/security headers, CORS allowlist, static caching, traversal probes, `robots.txt` /
  `sitemap.xml` host handling, the full platform/segment/type matrix over HTTP, and a controllable
  clock proving counts only grow at bucket boundaries.
- `test/static.test.js` — production head/meta, no third-party CDN references or inline scripts, honest
  copy and corrected labels, client is GET-only with UTC rendering and no server-side state, compiled
  CSS contents, pinned vendor versions, icon names exist in the bundled Lucide, fonts are valid woff2.

---

## What was fixed (audit → change)

1. **Unlabelled synthetic data presented as live** — every "LIVE / LIVE DB / live SQLite / live events"
   claim was replaced with explicit "synthetic demo" labelling: entry badge, sidebar totals card, app
   card `DEMO` chip, threat feed badge, header badge and an **About this data** panel that explains
   the seed, simulator, definitions and score.
2. **Auto-refresh that mutated the database** — the 9-second `POST /api/live-feed` loop is gone.
   `/api/live-feed` is retired (`410`/`405`); the client only issues `GET`s every 60 s; reads never
   mutate. Total counts now only move because the deterministic simulator completes a 15-minute
   post bucket or 4-hour threat bucket.
3. **"LIVE · just now" for every fresh record** — varied, real timestamps: seed records keep their
   spread and are anchored so the newest is 2 minutes old; simulated events get timestamps inside
   their completed bucket; relative labels (`4m ago`, `2h ago`, `3d ago`) and absolute UTC times are
   computed from the data, not from an ID prefix.
4. **Contradictory numbers** — `growth_percent` is computed from `(predicted − volume)/volume`, so
   `+x% · up` and `−x% · down` always agree and `stable` forecasts are not shown as active (the 8
   stale stable predictions are past their target date). The threat score is a documented, recomputed
   weighting (no fixed 57/100) and its band follows the score; "critical & high" is no longer confused
   with the whole population; evidence coverage is computed (99.8 %, not 100 %); the 30-day delta uses
   real 30-day windows (`49 vs 48` for the full seed at the time of writing) and returns `null`
   without a baseline.
5. **Mislabelled modules** — overview KPIs say "Posts in scope" / "Active trends" / "Avg forecast
   confidence"; "Recent Threat Signals — Highest-severity matching records, newest first" became
   "Priority Threat Signals — sorted by severity, then most recent"; "Sentiment & top topic" became
   "Sentiment & top category" and is scoped to the filtered posts; recommendations cite the user's own
   filtered totals; the peak window and model version are displayed as separate facts.
6. **Copy-paste insights** — every platform card computes its own peak window, leading category,
   sentiment split and fastest-rising topic, and its advice quotes those numbers. Category activity
   shows the real dominant categories instead of claiming all five grow by 128–229 %; "Top active
   vector” is now “Fastest-rising vector vs prior 30 days” (a threat type, not a trend title); every
   threat has a category (from its linked post, or deterministically from the seed trends for unlinked
   and simulated signals), so audience filters cover the Threat Snapshot.
7. **Filter coverage** — all 30 platforms appear in the scope picker and the threat platform filter
   (global charts show the top 8 plus "Other (N platforms)"); threat region charts use the same 6
   continents as the filters (derived from ISO country codes across all 80 locations); app cards show
   the top 8 platforms with an honest "other platforms" note.
8. **Intermittent 500s (`sentiment_score` KeyError)** — replaced by a read-only analytics layer over
   normalised records. All 30 platforms × 5 audiences and 30 platforms × 6 threat types return `200`
   with valid data or valid zeros; unknown filters return `400` with allowed values. Every previously
   failing combination (Reddit+Brands, X+Content Creator, Instagram+Brands, X+Brands,
   Instagram+Content Creator) is covered by tests.
9. **Shared global `/api/state`** — server-side preference storage is gone (`GET /api/state` is
   neutral, writes are `405`). The browser stores its own view/filters in `localStorage` and validates
   them against `/api/filters` on load. Two visitors can no longer leak preferences to each other.
10. **Production polish** — Tailwind 3.4.17 compiled locally (no Play CDN warning); Chart.js 4.4.4 and
    Lucide 1.96.0 pinned and self-hosted; fonts self-hosted; `favicon.svg`/`favicon.ico`, `robots.txt`
    and `sitemap.xml` served; meta description and social tags; security headers and a strict CSP;
    wildcard CORS removed (optional allowlist); all times rendered in UTC with a UTC clock and UTC peak
    windows; the `"… [+50 chars]"` truncation artifact is eliminated (and a test guards against it).
    Honest empty states replace blank canvases when a filter has no matches.

---

## Attribution

- Seed data: synthetic, generated for this demo (see `database/manifest.json`).
- [Chart.js 4.4.4](https://www.chartjs.org/) — MIT.
- [Lucide 1.96.0](https://lucide.dev/) — ISC (generic icons; no brand logos are used).
- Inter and Manrope — SIL Open Font License 1.1 (self-hosted woff2 subsets).
- Tailwind CSS 3.4.17 — MIT (build-time only).
