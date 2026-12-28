'use strict';

/**
 * Read-only analytics computed from a world snapshot.
 *
 * Every number returned here is derived from filtered records in the snapshot;
 * nothing is hard-coded, randomly perturbed or written back to a store.
 */

const { rand, clamp, round, iso, pct, pad2, utcDate } = require('./util');

const CHART_COLORS = ['#818cf8', '#a78bfa', '#c084fc', '#22d3ee', '#f472b6'];
const FORECAST_LABELS = ['Now', '3d', '7d', '14d', '21d', '30d', '45d', '60d', '75d', '90d'];
const FORECAST_DAYS = [0, 3, 7, 14, 21, 30, 45, 60, 75, 90];
const TOP_PLATFORMS = 8;
const FEED_LIMIT = 12;
const DAY_MS = 24 * 60 * 60 * 1000;

/* Threat score methodology (documented in README and the in-app About panel):
 *   severity weight: critical 1.00, high 0.75, medium 0.45, low 0.20
 *   status multiplier: open 1.00, investigating 0.90, contained 0.60, resolved 0.35
 *   coordinated multiplier: 1.10 (capped at 1.00 per signal)
 *   false positives are excluded
 *   score = round(100 * mean(weighted signal)) over the scored signals
 *   bands: <15 Low, 15-29 Moderate, 30-49 Elevated, 50-69 High, >=70 Critical
 */
const THREAT_SCORE = {
  severity: { critical: 1.0, high: 0.75, medium: 0.45, low: 0.2 },
  status: { open: 1.0, investigating: 0.9, contained: 0.6, resolved: 0.35, false_positive: 0 },
  coordinatedMultiplier: 1.1,
  bands: [
    [70, 'CRITICAL'],
    [50, 'HIGH'],
    [30, 'ELEVATED'],
    [15, 'MODERATE'],
    [0, 'LOW']
  ]
};

class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details || null;
  }
}

/* ------------------------------ helpers ------------------------------ */

const interactions = (p) => p.likes + p.comments + p.shares;

function sentimentCounts(posts) {
  let positive = 0;
  let neutral = 0;
  let negative = 0;
  for (const p of posts) {
    if (p.sentimentScore > 0.1) positive++;
    else if (p.sentimentScore < -0.1) negative++;
    else neutral++;
  }
  return { positive, neutral, negative };
}

function sentimentLabel(score) {
  if (score > 0.1) return 'positive';
  if (score < -0.1) return 'negative';
  return 'neutral';
}

function groupBy(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const key = keyFn(item);
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(item);
  }
  return map;
}

function sumBy(list, fn) {
  let total = 0;
  for (const item of list) total += Number(fn(item)) || 0;
  return total;
}

function avgBy(list, fn) {
  return list.length ? sumBy(list, fn) / list.length : 0;
}

/** "HH:00–HH:00 UTC" window (2-hour UTC buckets) with the most events. */
function peakWindow(timestampsMs) {
  if (!timestampsMs.length) return null;
  const n = 12;
  const counts = new Array(n).fill(0);
  for (const ms of timestampsMs) {
    const h = new Date(ms).getUTCHours();
    const b = Math.floor(h / 2);
    counts[b] += 1;
  }
  let best = 0;
  for (let b = 1; b < n; b++) {
    if (counts[b] > counts[best]) best = b;
  }
  const start = best * 2;
  return `${pad2(start)}:00–${pad2(start + 2)}:00 UTC`;
}

const MIN_POSTS_FOR_PEAK = 3;
const MIN_THREATS_FOR_PEAK = 5;

function peakWindowFromPosts(posts) {
  // A two-hour "peak" computed from one or two posts is noise, not a pattern.
  if (posts.length < MIN_POSTS_FOR_PEAK) return null;
  return peakWindow(posts.map((p) => p.postedAtMs));
}

function riskLevelFor(score) {
  for (const [min, label] of THREAT_SCORE.bands) {
    if (score >= min) return label;
  }
  return 'LOW';
}

function hasEvidence(t) {
  return typeof t.evidenceHash === 'string' && t.evidenceHash.length >= 32 && Array.isArray(t.indicators) && t.indicators.length > 0;
}

function threatScore(threats) {
  const scored = threats.filter((t) => t.status !== 'false_positive');
  let weighted = 0;
  for (const t of scored) {
    const sev = THREAT_SCORE.severity[t.severity] ?? 0.2;
    const st = THREAT_SCORE.status[t.status] ?? 1;
    const co = t.coordinated ? THREAT_SCORE.coordinatedMultiplier : 1;
    weighted += Math.min(1, sev * st * co);
  }
  const score = scored.length ? clamp(Math.round((weighted / scored.length) * 100), 0, 100) : 0;
  return {
    score,
    risk_level: riskLevelFor(score),
    scored_signals: scored.length
  };
}

