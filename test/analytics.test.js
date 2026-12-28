'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createWorldEngine, POST_BUCKET_MS, THREAT_BUCKET_MS } = require('../lib/world');
const { loadSeed, THREAT_TYPES } = require('../lib/seed');
const A = require('../lib/analytics');

const ANCHOR = Date.parse('2026-12-29T10:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const seed = loadSeed();
const engine = createWorldEngine({ anchorMs: ANCHOR, seed });
const world = engine.snapshot(ANCHOR);
const filters = A.getFilters(world);
const PLATFORM_SLUGS = filters.platforms.map((p) => p.slug);
const SEGMENT_IDS = filters.segments.map((s) => s.id);
const TYPE_IDS = filters.threat_types.map((t) => t.type);
const HOUR_MS = 60 * 60 * 1000;

function expectFinite(value, label) {
  assert.equal(typeof value, 'number', `${label} should be a number`);
  assert.ok(Number.isFinite(value), `${label} should be finite`);
}

function walkNumbers(value, path, fn) {
  if (typeof value === 'number') {
    fn(value, path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => walkNumbers(v, `${path}[${i}]`, fn));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) walkNumbers(v, `${path}.${k}`, fn);
  }
}

function walkStrings(value, fn) {
  if (typeof value === 'string') {
    fn(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => walkStrings(v, fn));
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) walkStrings(v, fn);
  }
}

const interactions = (p) => p.likes + p.comments + p.shares;
const HIGH = new Set(['critical', 'high']);

/* ------------------------------------------------------------------ */
/* Filter coverage                                                     */
/* ------------------------------------------------------------------ */

