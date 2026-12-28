'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { createServer } = require('../server');
const { loadSeed } = require('../lib/seed');

const ANCHOR = Date.parse('2026-12-29T10:00:00Z');
const HOUR_MS = 60 * 60 * 1000;
const seed = loadSeed();
const quietLogger = { error() {}, log() {} };

async function listen(options) {
  const server = createServer(Object.assign({ logger: quietLogger }, options));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

/** Raw request so the test can send headers (such as a hostile Host) that fetch() would normalise. */
function rawGet(base, pathname, headers) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: pathname, method: 'GET', headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: data }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function get(base, pathname, init) {
  const res = await fetch(base + pathname, { redirect: 'manual', ...(init || {}) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { res, status: res.status, headers: res.headers, text, json };
}

test('HTTP API', async (t) => {
  const { server, base } = await listen({ anchorMs: ANCHOR, clock: () => ANCHOR });
  t.after(() => close(server));

  await t.test('documented GET routes answer 200 with the disclosed demo mode', async () => {
    const health = await get(base, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.data_source, 'synthetic-demo-seed');
    assert.equal(health.json.mode, 'read-only-deterministic-demo');
    assert.deepEqual(health.json.counts, { platforms: 30, locations: 80, trends: 80, predictions: 80, posts: 800, threats: 500 });
    assert.equal(health.json.timestamp, '2026-12-29T10:00:00Z');

    const state = await get(base, '/api/state');
    assert.equal(state.status, 200);
    assert.equal(state.json.persisted, false);
    assert.equal(state.json.platform, 'global');
    assert.equal(state.json.segment, 'all');
    assert.equal(state.json.view, 'overview');

    const filters = await get(base, '/api/filters');
    assert.equal(filters.status, 200);
    assert.equal(filters.json.platforms.length, 30);
    assert.equal(filters.json.regions.length, 6);
    assert.equal(filters.json.threat_types.length, 6);
    assert.equal(filters.json.segments.length, 5);
    assert.equal(filters.json.data_mode, 'synthetic-demo');

    const overview = await get(base, '/api/analytics/overview?platform=global&segment=all');
    assert.equal(overview.status, 200);
    assert.equal(overview.json.data_mode, 'synthetic-demo');
    assert.equal(overview.json.kpis.post_count, 800);
    assert.equal(overview.json.generated_at, '2026-12-29T10:00:00Z');
    assert.ok(Array.isArray(overview.json.app_cards) && overview.json.app_cards.length > 0);

    const summary = await get(base, '/api/summary?platform=global&segment=all');
    assert.equal(summary.status, 200);
    assert.equal(summary.json.kpis.total_posts, 800);
    assert.ok(summary.json.cyber_layer.threat_score >= 0 && summary.json.cyber_layer.threat_score <= 100);

    const threats = await get(base, '/api/analytics/threats?platform=all&type=all');
    assert.equal(threats.status, 200);
    assert.equal(threats.json.kpis.overall_threats, 500);
    assert.equal(threats.json.category_bars.length, 6);
    assert.equal(threats.json.region_bars.length, 6);

    for (const r of [health, state, filters, overview, summary, threats]) {
      assert.match(r.headers.get('content-type'), /^application\/json/);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  });

  await t.test('live ingestion is retired, not silently accepted', async () => {
    const g = await get(base, '/api/live-feed');
    assert.equal(g.status, 410);
    assert.match(g.json.message, /retired/i);
    const p = await get(base, '/api/live-feed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(p.status, 405);
    assert.equal(p.headers.get('allow'), 'GET, HEAD');
  });

  await t.test('every write verb is rejected on every API route', async () => {
    const routes = ['/api/health', '/api/filters', '/api/state', '/api/summary', '/api/analytics/overview', '/api/analytics/threats', '/api/unknown'];
    for (const route of routes) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const r = await get(base, route, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'DELETE' ? undefined : '{"view":"apps"}' });
        assert.equal(r.status, 405, `${method} ${route}`);
        assert.equal(r.headers.get('allow'), 'GET, HEAD');
        assert.equal(r.json.error, 'Method not allowed');
      }
    }
    const opt = await get(base, '/api/summary', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get('access-control-allow-origin'), null);
    assert.match(opt.headers.get('allow'), /GET/);
  });

  await t.test('invalid filters return 400 JSON with the allowed values; unknown API routes return 404 JSON', async () => {
    const cases = [
      ['/api/analytics/overview?platform=myspace&segment=all', 'platform', 'global'],
      ['/api/summary?platform=global&segment=wizards', 'segment', 'all'],
      ['/api/analytics/threats?platform=global&type=all', 'platform', 'all'],
      ['/api/analytics/threats?platform=all&type=zombies', 'type', 'all']
    ];
    for (const [url, parameter, fallback] of cases) {
      const r = await get(base, url);
      assert.equal(r.status, 400, url);
      assert.equal(r.json.details.parameter, parameter);
      assert.ok(r.json.details.allowed.length > 1);
      assert.ok(r.json.details.allowed.includes(fallback));
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
    const notFound = await get(base, '/api/does-not-exist');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.error, 'Not found');
    assert.ok(Array.isArray(notFound.json.routes));

    // Missing parameters fall back to the worldwide / all-audiences defaults.
    const defaults = await get(base, '/api/analytics/threats');
    assert.equal(defaults.status, 200);
    assert.equal(defaults.json.filters.platform, 'all');
    assert.equal(defaults.json.filters.type, 'all');
  });

  await t.test('reads and rejected writes never mutate counts or responses', async () => {
    const before = (await get(base, '/api/health')).json.counts;
    const first = await get(base, '/api/analytics/overview?platform=global&segment=all');
    for (let i = 0; i < 10; i++) {
      await get(base, '/api/analytics/overview?platform=global&segment=all');
      await get(base, '/api/summary?platform=global&segment=all');
      await get(base, '/api/analytics/threats?platform=all&type=all');
    }
    for (let i = 0; i < 5; i++) {
      await get(base, '/api/live-feed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      await get(base, '/api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"view":"threats","platform":"x"}' });
    }
    const after = (await get(base, '/api/health')).json.counts;
    assert.deepEqual(after, before);
    const second = await get(base, '/api/analytics/overview?platform=global&segment=all');
    assert.equal(second.text, first.text, 'identical GETs must return byte-identical JSON');
  });

  await t.test('security headers are present and CORS is closed by default', async () => {
    for (const url of ['/', '/api/health', '/api/analytics/overview?platform=global&segment=all', '/robots.txt']) {
      const r = await get(base, url, { headers: { Origin: 'https://evil.example' } });
      assert.equal(r.status, 200, url);
      assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
      assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
      assert.match(r.headers.get('content-security-policy'), /object-src 'none'/);
      assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
      assert.ok(!/unsafe-eval/.test(r.headers.get('content-security-policy')));
      assert.ok(!/upgrade-insecure-requests/.test(r.headers.get('content-security-policy')));
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.ok(r.headers.get('permissions-policy'));
      assert.equal(r.headers.get('x-powered-by'), null);
      assert.equal(r.headers.get('access-control-allow-origin'), null, `${url} must not allow wildcard/foreign origins`);
      assert.equal(r.headers.get('access-control-allow-origin') === '*', false);
      assert.match(r.headers.get('vary') || '', /Origin/i);
    }
  });

  await t.test('an explicit ALLOWED_ORIGINS-style allowlist echoes only listed origins', async () => {
    const second = await listen({ anchorMs: ANCHOR, clock: () => ANCHOR, allowedOrigins: 'https://partner.example, https://newsroom.example' });
    try {
      const ok = await get(second.base, '/api/health', { headers: { Origin: 'https://partner.example' } });
      assert.equal(ok.headers.get('access-control-allow-origin'), 'https://partner.example');
      assert.match(ok.headers.get('access-control-allow-methods'), /GET/);
      assert.equal(ok.headers.get('access-control-allow-credentials'), null);
      const bad = await get(second.base, '/api/health', { headers: { Origin: 'https://evil.example' } });
      assert.equal(bad.headers.get('access-control-allow-origin'), null);
      const preflight = await get(second.base, '/api/health', {
        method: 'OPTIONS',
        headers: { Origin: 'https://partner.example', 'Access-Control-Request-Method': 'GET' }
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://partner.example');
      assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, HEAD, OPTIONS');
    } finally {
      await close(second.server);
    }
  });

  await t.test('static assets, cache policy, favicon, robots.txt and sitemap.xml', async () => {
    const index = await get(base, '/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /^text\/html/);
    assert.equal(index.headers.get('cache-control'), 'no-cache');
    assert.match(index.text, /<meta name="description" content="[^"]{50,}"/);
    assert.match(index.text, /<title>[^<]+<\/title>/);
    assert.ok(!/cdn\.tailwindcss|unpkg\.com|cdn\.jsdelivr|fonts\.googleapis|fonts\.gstatic/.test(index.text), 'no third-party CDN references');
    assert.ok(!/tailwind\.config\s*=/.test(index.text), 'no Tailwind Play CDN config');

    const client = await get(base, '/api-client.js');
    assert.equal(client.status, 200);
    assert.equal(client.headers.get('cache-control'), 'no-cache');
    assert.match(client.headers.get('content-type'), /javascript/);

    const css = await get(base, '/assets/app.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);
    assert.ok(css.text.length > 10000);
    assert.ok(css.text.includes('.glass'));
    assert.ok(css.text.includes('.chart-empty'));
    assert.match(css.headers.get('cache-control'), /max-age=86400/);

    const fontsCss = await get(base, '/assets/fonts.css');
    assert.equal(fontsCss.status, 200);
    assert.ok(fontsCss.text.includes('/fonts/inter-400-latin.woff2'));

    const vendor = await get(base, '/vendor/chart.umd.min.js');
    assert.equal(vendor.status, 200);
    assert.match(vendor.headers.get('content-type'), /javascript/);
    assert.match(vendor.headers.get('cache-control'), /immutable/);
    const lucide = await get(base, '/vendor/lucide.min.js');
    assert.equal(lucide.status, 200);
    assert.ok(lucide.text.length > 100000);
    const font = await get(base, '/fonts/inter-400-latin.woff2');
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('content-type'), 'font/woff2');

    const ico = await get(base, '/favicon.ico');
    assert.equal(ico.status, 200);
    assert.equal(ico.headers.get('content-type'), 'image/x-icon');
    assert.ok(ico.text.length > 100);
    const svg = await get(base, '/favicon.svg');
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type'), /^image\/svg\+xml/);
    assert.match(svg.text, /<svg/);

    const robots = await get(base, '/robots.txt');
    assert.equal(robots.status, 200);
    assert.match(robots.headers.get('content-type'), /^text\/plain/);
    assert.match(robots.text, /User-agent: \*/);
    assert.match(robots.text, /Disallow: \/api\//);
    assert.ok(robots.text.includes(`Sitemap: ${base}/sitemap.xml`));

    const sitemap = await get(base, '/sitemap.xml');
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type'), /^application\/xml/);
    assert.match(sitemap.text, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    assert.ok(sitemap.text.includes(`<loc>${base}/</loc>`));
    assert.match(sitemap.text, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);

    // Proxy-aware canonical origin, with hostile host headers ignored.
    const proxied = await get(base, '/robots.txt', { headers: { 'X-Forwarded-Host': 'demo.example', 'X-Forwarded-Proto': 'https' } });
    assert.ok(proxied.text.includes('Sitemap: https://demo.example/sitemap.xml'));
    const hostile = await rawGet(base, '/robots.txt', { Host: 'evil.example"><script>' });
    assert.equal(hostile.status, 200);
    assert.ok(!hostile.text.includes('<script>'));
    assert.ok(hostile.text.includes('Sitemap: http://localhost:3000/sitemap.xml'));
  });

  await t.test('path traversal and unknown paths leak nothing', async () => {
    const probes = ['/nope.html', '/../server.js', '/%2e%2e/server.js', '/..%2fserver.js', '/..%5cserver.js', '/assets/../../server.js', '/assets/%2e%2e/%2e%2e/server.js', '/database/manifest.json', '/lib/seed.js'];
    for (const p of probes) {
      const r = await get(base, p);
      assert.equal(r.status, 404, p);
      assert.ok(!r.text.includes('createServer'), `${p} leaked server source`);
    }
    const nul = await get(base, '/%00');
    assert.ok(nul.status === 400 || nul.status === 404);
  });

  await t.test('HEAD returns headers only and non-GET on static files is rejected', async () => {
    const head = await get(base, '/api/filters', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text.length, 0);
    assert.ok(Number(head.headers.get('content-length')) > 100);
    const headIndex = await get(base, '/', { method: 'HEAD' });
    assert.equal(headIndex.status, 200);
    assert.equal(headIndex.text.length, 0);
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const r = await get(base, '/', { method });
      assert.equal(r.status, 405);
      assert.equal(r.headers.get('allow'), 'GET, HEAD');
    }
  });

  await t.test('filter matrix over HTTP: every platform and audience answers 200', async () => {
    const segments = ['all', 'creator', 'branding', 'startups', 'students'];
    const platforms = ['global', ...seed.platforms.map((p) => p.slug)];
    const filters = (await get(base, '/api/filters')).json;
    const threatCountBySlug = new Map(filters.platforms.map((p) => [p.slug, p.threat_count]));
    // global x all segments + all platforms x 'all'
    for (const segment of segments) {
      for (const endpoint of ['overview', 'summary']) {
        const url = endpoint === 'overview' ? `/api/analytics/overview?platform=global&segment=${segment}` : `/api/summary?platform=global&segment=${segment}`;
        const r = await get(base, url);
        assert.equal(r.status, 200, url);
      }
    }
    for (const platform of platforms.slice(1)) {
      const o = await get(base, `/api/analytics/overview?platform=${platform}&segment=all`);
      assert.equal(o.status, 200, `overview ${platform}`);
      const s = await get(base, `/api/summary?platform=${platform}&segment=all`);
      assert.equal(s.status, 200, `summary ${platform}`);
      if (platform !== 'global') {
        const t = await get(base, `/api/analytics/threats?platform=${platform}&type=all`);
        assert.equal(t.status, 200, `threats ${platform}`);
        assert.equal(t.json.kpis.overall_threats, threatCountBySlug.get(platform), `threats ${platform}`);
        assert.equal(t.json.filters.platform, platform);
      }
    }
    // Previously failing combinations from the audit must now be valid (200, never 500).
    for (const combo of ['platform=reddit&segment=branding', 'platform=x&segment=creator', 'platform=instagram&segment=branding', 'platform=x&segment=branding', 'platform=instagram&segment=creator']) {
      for (const endpoint of ['/api/analytics/overview', '/api/summary']) {
        const r = await get(base, `${endpoint}?${combo}`);
        assert.equal(r.status, 200, `${endpoint}?${combo}`);
        assert.equal(r.json.scope, combo.split('&')[0].split('=')[1]);
      }
    }
    // Every threat type filter answers 200 and sums to the platform total.
    const allThreats = await get(base, '/api/analytics/threats?platform=all&type=all');
    let typedTotal = 0;
    for (const tt of seed.threatTypes) {
      const r = await get(base, `/api/analytics/threats?platform=all&type=${tt.type}`);
      assert.equal(r.status, 200, `threats type ${tt.type}`);
      typedTotal += r.json.kpis.overall_threats;
      assert.equal(r.json.category_bars.length, 1);
    }
    assert.equal(typedTotal, allThreats.json.kpis.overall_threats);
  });
});

test('rolling clock over HTTP: counts grow only at bucket boundaries and responses follow the clock', async (t) => {
  let now = ANCHOR;
  const { server, base } = await listen({ anchorMs: ANCHOR, clock: () => now });
  t.after(() => close(server));

  const boot = await get(base, '/api/health');
  assert.equal(boot.json.counts.posts, 800);
  assert.equal(boot.json.timestamp, '2026-12-29T10:00:00Z');

  // 10 minutes later (still inside the first 15-minute bucket): nothing new.
  now = ANCHOR + 10 * 60 * 1000;
  const tenMin = await get(base, '/api/health');
  assert.equal(tenMin.json.counts.posts, 800);
  assert.equal(tenMin.json.timestamp, '2026-12-29T10:10:00Z');

  // 3 hours later: deterministic simulated posts have appeared, threats may follow later.
  now = ANCHOR + 3 * HOUR_MS;
  const later = await get(base, '/api/health');
  assert.ok(later.json.counts.posts > 800, 'simulated posts should appear after completed buckets');
  assert.equal(later.json.counts.trends, 80, 'the simulator only adds posts and threats');

  const overview = await get(base, '/api/analytics/overview?platform=global&segment=all');
  assert.equal(overview.json.db_totals.posts, later.json.counts.posts);
  assert.equal(overview.json.kpis.post_count, later.json.counts.posts);
  assert.equal(overview.json.generated_at, '2026-12-29T13:00:00Z');

  // Asking twice at the same moment returns the same numbers, and going back in time is fine too.
  const again = await get(base, '/api/analytics/overview?platform=global&segment=all');
  assert.equal(again.text, overview.text);
  now = ANCHOR + 3 * HOUR_MS + 1000;
  const sameBucket = await get(base, '/api/analytics/overview?platform=global&segment=all');
  assert.equal(sameBucket.json.kpis.post_count, overview.json.kpis.post_count);
  assert.equal(sameBucket.json.generated_at, '2026-12-29T13:00:01Z');

  // 24 hours later: both posts and threats have grown.
  now = ANCHOR + 24 * HOUR_MS;
  const day = await get(base, '/api/health');
  assert.ok(day.json.counts.threats > 500);
  assert.ok(day.json.counts.posts > later.json.counts.posts);

  // A day later the API still answers 200 for the combos that used to 500.
  for (const combo of ['platform=reddit&segment=branding', 'platform=x&segment=creator']) {
    const r = await get(base, `/api/analytics/overview?${combo}`);
    assert.equal(r.status, 200);
    assert.ok(r.json.db_totals.posts > 800);
  }
});

test('server module stays self-contained: static assets referenced by the page exist on disk', () => {
  const staticDir = path.join(__dirname, '..', 'static');
  for (const rel of ['index.html', 'api-client.js', 'favicon.svg', 'favicon.ico', 'assets/app.css', 'assets/fonts.css', 'vendor/chart.umd.min.js', 'vendor/lucide.min.js', 'fonts/inter-400-latin.woff2', 'fonts/inter-400-latin-ext.woff2', 'fonts/manrope-600-latin.woff2', 'fonts/manrope-600-latin-ext.woff2']) {
    const full = path.join(staticDir, rel);
    assert.ok(fs.existsSync(full) && fs.statSync(full).size > 0, `missing static asset: ${rel}`);
  }
});