function regionOf(world, locationId) {
  const loc = world.locationById.get(locationId);
  return loc ? loc.region : null;
}

function regionOrder(world, region) {
  const idx = world.regions.indexOf(region);
  return idx === -1 ? world.regions.length : idx;
}

/* ------------------------------ validation ------------------------------ */

function resolveScope(world, platformSlug, segmentId) {
  const slug = platformSlug == null || platformSlug === '' ? 'global' : String(platformSlug);
  let platform = null;
  if (slug !== 'global') {
    platform = world.platformBySlug.get(slug) || null;
    if (!platform) {
      throw new ApiError(400, `Unknown platform "${slug}".`, {
        parameter: 'platform',
        allowed: ['global', ...world.platforms.map((p) => p.slug)]
      });
    }
  }
  const segId = segmentId == null || segmentId === '' ? 'all' : String(segmentId);
  const segment = world.segmentsById[segId] || null;
  if (!segment) {
    throw new ApiError(400, `Unknown audience segment "${segId}".`, {
      parameter: 'segment',
      allowed: world.segments.map((s) => s.id)
    });
  }
  return { platform, segment, categorySet: segment.categories ? new Set(segment.categories) : null };
}

function scopeFilter(world, scope) {
  const { platform, categorySet } = scope;
  return {
    post: (p) => (!platform || p.platformId === platform.id) && (!categorySet || categorySet.has(p.category)),
    trend: (t) => (!platform || t.platformId === platform.id) && (!categorySet || categorySet.has(t.category)),
    threat: (t) => (!platform || t.platformId === platform.id) && (!categorySet || categorySet.has(t.category))
  };
}

function isActivePrediction(world, pred) {
  return pred.targetDate != null && pred.targetDate >= world.today;
}

/* ------------------------------ filters ------------------------------ */

function getFilters(world) {
  const platformStats = new Map(world.platforms.map((p) => [p.id, { posts: 0, interactions: 0, threats: 0 }]));
  for (const p of world.posts) {
    const s = platformStats.get(p.platformId);
    if (!s) continue;
    s.posts += 1;
    s.interactions += interactions(p);
  }
  for (const t of world.threats) {
    const s = platformStats.get(t.platformId);
    if (s) s.threats += 1;
  }

  const platforms = world.platforms
    .map((p) => {
      const s = platformStats.get(p.id);
      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        category: p.category,
        brand_color: p.brandColor,
        post_count: s.posts,
        threat_count: s.threats,
        total_volume: s.interactions
      };
    })
    .sort((a, b) => b.post_count - a.post_count || a.name.localeCompare(b.name));

  const locationCountByRegion = new Map();
  for (const l of world.locations) {
    if (!l.region) continue;
    locationCountByRegion.set(l.region, (locationCountByRegion.get(l.region) || 0) + 1);
  }
  const threatCountByRegion = new Map();
  for (const t of world.threats) {
    const region = regionOf(world, t.locationId);
    if (region) threatCountByRegion.set(region, (threatCountByRegion.get(region) || 0) + 1);
  }
  const regions = world.regions
    .filter((r) => locationCountByRegion.has(r))
    .map((region) => ({
      region,
      location_count: locationCountByRegion.get(region) || 0,
      threat_count: threatCountByRegion.get(region) || 0
    }));

  const threatTypeCounts = new Map();
  for (const t of world.threats) threatTypeCounts.set(t.threatType, (threatTypeCounts.get(t.threatType) || 0) + 1);

  return {
    data_mode: 'synthetic-demo',
    derived_at: iso(world.nowMs),
    platforms,
    regions,
    threat_types: world.threatTypes.map((t) => ({
      type: t.type,
      label: t.label,
      count: threatTypeCounts.get(t.type) || 0
    })),
    severities: world.severities.slice(),
    statuses: world.statuses.slice(),
    segments: world.segments.map((s) => ({
      id: s.id,
      label: s.label,
      topics: s.categories ? s.categories.slice() : world.categories.slice()
    }))
  };
}

/* ------------------------------ health ------------------------------ */

function getHealth(world) {
  return {
    status: 'ok',
    mode: 'read-only-deterministic-demo',
    data_source: 'synthetic-demo-seed',
    database: 'in-memory JSON seed (read-only, never mutated)',
    timestamp: iso(world.nowMs),
    counts: world.dbTotals
  };
}

/* ------------------------------ overview ------------------------------ */