test('filters expose the full seed universe: 30 platforms, 6 regions, 6 threat types, 5 segments', () => {
  assert.equal(filters.platforms.length, 30);
  assert.deepEqual(new Set(PLATFORM_SLUGS), new Set(seed.platforms.map((p) => p.slug)));
  assert.equal(filters.regions.length, 6);
  assert.deepEqual(new Set(filters.regions.map((r) => r.region)), new Set(world.regions));
  assert.equal(filters.regions.reduce((n, r) => n + r.location_count, 0), seed.locations.length);
  assert.ok(filters.regions.every((r) => r.location_count > 0 && r.threat_count >= 0));
  assert.equal(filters.threat_types.length, 6);
  assert.deepEqual(new Set(TYPE_IDS), new Set(THREAT_TYPES.map((t) => t.type)));
  assert.equal(filters.threat_types.reduce((n, t) => n + t.count, 0), world.threats.length);
  assert.deepEqual(SEGMENT_IDS, ['all', 'creator', 'branding', 'startups', 'students']);
  assert.equal(filters.data_mode, 'synthetic-demo');
  // Platforms are ranked by post count and every one carries a valid brand colour.
  for (let i = 1; i < filters.platforms.length; i++) {
    assert.ok(filters.platforms[i - 1].post_count >= filters.platforms[i].post_count);
  }
  for (const p of filters.platforms) assert.match(p.brand_color, /^#[0-9a-fA-F]{6}$/);
});

/* ------------------------------------------------------------------ */
/* Overview + summary: all 31 scopes x 5 segments                      */
/* ------------------------------------------------------------------ */

test('overview and summary never throw for any platform x audience combination (155 combos)', () => {
  const zeroPost = [];
  let combos = 0;
  let sampledCount = 0;
  let noSampleCombo = 0;
  for (const platform of ['global', ...PLATFORM_SLUGS]) {
    for (const segment of SEGMENT_IDS) {
      const ov = A.getOverview(world, { platform, segment });
      const sm = A.getSummary(world, { platform, segment });
      combos += 1;
      const where = `${platform}/${segment}`;

      // --- overview shape -------------------------------------------------
      assert.equal(ov.scope, platform);
      assert.equal(ov.segment, segment);
      assert.equal(ov.data_mode, 'synthetic-demo');
      assert.ok(ov.generated_at.endsWith('Z'));
      for (const key of ['db_totals', 'kpis', 'popularity_chart', 'category_chart', 'compare_chart', 'sampled_post', 'predictions', 'peak_window', 'app_cards', 'forecast_chart']) {
        assert.ok(key in ov, `${where}: overview.${key} missing`);
      }
      walkNumbers(ov, `${where}.overview`, (n, path) => assert.ok(Number.isFinite(n), `${path} is not finite`));

      const k = ov.kpis;
      const posts = k.post_count;
      if (posts === 0) zeroPost.push(where);

      // popularity equals category totals equals KPI posts and interactions
      assert.equal(ov.popularity_chart.reduce((n, r) => n + r.post_count, 0), posts, `${where}: popularity posts`);
      assert.equal(ov.popularity_chart.reduce((n, r) => n + r.volume, 0), k.total_interactions, `${where}: popularity interactions`);
      assert.equal(ov.category_chart.reduce((n, r) => n + r.post_count, 0), posts, `${where}: category posts`);
      for (const row of ov.category_chart) {
        assert.equal(row.sentiment.positive + row.sentiment.neutral + row.sentiment.negative, row.post_count, `${where}: category sentiment for ${row.label}`);
      }
      assert.equal(k.sentiment.positive + k.sentiment.neutral + k.sentiment.negative, posts, `${where}: sentiment split`);
      for (let i = 1; i < ov.category_chart.length; i++) {
        assert.ok(ov.category_chart[i - 1].post_count >= ov.category_chart[i].post_count, `${where}: category order`);
      }
      // compare chart mirrors the top categories
      assert.ok(ov.compare_chart.length <= 8);
      assert.equal(ov.compare_chart.length, Math.min(8, ov.category_chart.length));
      for (let i = 0; i < ov.compare_chart.length; i++) {
        assert.equal(ov.compare_chart[i].label, ov.category_chart[i].label);
        assert.equal(ov.compare_chart[i].post_count, ov.category_chart[i].post_count);
      }
      // doughnut: top 8 platforms + one "Other" row at most
      if (platform === 'global') {
        assert.ok(ov.popularity_chart.length <= 9);
        const other = ov.popularity_chart.filter((r) => /^Other \(\d+ platforms\)$/.test(r.label));
        assert.ok(other.length <= 1);
        if (other.length) assert.equal(ov.popularity_chart[ov.popularity_chart.length - 1], other[0]);
        // 8 + other covers every platform that has posts
        if (posts > 0) assert.ok(ov.popularity_chart.length >= 1);
      } else {
        assert.equal(ov.app_cards.length, 1, `${where}: focused scope must return exactly one app card`);
        assert.equal(ov.app_cards[0].slug, platform);
        for (const r of ov.popularity_chart) assert.ok(world.regions.includes(r.label), `${where}: region label ${r.label}`);
      }
      // app cards
      assert.ok(ov.app_cards.length <= 8);
      for (const card of ov.app_cards) {
        assert.ok(Array.isArray(card.advice) && card.advice.length >= 1, `${where}: advice`);
        assert.ok(card.post_count >= 0);
        if (card.post_count < 3) assert.equal(card.peak_time, 'Not enough data', `${where}: peak needs 3+ posts`);
        assert.ok(!/\bLIVE\b|LIVE DB|LIVE ·|just now/.test(JSON.stringify(card)), `${where}: app card must not claim to be live`);
        assert.ok(!/Database intelligence signals/i.test(JSON.stringify(card)));
      }
      assert.equal(ov.peak_window === null, posts < 3, `${where}: global peak window threshold`);
      if (ov.peak_window) assert.match(ov.peak_window, /^\d{2}:00–\d{2}:00 UTC$/);

      // predictions
      assert.ok(ov.predictions.length <= 3);
      const predPlatforms = new Set();
      let prevRank = Infinity;
      for (const p of ov.predictions) {
        assert.ok(['up', 'down'].includes(p.direction), `${where}: active forecast must not be stable`);
        if (p.direction === 'up') assert.ok(p.growth_percent > 0, `${where}: up forecast must grow`);
        if (p.direction === 'down') assert.ok(p.growth_percent < 0, `${where}: down forecast must shrink`);
        const implied = ((p.predicted_value - p.volume) / p.volume) * 100;
        assert.ok(Math.abs(implied - p.growth_percent) < 0.2, `${where}: growth mismatch ${implied} vs ${p.growth_percent}`);
        assert.ok(p.confidence > 0 && p.confidence <= 1);
        assert.ok(p.target_date >= world.today, `${where}: target date in the past`);
        const rank = p.confidence * (p.growth_percent + 30);
        assert.ok(rank <= prevRank + 1e-9, `${where}: predictions not ranked`);
        prevRank = rank;
        if (platform === 'global') {
          assert.ok(!predPlatforms.has(p.platform_slug), `${where}: duplicate platform in headline forecasts`);
          predPlatforms.add(p.platform_slug);
        } else {
          assert.equal(p.platform_slug, platform, `${where}: focused forecast from another platform`);
        }
      }
      assert.equal(k.forecast_count >= ov.predictions.length, true, `${where}: forecast_count`);

      // forecast chart
      const fc = ov.forecast_chart;
      assert.deepEqual(fc.labels, ['Now', '3d', '7d', '14d', '21d', '30d', '45d', '60d', '75d', '90d']);
      assert.ok(fc.datasets.length <= 2, `${where}: forecast datasets`);
      for (const ds of fc.datasets) {
        assert.equal(ds.data.length, 10);
        assert.ok(ds.data.every((v) => Number.isFinite(v) && v >= 0));
        assert.ok(ds.data[0] > 0);
        assert.ok(ds.confidence >= 0 && ds.confidence <= 100);
        assert.ok(['up', 'down'].includes(ds.direction));
        if (ds.direction === 'up') assert.ok(ds.data[9] >= ds.data[0]);
        if (ds.direction === 'down') assert.ok(ds.data[9] <= ds.data[0]);
      }
      if (posts === 0) {
        assert.equal(ov.popularity_chart.length, 0);
        assert.equal(ov.category_chart.length, 0);
        assert.equal(ov.compare_chart.length, 0);
        assert.equal(ov.sampled_post, null);
        assert.equal(ov.predictions.length, 0);
        assert.equal(ov.peak_window, null);
        assert.equal(fc.datasets.length, 0);
      } else if (ov.sampled_post) {
        assert.ok(typeof ov.sampled_post.text === 'string' && ov.sampled_post.text.length > 0);
        assert.ok(Date.parse(ov.sampled_post.published_at) <= world.nowMs);
        assert.ok(!/\[\+\d+ chars?\]/.test(ov.sampled_post.text));
        sampledCount += 1;
      } else {
        // A scope whose only posts are flagged/removed has no published post to sample.
        assert.ok(posts < 3, `${where}: only tiny scopes may lack a published sample (${posts} posts)`);
        noSampleCombo += 1;
      }

      // --- summary shape --------------------------------------------------
      assert.equal(sm.scope, platform);
      assert.equal(sm.segment, segment);
      assert.equal(sm.kpis.total_posts, posts, `${where}: summary/overview post count`);
      assert.equal(sm.kpis.total_interactions, k.total_interactions);
      assert.equal(sm.kpis.active_trends, k.trend_count);
      assert.equal(sm.kpis.total_volume, k.total_volume);
      assert.equal(sm.kpis.avg_confidence_pct, k.confidence_pct);
      assert.deepEqual(sm.sentiment_breakdown, k.sentiment);
      assert.equal(sm.platform_distribution.reduce((n, r) => n + r.posts, 0), posts);
      assert.ok(sm.location_hotspots.length <= 8);
      assert.ok(sm.kpis.active_threats <= sm.kpis.total_threats);
      for (const h of sm.location_hotspots) {
        assert.ok(world.regions.includes(h.region), `${where}: hotspot region ${h.region}`);
        assert.ok(h.threat_count + h.post_count > 0);
      }
      const cy = sm.cyber_layer;
      assert.ok(cy.threat_score >= 0 && cy.threat_score <= 100);
      assert.ok(cy.evidence_integrity_pct >= 0 && cy.evidence_integrity_pct <= 100);
      assert.ok(cy.priority_signals.length <= 4);
      combos += 0;
    }
  }
  assert.equal(combos, 31 * 5);
  assert.ok(zeroPost.length > 0, 'expected some zero-post combos in the seed');
  assert.ok(sampledCount > 130, 'most scopes should expose a sampled published post');
  assert.ok(noSampleCombo < 10, 'only a handful of one-post scopes may lack a published sample');
  // Spot-check a few known zero-post combos from the audit (must be valid zeros, never 500s).
  for (const combo of ['instagram/branding', 'mastodon/startups', 'signal/startups']) {
    if (zeroPost.includes(combo)) {
      const [platform, segment] = combo.split('/');
      const ov = A.getOverview(world, { platform, segment });
      assert.equal(ov.kpis.post_count, 0);
      assert.equal(ov.app_cards.length, 1);
      assert.equal(ov.app_cards[0].post_count, 0);
    }
  }
});

test('threat analytics works for every platform x threat-type combination (217 calls)', () => {
  let calls = 0;
  for (const platform of ['all', ...PLATFORM_SLUGS]) {
    for (const type of ['all', ...TYPE_IDS]) {
      const data = A.getThreats(world, { platform, type });
      const where = `${platform}/${type}`;
      calls += 1;
      assert.equal(data.filters.platform, platform);
      assert.equal(data.filters.type, type);
      walkNumbers(data, where, (n, path) => assert.ok(Number.isFinite(n), `${path} is not finite`));
      const k = data.kpis;
      assert.equal(data.category_bars.reduce((n, c) => n + c.count, 0), k.overall_threats, `${where}: category sum`);
      assert.equal(data.region_bars.reduce((n, c) => n + c.count, 0), k.overall_threats, `${where}: region sum`);
      assert.equal(data.app_bars.reduce((n, c) => n + c.count, 0) <= k.overall_threats, true, `${where}: app bars`);
      if (type !== 'all') {
        assert.ok(data.category_bars.length <= 1, `${where}: single type filter shows one category`);
        assert.ok(data.category_bars.every((c) => c.type === type));
      }
      if (k.overall_threats === 0) {
        assert.equal(data.monitoring.peak_threat_time, null);
        assert.equal(data.monitoring.highest_threat, null);
        assert.equal(data.priority_feed.length, 0);
        assert.equal(data.kpis.delta_pct, null);
      }
      for (const bar of data.region_bars) assert.ok(world.regions.includes(bar.region), `${where}: region ${bar.region}`);
      for (const bar of data.category_bars) assert.ok(TYPE_IDS.includes(bar.type));
      // priority feed: severity desc, then detected_at desc
      let prev = null;
      for (const item of data.priority_feed) {
        assert.ok(TYPE_IDS.includes(item.type));
        assert.equal(item.type_label, world.threatLabels[item.type]);
        assert.ok(item.evidence_hash && typeof item.evidence_hash === 'string');
        if (prev) {
          const a = world.severityRank[prev.severity];
          const b = world.severityRank[item.severity];
          assert.ok(b < a || (b === a && Date.parse(item.detected_at) <= Date.parse(prev.detected_at)), `${where}: feed order`);
        }
        prev = item;
      }
    }
  }
  assert.equal(calls, 31 * 7);
});

/* ------------------------------------------------------------------ */
/* Threat numbers are recomputed from records, not invented           */
/* ------------------------------------------------------------------ */

test('global threat KPIs, monitoring and score match an independent recomputation', () => {
  const data = A.getThreats(world, { platform: 'all', type: 'all' });
  const threats = world.threats;
  const total = threats.length;
  assert.equal(data.kpis.overall_threats, total);
  assert.equal(data.kpis.critical_threats, threats.filter((t) => HIGH.has(t.severity)).length);
  assert.equal(data.kpis.coordinated_clusters, threats.filter((t) => t.coordinated && t.status !== 'false_positive').length);

  // Evidence: hash of 32+ chars and at least one indicator.
  const verified = threats.filter((t) => typeof t.evidenceHash === 'string' && t.evidenceHash.length >= 32 && t.indicators.length > 0).length;
  assert.equal(data.kpis.evidence_verified_pct, Math.round((verified / total) * 1000) / 10);
  assert.ok(verified < total, 'seed includes one signal without indicators, so this must not be hard-coded to 100%');

  // Rolling 30-day comparison against the prior 30 days.
  const recentStart = world.nowMs - 30 * DAY_MS;
  const priorStart = world.nowMs - 60 * DAY_MS;
  const recent = threats.filter((t) => t.detectedAtMs >= recentStart).length;
  const prior = threats.filter((t) => t.detectedAtMs >= priorStart && t.detectedAtMs < recentStart).length;
  assert.deepEqual(data.kpis.delta_counts, { recent, prior });
  assert.equal(data.kpis.delta_pct, Math.round(((recent - prior) / prior) * 1000) / 10);

  // Threat score: documented weighting over non-false-positive signals.
  const nonFalse = threats.filter((t) => t.status !== 'false_positive');
  const sevW = { critical: 1, high: 0.75, medium: 0.45, low: 0.2 };
  const stW = { open: 1, investigating: 0.9, contained: 0.6, resolved: 0.35 };
  const expected = Math.round((100 * nonFalse.reduce((n, t) => n + Math.min(1, sevW[t.severity] * stW[t.status] * (t.coordinated ? 1.1 : 1)), 0)) / nonFalse.length);
  const cyber = A.getSummary(world, { platform: 'global', segment: 'all' }).cyber_layer;
  assert.equal(cyber.threat_score, expected);
  assert.equal(cyber.scored_signals, nonFalse.length);
  const band = expected >= 70 ? 'CRITICAL' : expected >= 50 ? 'HIGH' : expected >= 30 ? 'ELEVATED' : expected >= 15 ? 'MODERATE' : 'LOW';
  assert.equal(cyber.risk_level, band);
  assert.equal(data.kpis.critical_threats < total, true, 'critical/high must not equal the whole population');

  // Score is not a fixed 57: scoped scores vary.
  const scores = new Set();
  for (const slug of PLATFORM_SLUGS) scores.add(A.getSummary(world, { platform: slug, segment: 'all' }).cyber_layer.threat_score);
  assert.ok(scores.size >= 8, 'threat score should vary by platform');

  // Category / region coverage: all six continents and all six types are represented globally.
  assert.equal(data.category_bars.length, 6);
  assert.deepEqual(new Set(data.region_bars.map((r) => r.region)), new Set(world.regions));
  assert.equal(data.app_bars.length, 8);

  // Monitoring block is derived from the filtered records.
  const peakWindow = data.monitoring.peak_threat_time;
  assert.match(peakWindow, /^\d{2}:00–\d{2}:00 UTC$/);
  const buckets = new Map();
  for (const t of threats) {
    const b = Math.floor(new Date(t.detectedAtMs).getUTCHours() / 2);
    buckets.set(b, (buckets.get(b) || 0) + 1);
  }
  const bestBucket = Math.max(...buckets.values());
  const startHour = Number(peakWindow.slice(0, 2));
  assert.equal(buckets.get(startHour / 2), bestBucket, 'peak window must be the busiest 2-hour UTC bucket');

  // The Top Threat Category card shows the peak window of that category, not of the mixed population.
  assert.equal(data.monitoring.highest_threat, data.category_bars[0].label);
  const topThreatType = data.category_bars[0].type;
  const topCategoryThreats = threats.filter((t) => t.threatType === topThreatType);
  const topBuckets = new Map();
  for (const t of topCategoryThreats) {
    const b = Math.floor(new Date(t.detectedAtMs).getUTCHours() / 2);
    topBuckets.set(b, (topBuckets.get(b) || 0) + 1);
  }
  const bestTopBucket = Math.max(...topBuckets.values());
  const topPeakStart = Number(data.monitoring.peak_top_category_time.slice(0, 2));
  assert.equal(topBuckets.get(topPeakStart / 2), bestTopBucket, 'top-category peak window must be the busiest bucket for that category');
  const vec = data.monitoring.escalating_vector_detail;
  assert.ok(vec && vec.label === data.monitoring.escalating_vector);
  if (vec.prior > 0) assert.equal(vec.delta_pct, Math.round(((vec.recent - vec.prior) / vec.prior) * 1000) / 10);
  assert.ok(vec.recent > vec.prior, 'escalating vector must actually be rising');
});

/* ------------------------------------------------------------------ */
/* Rolling deterministic simulation                                    */
/* ------------------------------------------------------------------ */

test('seed is re-anchored: newest seed post is 2 minutes before the anchor, with no future records', () => {
  const seedPosts = world.posts.filter((p) => !p.simulated);
  assert.equal(seedPosts.length, 800);
  assert.equal(Math.max(...seedPosts.map((p) => p.postedAtMs)), engine.originMs);
  assert.equal(engine.originMs, ANCHOR - 120000);
  for (const p of world.posts) assert.ok(p.postedAtMs <= ANCHOR, `${p.id} is in the future`);
  for (const t of world.threats) {
    assert.ok(t.detectedAtMs <= ANCHOR, `${t.id} detected in the future`);
    assert.ok(t.resolvedAtMs === null || (t.resolvedAtMs >= t.detectedAtMs && t.resolvedAtMs <= ANCHOR), `${t.id} has an impossible resolved timestamp`);
  }
  assert.deepEqual(world.dbTotals, { platforms: 30, locations: 80, trends: 80, predictions: 80, posts: 800, threats: 500 });
});

test('reads never mutate: the same moment always returns identical data', () => {
  const e2 = createWorldEngine({ anchorMs: ANCHOR, seed });
  const w2 = e2.snapshot(ANCHOR);
  const before = JSON.stringify(world.dbTotals);
  for (let i = 0; i < 3; i++) {
    A.getOverview(world, { platform: 'global', segment: 'all' });
    A.getSummary(world, { platform: 'reddit', segment: 'branding' });
    A.getThreats(world, { platform: 'all', type: 'all' });
  }
  assert.equal(JSON.stringify(world.dbTotals), before);
  assert.deepEqual(
    A.getOverview(world, { platform: 'global', segment: 'all' }),
    A.getOverview(w2, { platform: 'global', segment: 'all' })
  );
  assert.deepEqual(A.getThreats(world, { platform: 'all', type: 'all' }), A.getThreats(w2, { platform: 'all', type: 'all' }));
  // Any time inside the same 15-minute bucket is the same world.
  const mid = A.getOverview(e2.snapshot(ANCHOR + 5 * 60 * 1000), { platform: 'global', segment: 'all' });
  const ref = A.getOverview(w2, { platform: 'global', segment: 'all' });
  assert.equal(mid.db_totals.posts, ref.db_totals.posts);
  assert.deepEqual(mid.kpis, ref.kpis);
});

test('simulation events appear only when a bucket completes and counts grow monotonically', () => {
  const e = createWorldEngine({ anchorMs: ANCHOR, seed });
  const b1 = e.originMs + POST_BUCKET_MS;
  assert.equal(e.snapshot(b1 - 1).dbTotals.posts, 800, 'no simulated post before the first bucket completes');
  assert.ok(e.snapshot(b1).dbTotals.posts > 800, 'first bucket emits a post (deterministic for this seed)');

  // Find first threat bucket deterministically.
  let threatBoundary = null;
  for (let k = 0; k < 20; k++) {
    const t = e.originMs + k * THREAT_BUCKET_MS;
    if (e.snapshot(t).dbTotals.threats > e.snapshot(t - 1).dbTotals.threats) {
      threatBoundary = t;
      break;
    }
  }
  assert.ok(threatBoundary, 'expected a simulated threat within 20 threat buckets (80 hours)');

  let prevPosts = 0;
  let prevThreats = 0;
  for (const h of [0, 0.5, 3, 12, 24, 48, 24 * 7, 24 * 30]) {
    const now = ANCHOR + h * HOUR_MS;
    const snap = e.snapshot(now);
    assert.ok(snap.dbTotals.posts >= prevPosts, 'post count must never shrink');
    assert.ok(snap.dbTotals.threats >= prevThreats, 'threat count must never shrink');
    prevPosts = snap.dbTotals.posts;
    prevThreats = snap.dbTotals.threats;
    const simPosts = snap.posts.filter((p) => p.simulated);
    const simThreats = snap.threats.filter((t) => t.simulated);
    assert.equal(snap.dbTotals.posts, 800 + simPosts.length);
    assert.equal(snap.dbTotals.threats, 500 + simThreats.length);
    assert.equal(new Set(snap.posts.map((p) => p.id)).size, snap.posts.length, 'post ids unique');
    assert.equal(new Set(snap.threats.map((t) => t.id)).size, snap.threats.length, 'threat ids unique');

    for (const p of simPosts) {
      assert.ok(p.postedAtMs <= now);
      assert.match(p.id, /^SIM-P-\d{5}$/);
      assert.ok(snap.platformById.has(p.platformId));
      assert.ok(snap.locationById.has(p.locationId));
      assert.ok(snap.categories.includes(p.category), `sim post category ${p.category}`);
      assert.ok(p.text.length > 0 && p.likes >= 0 && p.comments >= 0 && p.shares >= 0);
      assert.ok(p.sentimentScore >= -1 && p.sentimentScore <= 1);
    }
    for (const t of simThreats) {
      assert.ok(t.detectedAtMs <= now);
      assert.match(t.id, /^SIM-T-\d{5}$/);
      assert.ok(snap.platformById.has(t.platformId));
      assert.ok(snap.locationById.has(t.locationId));
      assert.ok(snap.threatTypeByType.has(t.threatType));
      assert.ok(snap.categories.includes(t.category), `sim threat category ${t.category}`);
      assert.ok(t.description.length > 20);
      assert.match(t.evidenceHash, /^[0-9a-f]{64}$/);
      assert.ok(t.indicators.length >= 1);
      if (['contained', 'resolved', 'false_positive'].includes(t.status)) {
        assert.ok(t.resolvedAtMs !== null && t.resolvedAtMs >= t.detectedAtMs && t.resolvedAtMs <= now, `closed simulated threat ${t.id} needs a resolved timestamp inside its bucket`);
      } else {
        assert.equal(t.resolvedAtMs, null, `active simulated threat ${t.id} must not carry a resolved timestamp`);
      }
      assert.ok(t.createdAtMs >= t.detectedAtMs - 60000 && t.createdAtMs <= now);
      assert.ok(!/:\s*(LOW|MEDIUM|HIGH|CRITICAL)\s+signal$/i.test(t.title), `title carries a stray severity suffix: ${t.title}`);
      if (t.postId) {
        const post = snap.posts.find((p) => p.id === t.postId);
        assert.ok(post, 'sim threat links to an existing simulated post');
        assert.equal(t.category, post.category, 'threat category follows its linked post');
        assert.ok(t.detectedAtMs >= post.postedAtMs);
      }
    }
  }

  // 60 days later the demo still answers for every combo (the simulator has added records).
  const later = e.snapshot(ANCHOR + 60 * DAY_MS);
  assert.ok(later.dbTotals.posts > 800 + 1000);
  for (const platform of ['global', ...PLATFORM_SLUGS]) {
    for (const segment of SEGMENT_IDS) {
      const ov = A.getOverview(later, { platform, segment });
      assert.equal(ov.db_totals.posts, later.dbTotals.posts);
    }
  }
  // Past the 180-day retention window the simulated tail stays bounded.
  const far = e.snapshot(ANCHOR + 260 * DAY_MS);
  assert.ok(far.dbTotals.posts < 800 + Math.ceil((180 * 24 * 60) / 15), 'retention keeps the simulated tail bounded');
  const farSim = far.posts.filter((p) => p.simulated);
  assert.ok(Math.min(...farSim.map((p) => p.postedAtMs)) >= ANCHOR + 260 * DAY_MS - 180 * DAY_MS - POST_BUCKET_MS);
});

test('every seed threat gets a valid category, cleaned title and full description', () => {
  // Seed has 500 threats; simulated ones are covered in the previous test.
  const postById = new Map(world.posts.map((p) => [p.id, p]));
  for (const t of world.threats) {
    assert.ok(world.categories.includes(t.category), `threat ${t.id} category ${t.category}`);
    assert.ok(THREAT_TYPES.some((x) => x.type === t.threatType));
    assert.ok(t.description.length >= 30, `threat ${t.id} description too short`);
    assert.ok(world.severities.includes(t.severity));
    assert.ok(world.statuses.includes(t.status));
    assert.ok(!/:\s*(LOW|MEDIUM|HIGH|CRITICAL)\s+signal$/i.test(t.title), `stray severity suffix on ${t.title}`);
    if (t.postId) {
      const post = postById.get(t.postId);
      assert.ok(post, `threat ${t.id} references missing post ${t.postId}`);
      assert.equal(t.category, post.category, `threat ${t.id} category should follow its post`);
    }
  }
  // Active forecasts exclude the 8 stale/stable ones, leaving only directional calls.
  const active = world.predictions.filter((p) => p.targetDate >= world.today);
  assert.equal(active.length, 72);
  assert.ok(active.every((p) => p.direction === 'up' || p.direction === 'down'));
  for (const p of active) {
    const trend = world.trendById.get(p.trendId);
    assert.ok(p.direction === 'up' ? p.predictedVolume > trend.volume : p.predictedVolume < trend.volume, `${p.id} direction contradicts its volume`);
  }
  assert.ok(world.predictions.filter((p) => p.direction === 'stable').every((p) => p.targetDate < world.today));
});

/* ------------------------------------------------------------------ */
/* Copy / label contradictions                                         */
/* ------------------------------------------------------------------ */

test('no output string contains truncation artifacts or claims to be live', () => {
  const payloads = [
    A.getFilters(world),
    A.getHealth(world),
    A.getOverview(world, { platform: 'global', segment: 'all' }),
    A.getSummary(world, { platform: 'global', segment: 'all' }),
    A.getThreats(world, { platform: 'all', type: 'all' })
  ];
  const strings = [];
  for (const p of payloads) walkStrings(p, (s) => strings.push(s));
  assert.ok(strings.length > 200);
  for (const s of strings) {
    assert.ok(!/\[\+\d+ chars?\]/.test(s), `truncation artifact: ${s}`);
    assert.ok(!/\bLIVE DB\b|\bLIVE ·/.test(s), `live claim: ${s}`);
  }
  const h = A.getHealth(world);
  assert.equal(h.data_source, 'synthetic-demo-seed');
  assert.equal(h.mode, 'read-only-deterministic-demo');
  assert.equal(A.getNeutralState().persisted, false);
});

test('validation returns 400 with helpful details', () => {
  for (const fn of [() => A.getOverview(world, { platform: 'nope' }), () => A.getSummary(world, { segment: 'aliens' }), () => A.getThreats(world, { type: 'zombies' })]) {
    assert.throws(fn, (err) => err instanceof A.ApiError && err.status === 400 && err.details && Array.isArray(err.details.allowed));
  }
  // Friendly defaults for missing parameters.
  assert.equal(A.getOverview(world, {}).scope, 'global');
  assert.equal(A.getThreats(world, {}).filters.platform, 'all');
  assert.equal(A.getOverview(world, { platform: 'global', segment: 'all' }).peak_window, world.posts.length >= 3 ? '20:00–22:00 UTC' : null);
});

test('app cards are per-platform and data-derived, not copy-paste', () => {
  const global = A.getOverview(world, { platform: 'global', segment: 'all' });
  assert.equal(global.app_cards.length, 8);
  assert.equal(new Set(global.app_cards.map((c) => c.slug)).size, 8);
  const peaks = new Set(global.app_cards.map((c) => c.peak_time));
  assert.ok(peaks.size >= 3, 'peak windows should differ by platform');
  const adviceLines = global.app_cards.map((c) => c.advice[0]);
  assert.equal(new Set(adviceLines).size, 8, 'first advice bullet should be unique per platform');
  // The top platform by interactions is listed first and sorted descending.
  for (let i = 1; i < global.app_cards.length; i++) {
    assert.ok(global.app_cards[i - 1].interactions >= global.app_cards[i].interactions);
  }
  // Each advice line is grounded in that card's numbers.
  for (const c of global.app_cards) {
    assert.ok(c.advice.some((a) => a.includes(String(c.post_count))), `${c.slug}: advice should quote its post count`);
    if (c.peak_time !== 'Not enough data') assert.ok(c.advice.some((a) => a.includes(c.peak_time)), `${c.slug}: advice should quote its peak window`);
    assert.equal(c.advice.some((a) => /20:00–22:00 UTC/.test(a)), c.peak_time === '20:00–22:00 UTC', `${c.slug}: must not copy the global peak window`);
  }
});