function buildPredictionPayload(world, pred, trend) {
  const platform = world.platformById.get(trend.platformId);
  const loc = world.locationById.get(trend.locationId);
  return {
    id: pred.id,
    prediction_type: 'trend_volume_forecast',
    predicted_value: Math.round(pred.predictedVolume),
    confidence: round(pred.confidence, 4),
    direction: pred.direction,
    horizon_days: pred.horizonDays,
    model_version: pred.modelVersion,
    generated_at: iso(pred.createdAtMs),
    target_date: pred.targetDate,
    explanation: pred.rationale,
    trend_name: trend.topic,
    topic: trend.category,
    volume: Math.round(trend.volume),
    growth_percent: pred.growthPercent,
    sentiment_score: round(trend.sentimentScore, 3),
    platform_name: platform ? platform.name : 'Unknown platform',
    platform_slug: platform ? platform.slug : '',
    city: loc ? loc.city : 'Unknown city',
    region: loc && loc.region ? loc.region : 'Unknown region'
  };
}

function predictionRank(pred) {
  // Prefer high-confidence, high-growth forecasts; declining forecasts still
  // rank sensibly when nothing is growing in scope.
  return pred.confidence * (pred.growthPercent + 30);
}

function buildForecastChart(world, platformGroups, activePredByTrend) {
  const labels = FORECAST_LABELS.slice();
  const candidates = [];
  for (const [platformId, list] of platformGroups) {
    const preds = activePredByTrend.filter((p) => p.trend.platformId === platformId);
    const baseline = sumBy(list, interactions);
    if (!preds.length || baseline <= 0) continue;
    const volume = sumBy(preds, (p) => p.trend.volume);
    const weightedGrowth = volume > 0
      ? sumBy(preds, (p) => ((p.pred.predictedVolume - p.trend.volume) / Math.max(1, p.trend.volume)) * p.trend.volume) / volume
      : 0;
    const weightedConfidence = volume > 0
      ? sumBy(preds, (p) => p.pred.confidence * p.trend.volume) / volume
      : avgBy(preds, (p) => p.pred.confidence);
    candidates.push({ platformId, baseline, growth: weightedGrowth, confidence: weightedConfidence });
  }

  candidates.sort((a, b) => b.baseline - a.baseline);
  const datasets = candidates.slice(0, 2).map((c, idx) => {
    const platform = world.platformById.get(c.platformId);
    const effectiveGrowth = c.growth * 0.85;
    const data = FORECAST_DAYS.map((d) => Math.max(0, Math.round(c.baseline * (1 + effectiveGrowth * (d / 90)))));
    return {
      label: platform ? platform.name : c.platformId,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      data,
      baseline: Math.round(c.baseline),
      confidence: Math.round(clamp(c.confidence * 100, 0, 100)),
      direction: c.growth > 0.002 ? 'up' : c.growth < -0.002 ? 'down' : 'stable',
      projected_growth_pct: round(c.growth * 100, 1)
    };
  });

  return { labels, datasets };
}

function getOverview(world, query = {}) {
  const scope = resolveScope(world, query.platform, query.segment);
  const filter = scopeFilter(world, scope);
  const { platform, segment } = scope;

  const scopePosts = world.posts.filter(filter.post);
  const scopeTrends = world.trends.filter(filter.trend);
  const activeTrends = scopeTrends.filter((t) => t.status !== 'expired');
  const activeTrendIds = new Set(activeTrends.map((t) => t.id));
  const activePredByTrend = [];
  for (const pred of world.predictions) {
    if (!isActivePrediction(world, pred) || !activeTrendIds.has(pred.trendId)) continue;
    const trend = world.trendById.get(pred.trendId);
    if (trend) activePredByTrend.push({ pred, trend });
  }

  const postCount = scopePosts.length;
  const totalInteractions = sumBy(scopePosts, interactions);
  const sentiment = sentimentCounts(scopePosts);
  const confidencePct = activePredByTrend.length
    ? round(avgBy(activePredByTrend, (x) => x.pred.confidence) * 100, 1)
    : 0;

  /* ---- popularity chart: platform share (global) or region share (platform) ---- */
  let popularity = [];
  if (!platform) {
    const byPlatform = groupBy(scopePosts, (p) => p.platformId);
    const rows = [...byPlatform.entries()].map(([platformId, list]) => {
      const p = world.platformById.get(platformId);
      return {
        slug: p ? p.slug : null,
        label: p ? p.name : platformId,
        post_count: list.length,
        volume: sumBy(list, interactions)
      };
    });
    rows.sort((a, b) => b.post_count - a.post_count || a.label.localeCompare(b.label));
    const top = rows.slice(0, TOP_PLATFORMS);
    const rest = rows.slice(TOP_PLATFORMS);
    if (rest.length) {
      top.push({
        slug: null,
        label: `Other (${rest.length} platforms)`,
        post_count: sumBy(rest, (r) => r.post_count),
        volume: sumBy(rest, (r) => r.volume)
      });
    }
    popularity = top;
  } else {
    const byRegion = groupBy(scopePosts, (p) => {
      const loc = world.locationById.get(p.locationId);
      return loc && loc.region ? loc.region : 'Unclassified';
    });
    popularity = [...byRegion.entries()]
      .map(([region, list]) => ({
        region,
        label: region,
        post_count: list.length,
        volume: sumBy(list, interactions)
      }))
      .sort((a, b) => b.post_count - a.post_count || regionOrder(world, a.region) - regionOrder(world, b.region));
  }

  /* ---- category chart ---- */
  const growthByCategory = new Map();
  for (const [category, list] of groupBy(activeTrends, (t) => t.category)) {
    const w = sumBy(list, (t) => Math.max(0, t.volume));
    growthByCategory.set(category, w > 0 ? round(sumBy(list, (t) => t.growthRate * Math.max(0, t.volume)) / w, 1) : 0);
  }
  const categoryGroups = groupBy(scopePosts, (p) => p.category);
  const categoryRows = [...categoryGroups.entries()]
    .map(([label, list]) => ({
      label,
      post_count: list.length,
      volume: sumBy(list, interactions),
      sentiment: sentimentCounts(list),
      avg_growth: growthByCategory.has(label) ? growthByCategory.get(label) : 0
    }))
    .sort((a, b) => b.post_count - a.post_count || a.label.localeCompare(b.label));

  /* ---- compare chart: likes + shares vs comments for the top categories ---- */
  const compareChart = categoryRows.slice(0, TOP_PLATFORMS).map((row) => {
    const list = categoryGroups.get(row.label) || [];
    return {
      label: row.label,
      amplification: sumBy(list, (p) => p.likes + p.shares),
      conversations: sumBy(list, (p) => p.comments),
      post_count: list.length
    };
  });

  /* ---- sampled post: deterministic pick among the five newest published posts ---- */
  let sampledPost = null;
  const published = scopePosts.filter((p) => p.moderation === 'published');
  if (published.length) {
    const recent = published
      .slice()
      .sort((a, b) => b.postedAtMs - a.postedAtMs || a.id.localeCompare(b.id))
      .slice(0, 5);
    const pickKey = `sampled:${platform ? platform.slug : 'global'}:${segment.id}:${world.today}`;
    const chosen = recent[Math.min(recent.length - 1, Math.floor(rand(pickKey, 0) * recent.length))];
    const pPlatform = world.platformById.get(chosen.platformId);
    const pLoc = world.locationById.get(chosen.locationId);
    sampledPost = {
      id: chosen.id,
      author_name: chosen.authorName,
      author_handle: chosen.authorHandle,
      text: chosen.text,
      sentiment: sentimentLabel(chosen.sentimentScore),
      likes: chosen.likes,
      comments: chosen.comments,
      shares: chosen.shares,
      published_at: iso(chosen.postedAtMs),
      created_at: iso(chosen.createdAtMs),
      platform_name: pPlatform ? pPlatform.name : 'Unknown platform',
      city: pLoc ? pLoc.city : 'Unknown city',
      region: pLoc && pLoc.region ? pLoc.region : 'Unknown region'
    };
  }

  /* ---- predictions ---- */
  const rankedPreds = activePredByTrend
    .slice()
    .sort((a, b) => predictionRank(b.pred) - predictionRank(a.pred) || b.pred.confidence - a.pred.confidence || a.pred.id.localeCompare(b.pred.id));
  // In the worldwide view show at most one forecast per platform in the three
  // headline tiles so the cards compare different platforms. A focused
  // platform view shows its own top three forecasts.
  let picked = rankedPreds;
  if (!platform) {
    const seenPlatforms = new Set();
    picked = [];
    for (const x of rankedPreds) {
      if (picked.length >= 3) break;
      if (seenPlatforms.has(x.trend.platformId)) continue;
      seenPlatforms.add(x.trend.platformId);
      picked.push(x);
    }
  } else {
    picked = rankedPreds.slice(0, 3);
  }
  const predictions = picked.map((x) => buildPredictionPayload(world, x.pred, x.trend));

  /* ---- peak window for current filter ---- */
  const currentPeakWindow = peakWindowFromPosts(scopePosts);

  /* ---- app cards ---- */
  const platformGroupsAll = groupBy(scopePosts, (p) => p.platformId);
  const activeTrendsByPlatform = groupBy(activeTrends, (t) => t.platformId);

  function cardFor(platformObj) {
    const pPosts = platformGroupsAll.get(platformObj.id) || [];
    const pTrends = activeTrendsByPlatform.get(platformObj.id) || [];
    const pInteractions = sumBy(pPosts, interactions);
    const peak = peakWindowFromPosts(pPosts);

    const catGroups = groupBy(pPosts, (p) => p.category);
    const topCat = [...catGroups.entries()]
      .map(([category, list]) => ({ category, posts: list.length, interactions: sumBy(list, interactions) }))
      .sort((a, b) => b.posts - a.posts || b.interactions - a.interactions || a.category.localeCompare(b.category))[0] || null;

    const topTrend = pTrends.slice().sort((a, b) => b.volume - a.volume || b.momentum - a.momentum || a.id.localeCompare(b.id))[0] || null;
    const boomTrend = pTrends.slice().sort((a, b) => b.growthRate - a.growthRate || b.volume - a.volume || a.id.localeCompare(b.id))[0] || null;

    const sent = sentimentCounts(pPosts);
    const advice = [];
    if (!pPosts.length && !pTrends.length) {
      advice.push(`No posts or active trends match the “${segment.label}” audience for ${platformObj.name}.`);
    } else {
      if (topCat) {
        const share = pInteractions > 0 ? pct(topCat.interactions, pInteractions) : 0;
        advice.push(`${topCat.category} leads activity here with ${topCat.posts} post${topCat.posts === 1 ? '' : 's'} and ${share}% of post interactions.`);
      } else {
        advice.push(`No posts match the “${segment.label}” audience on ${platformObj.name} yet.`);
      }
      advice.push(peak
        ? `Busiest window is ${peak} — schedule posts and community replies around it.`
        : 'Not enough posts to establish a peak activity window.');
      if (pPosts.length) {
        const mainSentiment = sent.positive >= sent.negative && sent.positive >= sent.neutral
          ? 'positive'
          : sent.negative > sent.positive && sent.negative >= sent.neutral ? 'negative' : 'mixed-to-neutral';
        const postWord = pPosts.length === 1 ? 'post' : 'posts';
        advice.push(`Sentiment across ${pPosts.length} ${postWord} is ${mainSentiment} (${sent.positive} positive · ${sent.neutral} neutral · ${sent.negative} negative).`);
      }
      if (boomTrend && boomTrend.growthRate > 0) {
        advice.push(`Fastest-rising topic: ${boomTrend.topic} (${boomTrend.growthRate >= 0 ? '+' : ''}${round(boomTrend.growthRate, 1)}% trend growth).`);
      }
    }

    return {
      slug: platformObj.slug,
      name: platformObj.name,
      icon: platformObj.icon,
      category: platformObj.category.replace(/_/g, ' '),
      post_count: pPosts.length,
      peak_time: peak || 'Not enough data',
      top_topic: topTrend ? topTrend.topic : 'No active trend',
      booming_trend: boomTrend ? boomTrend.topic : 'No active trend',
      top_growth: boomTrend ? round(boomTrend.growthRate, 1) : 0,
      interactions: pInteractions,
      trend_volume: Math.round(sumBy(pTrends, (t) => t.volume)),
      advice
    };
  }

  let appCards;
  if (platform) {
    appCards = [cardFor(platform)];
  } else {
    const platformIds = new Set([...platformGroupsAll.keys(), ...activeTrendsByPlatform.keys()]);
    const platformObjs = [...platformIds]
      .map((id) => world.platformById.get(id))
      .filter(Boolean)
      .filter((p) => (platformGroupsAll.get(p.id) || []).length > 0);
    platformObjs.sort((a, b) => {
      const ai = sumBy(platformGroupsAll.get(a.id) || [], interactions);
      const bi = sumBy(platformGroupsAll.get(b.id) || [], interactions);
      return bi - ai || (platformGroupsAll.get(b.id) || []).length - (platformGroupsAll.get(a.id) || []).length || a.name.localeCompare(b.name);
    });
    appCards = platformObjs.slice(0, TOP_PLATFORMS).map(cardFor);
  }

  /* ---- forecast chart: top platforms by interactions that have active predictions ---- */
  const forecastChart = buildForecastChart(world, platformGroupsAll, activePredByTrend);

  return {
    generated_at: iso(world.nowMs),
    data_mode: 'synthetic-demo',
    db_totals: world.dbTotals,
    scope: platform ? platform.slug : 'global',
    scope_label: platform ? platform.name : 'Worldwide',
    segment: segment.id,
    segment_label: segment.label,
    kpis: {
      post_count: postCount,
      total_interactions: totalInteractions,
      trend_count: activeTrends.length,
      total_volume: Math.round(sumBy(activeTrends, (t) => t.volume)),
      confidence_pct: confidencePct,
      forecast_count: activePredByTrend.length,
      sentiment
    },
    popularity_chart: popularity,
    category_chart: categoryRows,
    compare_chart: compareChart,
    sampled_post: sampledPost,
    predictions,
    peak_window: currentPeakWindow,
    app_cards: appCards,
    forecast_chart: forecastChart
  };
}

/* ------------------------------ threats ------------------------------ */

function prioritySignal(t, world, includeDescription) {
  const platform = world.platformById.get(t.platformId);
  const loc = world.locationById.get(t.locationId);
  const base = {
    id: t.id,
    title: t.title,
    type: t.threatType,
    type_label: world.threatLabels[t.threatType] || t.threatType,
    severity: t.severity,
    status: t.status,
    confidence: round(t.confidence, 4),
    detected_at: iso(t.detectedAtMs),
    evidence_hash: t.evidenceHash,
    evidence_verified: hasEvidence(t),
    platform_name: platform ? platform.name : 'Unknown platform',
    platform_slug: platform ? platform.slug : '',
    city: loc ? loc.city : 'Unknown city',
    region: loc && loc.region ? loc.region : 'Unknown region'
  };
  if (includeDescription) {
    base.description = t.description;
    base.source = t.source;
    base.coordinated = t.coordinated;
    base.actor_handle = t.actorHandle;
    base.risk_score = t.riskScore;
    base.resolved_at = t.resolvedAtMs == null ? null : iso(t.resolvedAtMs);
  }
  return base;
}

function sortThreatsByPriority(world, threats) {
  const rank = world.severityRank;
  return threats.slice().sort((a, b) =>
    (rank[b.severity] || 0) - (rank[a.severity] || 0) ||
    b.detectedAtMs - a.detectedAtMs ||
    b.riskScore - a.riskScore ||
    a.id.localeCompare(b.id)
  );
}

function buildCyberLayer(world, threats) {
  const total = threats.length;
  const nonFalse = threats.filter((t) => t.status !== 'false_positive');
  const verified = threats.filter(hasEvidence).length;
  const scoreInfo = threatScore(threats);
  return {
    high_risk_clusters: threats.filter((t) => t.coordinated && (t.severity === 'critical' || t.severity === 'high') && (t.status === 'open' || t.status === 'investigating')).length,
    phishing_signals: nonFalse.filter((t) => t.threatType === 'phishing').length,
    bot_coordination: nonFalse.filter((t) => t.threatType === 'botnets').length,
    evidence_integrity_pct: round(pct(verified, total), 1),
    evidence_verified_count: verified,
    threat_score: scoreInfo.score,
    risk_level: scoreInfo.risk_level,
    scored_signals: scoreInfo.scored_signals,
    priority_signals: sortThreatsByPriority(world, threats).slice(0, 4).map((t) => prioritySignal(t, world, false))
  };
}

function getSummary(world, query = {}) {
  const scope = resolveScope(world, query.platform, query.segment);
  const filter = scopeFilter(world, scope);
  const { platform, segment } = scope;

  const scopePosts = world.posts.filter(filter.post);
  const scopeTrends = world.trends.filter(filter.trend);
  const activeTrends = scopeTrends.filter((t) => t.status !== 'expired');
  const activeTrendIds = new Set(activeTrends.map((t) => t.id));
  const activePreds = world.predictions.filter((p) => isActivePrediction(world, p) && activeTrendIds.has(p.trendId));
  const threats = world.threats.filter(filter.threat);

  const totalInteractions = sumBy(scopePosts, interactions);
  const sentiment = sentimentCounts(scopePosts);
  const cyber = buildCyberLayer(world, threats);

  const platformGroups = groupBy(scopePosts, (p) => p.platformId);
  const platformDistribution = [...platformGroups.entries()]
    .map(([platformId, list]) => {
      const p = world.platformById.get(platformId);
      return {
        slug: p ? p.slug : platformId,
        name: p ? p.name : platformId,
        brand_color: p ? p.brandColor : '#818cf8',
        category: p ? p.category : 'unknown',
        posts: list.length,
        interactions: sumBy(list, interactions)
      };
    })
    .sort((a, b) => b.posts - a.posts || a.name.localeCompare(b.name));

  const threatCountByLocation = new Map();
  for (const t of threats) threatCountByLocation.set(t.locationId, (threatCountByLocation.get(t.locationId) || 0) + 1);
  const postCountByLocation = new Map();
  for (const p of scopePosts) postCountByLocation.set(p.locationId, (postCountByLocation.get(p.locationId) || 0) + 1);
  const locationIds = new Set([...threatCountByLocation.keys(), ...postCountByLocation.keys()]);
  const locationHotspots = [...locationIds]
    .map((locationId) => {
      const loc = world.locationById.get(locationId);
      return {
        region: loc && loc.region ? loc.region : 'Unknown',
        city: loc ? loc.city : 'Unknown',
        country_name: loc ? loc.country : 'Unknown',
        threat_count: threatCountByLocation.get(locationId) || 0,
        post_count: postCountByLocation.get(locationId) || 0
      };
    })
    .sort((a, b) => b.threat_count - a.threat_count || b.post_count - a.post_count || a.city.localeCompare(b.city))
    .slice(0, 8);

  return {
    generated_at: iso(world.nowMs),
    data_mode: 'synthetic-demo',
    db_totals: world.dbTotals,
    scope: platform ? platform.slug : 'global',
    scope_label: platform ? platform.name : 'Worldwide',
    segment: segment.id,
    segment_label: segment.label,
    kpis: {
      total_posts: scopePosts.length,
      total_interactions: totalInteractions,
      active_trends: activeTrends.length,
      total_volume: Math.round(sumBy(activeTrends, (t) => t.volume)),
      avg_confidence_pct: activePreds.length ? round(avgBy(activePreds, (p) => p.confidence) * 100, 1) : 0,
      total_threats: threats.length,
      active_threats: threats.filter((t) => t.status === 'open' || t.status === 'investigating').length
    },
    sentiment_breakdown: sentiment,
    platform_distribution: platformDistribution,
    location_hotspots: locationHotspots,
    cyber_layer: cyber
  };
}

/* ------------------------------ threat analytics ------------------------------ */

function resolveThreatFilters(world, platformSlug, type) {
  const slug = platformSlug == null || platformSlug === '' ? 'all' : String(platformSlug);
  let platform = null;
  if (slug !== 'all') {
    platform = world.platformBySlug.get(slug) || null;
    if (!platform) {
      throw new ApiError(400, `Unknown platform "${slug}".`, {
        parameter: 'platform',
        allowed: ['all', ...world.platforms.map((p) => p.slug)]
      });
    }
  }
  const typeId = type == null || type === '' ? 'all' : String(type);
  if (typeId !== 'all' && !world.threatTypeByType.has(typeId)) {
    throw new ApiError(400, `Unknown threat type "${typeId}".`, {
      parameter: 'type',
      allowed: ['all', ...world.threatTypes.map((t) => t.type)]
    });
  }
  return { platform, type: typeId };
}

function getThreats(world, query = {}) {
  const { platform, type } = resolveThreatFilters(world, query.platform, query.type);
  const filtered = world.threats.filter((t) =>
    (!platform || t.platformId === platform.id) && (type === 'all' || t.threatType === type)
  );
  const total = filtered.length;

  const recentWindowStart = world.nowMs - 30 * DAY_MS;
  const priorWindowStart = world.nowMs - 60 * DAY_MS;
  let recent = 0;
  let prior = 0;
  for (const t of filtered) {
    if (t.detectedAtMs >= recentWindowStart && t.detectedAtMs <= world.nowMs) recent++;
    else if (t.detectedAtMs >= priorWindowStart && t.detectedAtMs < recentWindowStart) prior++;
  }
  const deltaPct = prior > 0 ? round(((recent - prior) / prior) * 100, 1) : null;

  const verified = filtered.filter(hasEvidence).length;
  const highSev = (t) => t.severity === 'critical' || t.severity === 'high';

  /* category bars */
  const byType = groupBy(filtered, (t) => t.threatType);
  const maxTypeCount = Math.max(0, ...[...byType.values()].map((l) => l.length));
  const categoryBars = [...byType.entries()]
    .map(([typeId, list]) => ({
      type: typeId,
      count: list.length,
      avg_conf: round(avgBy(list, (t) => t.confidence) * 100, 1),
      high_count: list.filter(highSev).length,
      label: world.threatLabels[typeId] || typeId,
      percent: round(pct(list.length, total), 1),
      intensity: maxTypeCount > 0 ? Math.round((list.length / maxTypeCount) * 100) : 0
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  /* region bars */
  const byRegion = groupBy(filtered, (t) => regionOf(world, t.locationId) || 'Unclassified');
  const maxRegionCount = Math.max(0, ...[...byRegion.values()].map((l) => l.length));
  const regionBars = [...byRegion.entries()]
    .map(([region, list]) => ({
      region,
      count: list.length,
      high_count: list.filter(highSev).length,
      percent: round(pct(list.length, total), 1),
      intensity: maxRegionCount > 0 ? Math.round((list.length / maxRegionCount) * 100) : 0
    }))
    .sort((a, b) => b.count - a.count || regionOrder(world, a.region) - regionOrder(world, b.region));

  /* app bars */
  const byPlatform = groupBy(filtered, (t) => t.platformId);
  const maxAppCount = Math.max(0, ...[...byPlatform.values()].map((l) => l.length));
  const appBars = [...byPlatform.entries()]
    .map(([platformId, list]) => {
      const p = world.platformById.get(platformId);
      return {
        slug: p ? p.slug : platformId,
        name: p ? p.name : platformId,
        brand_color: p ? p.brandColor : '#818cf8',
        count: list.length,
        high_count: list.filter(highSev).length,
        intensity: maxAppCount > 0 ? Math.round((list.length / maxAppCount) * 100) : 0
      };
    })
    .sort((a, b) => b.count - a.count || b.high_count - a.high_count || a.name.localeCompare(b.name))
    .slice(0, TOP_PLATFORMS);

  /* monitoring */
  const highestType = categoryBars[0] || null;

  const recentByType = new Map();
  const priorByType = new Map();
  for (const t of filtered) {
    if (t.detectedAtMs >= recentWindowStart && t.detectedAtMs <= world.nowMs) {
      recentByType.set(t.threatType, (recentByType.get(t.threatType) || 0) + 1);
    } else if (t.detectedAtMs >= priorWindowStart && t.detectedAtMs < recentWindowStart) {
      priorByType.set(t.threatType, (priorByType.get(t.threatType) || 0) + 1);
    }
  }
  let escalating = null;
  for (const tt of world.threatTypes) {
    const r = recentByType.get(tt.type) || 0;
    const p = priorByType.get(tt.type) || 0;
    const change = r - p;
    if (change <= 0) continue;
    if (!escalating || change > escalating.change || (change === escalating.change && r > escalating.recent)) {
      escalating = { type: tt.type, label: tt.label, recent: r, prior: p, change };
    }
  }

  const priorityFeed = sortThreatsByPriority(world, filtered)
    .slice(0, FEED_LIMIT)
    .map((t) => prioritySignal(t, world, true));

  return {
    generated_at: iso(world.nowMs),
    data_mode: 'synthetic-demo',
    db_totals: world.dbTotals,
    filters: {
      platform: platform ? platform.slug : 'all',
      type
    },
    kpis: {
      overall_threats: total,
      critical_threats: filtered.filter(highSev).length,
      coordinated_clusters: filtered.filter((t) => t.coordinated && t.status !== 'false_positive').length,
      evidence_verified_pct: round(pct(verified, total), 1),
      delta_pct: deltaPct,
      delta_window_days: 30,
      delta_counts: { recent, prior }
    },
    monitoring: {
      peak_threat_time: total >= MIN_THREATS_FOR_PEAK ? peakWindow(filtered.map((t) => t.detectedAtMs)) : null,
      // The card that displays the top threat category needs that category's
      // own peak window, not the peak of the whole unfiltered-by-type mix.
      peak_top_category_time: highestType && highestType.count >= MIN_THREATS_FOR_PEAK
        ? peakWindow((byType.get(highestType.type) || []).map((t) => t.detectedAtMs))
        : null,
      highest_threat: highestType ? highestType.label : null,
      highest_threat_count: highestType ? highestType.count : 0,
      escalating_vector: escalating ? escalating.label : null,
      escalating_vector_detail: escalating
        ? {
            type: escalating.type,
            label: escalating.label,
            recent: escalating.recent,
            prior: escalating.prior,
            delta_pct: escalating.prior > 0 ? round(((escalating.recent - escalating.prior) / escalating.prior) * 100, 1) : null
          }
        : null
    },
    category_bars: categoryBars,
    region_bars: regionBars,
    app_bars: appBars,
    priority_feed: priorityFeed,
    score_methodology: 'Severity/status-weighted mean of non-false-positive signals; see About this data.'
  };
}

/* ------------------------------ neutral state ------------------------------ */

function getNeutralState() {
  return {
    persisted: false,
    view: 'overview',
    platform: 'global',
    segment: 'all',
    threat_app: 'all',
    threat_category: 'all',
    note: 'No server-side preferences are stored. View and filter choices stay in this browser (localStorage).'
  };
}

module.exports = {
  ApiError,
  getFilters,
  getHealth,
  getOverview,
  getSummary,
  getThreats,
  getNeutralState,
  // exported for tests / reuse
  helper: { interactions, sentimentCounts, peakWindow, threatScore, hasEvidence, riskLevelFor, THREAT_SCORE }
};
