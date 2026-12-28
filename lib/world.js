'use strict';

/**
 * Deterministic, read-only "world" for the Social Sync demo.
 *
 * - The synthetic seed pack is re-anchored to the engine start time so its
 *   latest record is a couple of minutes old when the server boots.
 * - A deterministic simulator then adds a small number of synthetic posts and
 *   threat signals on fixed time buckets (one post per 15-minute bucket in
 *   ~72% of buckets, one threat per 4-hour bucket in ~40% of buckets).
 * - Everything is a pure function of (anchor time, requested time). Reads never
 *   write anything: there is no database mutation and no shared state.
 */

const crypto = require('crypto');
const { loadSeed, THREAT_TYPES } = require('./seed');
const { rand, clamp, round, utcDate } = require('./util');

const POST_BUCKET_MS = 15 * 60 * 1000;
const THREAT_BUCKET_MS = 4 * 60 * 60 * 1000;
const SEED_END_MS = Date.parse('2026-12-04T09:44:47Z');
const FRESH_LAG_MS = 120 * 1000;
const SIM_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

const SIM_POST_RATE = 0.72;
const SIM_THREAT_RATE = 0.4;

const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* Content pools for simulated events                                  */
/* ------------------------------------------------------------------ */

const POST_TEMPLATES = {
  positive: [
    'Just tried {topic} for the first time and it genuinely exceeded the hype. {hashtag}',
    '{hashtag} is the most useful thing I have picked up this month — {topic} keeps getting better.',
    'Small update on {topic} landed today and the response has been brilliant. {hashtag}',
    'Spent the morning reading about {topic} and honestly? Optimistic. {hashtag}',
    'The conversation around {topic} is finally getting practical. More of this. {hashtag}'
  ],
  neutral: [
    'Reading up on {topic} before deciding where I stand. {hashtag}',
    'Anyone else following the {topic} conversation today? {hashtag}',
    'Quick question for the timeline: how is everyone using {topic} day to day? {hashtag}',
    'Trying to keep up with {topic} this week. What is worth reading? {hashtag}',
    'Writing down a few notes on {topic} while it is still early. {hashtag}'
  ],
  negative: [
    'Still not convinced by {topic}. Lots of noise, not much evidence. {hashtag}',
    'Tried {topic} again and hit the same problems as before. {hashtag}',
    'Every week there is a new take on {topic} and every week it is more hype than substance. {hashtag}',
    'The rollout around {topic} feels rushed. People are right to ask questions. {hashtag}',
    'Not sure who {topic} is actually for. The feedback I keep seeing is mixed. {hashtag}'
  ]
};
const TONE_SPLIT = [0.46, 0.78]; // < 0.46 positive, < 0.78 neutral, else negative

const THREAT_DESCRIPTIONS = {
  phishing: (p, c) => `Credential-harvesting landing page spoofing ${p} login, distributed in ${c}.`,
  scams: (p, c) => `Payment or financial lure using guaranteed-return language and off-platform redirects, traced to ${c}.`,
  botnets: (p, c) => `Coordinated engagement burst from linked accounts with identical captions and timing in ${c}.`,
  disinformation: (p, c) => `Unverified breaking-news narrative with cross-platform copy-paste and manipulated media, seeded in ${c}.`,
  malware: (p, c) => `Malicious installer or profile lure hosted on a lookalike domain; payload matches a test signature, observed in ${c}.`,
  radicalization: (p, c) => `Recruitment funnel moving users from public posts into closed channels with us-versus-them framing, linked to ${c}.`
};

const KEYWORDS = ['verify your account', 'guaranteed returns', 'join private channel', 'seed phrase', 'free giveaway', 'act now'];
const HASHTAGS = ['#freemod', '#cryptogiveaway', '#joinus', '#leaked', '#viral'];
const ACCOUNT_PREFIXES = ['promo', 'rewards', 'official', 'support', 'security', 'news'];
const SEED_SOURCES = ['nlp-classifier', 'analyst-report', 'graph-cluster', 'partner-feed', 'url-reputation', 'user-report'];

const CATEGORY_KEYWORDS = [
  [/\b(crypto|bitcoin|ethereum|token|memecoin|giveaway|airdrop|staking|wallet)\b/i, 'Crypto'],
  [/\b(verify|locked|password|phishing|breach|malware|exploit|security)\b/i, 'Cybersecurity'],
  [/\b(glp-1|health|vaccine|mental health|wellness)\b/i, 'Health'],
  [/\b(ai|assistant|llm|model|chip|robot)\b/i, 'Technology'],
  [/\b(election|vote|policy|government|senate)\b/i, 'Politics'],
  [/\b(climate|heatwave|renewable|emissions|biodiversity)\b/i, 'Environment'],
  [/\b(price|discount|shipping|sale|brand|retail|packaging)\b/i, 'Business']
];

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function weightedCumulative(items, weightFn) {
  let total = 0;
  const cum = [];
  for (const item of items) {
    total += Math.max(0, weightFn(item));
    cum.push(total);
  }
  return { cum, total };
}

function weightedPick(table, r) {
  if (!table.total) return null;
  const target = r * table.total;
  for (let i = 0; i < table.cum.length; i++) {
    if (target < table.cum[i]) return i;
  }
  return table.cum.length - 1;
}

function hashCode(key) {
  return crypto.createHash('sha256').update('social-sync-sim:' + key).digest('hex');
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

function createWorldEngine(options = {}) {
  const seed = options.seed || loadSeed();
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;

  // Anchor is fixed when the engine is created. Tests can inject it.
  let anchorMs = Number.isFinite(options.anchorMs) ? options.anchorMs : Math.floor(clock() / 1000) * 1000;

  const categoryPool = [];
  for (const t of seed.trends) categoryPool.push(t.category);

  // ----- fixed pools derived from the seed pack -----
  const seedPostsByPlatform = new Map();
  for (const p of seed.posts) seedPostsByPlatform.set(p.platformId, (seedPostsByPlatform.get(p.platformId) || 0) + 1);
  const platformTable = weightedCumulative(seed.platforms, (p) => 1 + (seedPostsByPlatform.get(p.id) || 0));

  const seedPostsByLocation = new Map();
  for (const p of seed.posts) seedPostsByLocation.set(p.locationId, (seedPostsByLocation.get(p.locationId) || 0) + 1);
  const locationTable = weightedCumulative(seed.locations, (l) => 1 + (seedPostsByLocation.get(l.id) || 0));

  const trendsByPlatform = new Map();
  const trendsByCategory = new Map();
  for (const t of seed.trends) {
    if (!trendsByPlatform.has(t.platformId)) trendsByPlatform.set(t.platformId, []);
    trendsByPlatform.get(t.platformId).push(t);
    if (!trendsByCategory.has(t.category)) trendsByCategory.set(t.category, []);
    trendsByCategory.get(t.category).push(t);
  }
  const trendsByPlatformCategory = new Map();
  for (const t of seed.trends) {
    const k = t.platformId + '|' + t.category;
    if (!trendsByPlatformCategory.has(k)) trendsByPlatformCategory.set(k, []);
    trendsByPlatformCategory.get(k).push(t);
  }

  const authorPool = [];
  const authorSeen = new Set();
  for (const p of seed.posts) {
    if (!authorSeen.has(p.authorHandle)) {
      authorSeen.add(p.authorHandle);
      authorPool.push({ name: p.authorName, handle: p.authorHandle });
    }
  }

  // Average seed engagement per platform, used to give simulated posts a
  // plausible engagement scale for that platform.
  const likeSums = new Map();
  for (const p of seed.posts) {
    const cur = likeSums.get(p.platformId) || { sum: 0, n: 0 };
    cur.sum += p.likes;
    cur.n += 1;
    likeSums.set(p.platformId, cur);
  }
  const avgLikesByPlatform = new Map();
  for (const [id, v] of likeSums) avgLikesByPlatform.set(id, clamp(v.n ? v.sum / v.n : 80, 30, 4000));

  // Hashtag -> category lookup (from trend hashtags and category names).
  const tagToCategory = new Map();
  for (const t of seed.trends) {
    if (t.hashtag) tagToCategory.set(t.hashtag.toLowerCase(), t.category);
    tagToCategory.set('#' + t.category.toLowerCase().replace(/\s+/g, ''), t.category);
  }

  // ----- base (seed) records, re-anchored -----
  const latestSeedMs = Math.max(
    ...seed.posts.map((p) => p.postedAtMs),
    ...seed.threats.map((t) => t.detectedAtMs)
  );
  const seedEndMs = Math.max(SEED_END_MS, latestSeedMs);
  const originMs = anchorMs - FRESH_LAG_MS;
  const shiftMs = originMs - seedEndMs;

  function sh(ms) {
    return ms == null ? null : ms + shiftMs;
  }

  function shiftDateStr(dateStr) {
    if (!dateStr) return null;
    const ms = Date.parse(dateStr + 'T00:00:00Z');
    if (Number.isNaN(ms)) return null;
    return utcDate(ms + shiftMs);
  }

  // Resolve a category + topic for seed posts that are not linked to a trend.
  function resolvePostCategory(p) {
    if (p.category) return p.category;
    const tags = p.text.match(/#[\p{L}\p{N}_]+/gu) || [];
    for (const tag of tags) {
      const cat = tagToCategory.get(tag.toLowerCase());
      if (cat) return cat;
    }
    for (const [re, cat] of CATEGORY_KEYWORDS) {
      if (re.test(p.text) && seed.topicsByCategory.has(cat)) return cat;
    }
    const idx = Math.floor(rand('post-cat:' + p.id, 0) * categoryPool.length);
    return categoryPool[Math.min(categoryPool.length - 1, idx)];
  }

  function topicFor(category, key) {
    const list = seed.topicsByCategory.get(category) || seed.topicsByCategory.get(categoryPool[0]);
    const idx = Math.floor(rand('post-topic:' + key, 0) * list.length);
    return list[Math.min(list.length - 1, idx)].topic;
  }

  const platformOrder = new Map(seed.platforms.map((p, i) => [p.id, i]));

  const basePosts = seed.posts.map((p) => {
    const category = resolvePostCategory(p);
    return {
      id: p.id,
      platformId: p.platformId,
      locationId: p.locationId,
      trendId: p.trendId,
      category,
      topic: p.topic || topicFor(category, p.id),
      authorName: p.authorName,
      authorHandle: p.authorHandle,
      text: p.text,
      language: p.language,
      mediaType: p.mediaType,
      permalink: p.permalink,
      sentimentScore: p.sentimentScore,
      likes: p.likes,
      comments: p.comments,
      shares: p.shares,
      views: p.views,
      isVerified: p.isVerified,
      isSponsored: p.isSponsored,
      moderation: p.moderation,
      postedAtMs: sh(p.postedAtMs),
      createdAtMs: sh(p.createdAtMs),
      simulated: false
    };
  });
  const basePostById = new Map(basePosts.map((p) => [p.id, p]));

  const baseThreats = seed.threats.map((t) => {
    const linked = t.postId ? basePostById.get(t.postId) : null;
    const category = linked ? linked.category : categoryPool[Math.floor(rand('threat-cat:' + t.id, 0) * categoryPool.length)];
    return {
      id: t.id,
      postId: t.postId,
      platformId: t.platformId,
      locationId: t.locationId,
      threatType: t.threatType,
      severity: t.severity,
      status: t.status,
      title: t.title,
      description: t.description,
      riskScore: t.riskScore,
      confidence: t.confidence,
      coordinated: t.coordinated,
      actorHandle: t.actorHandle,
      source: t.source,
      indicators: t.indicators,
      evidenceHash: t.evidenceHash,
      detectedAtMs: sh(t.detectedAtMs),
      resolvedAtMs: sh(t.resolvedAtMs),
      createdAtMs: sh(t.createdAtMs),
      category,
      topic: linked ? linked.topic : topicFor(category, t.id),
      simulated: false
    };
  });

  const baseTrends = seed.trends.map((t, i) => ({
    ...t,
    index: i,
    startsAtMs: sh(t.startsAtMs),
    endsAtMs: sh(t.endsAtMs),
    createdAtMs: sh(t.createdAtMs)
  }));
  const baseTrendById = new Map(baseTrends.map((t) => [t.id, t]));

  const basePredictions = seed.predictions.map((p) => {
    const trend = baseTrendById.get(p.trendId);
    const growthPercent = trend && trend.volume > 0
      ? round(((p.predictedVolume - trend.volume) / trend.volume) * 100, 1)
      : 0;
    return {
      ...p,
      growthPercent,
      targetDate: shiftDateStr(p.predictedFor),
      createdAtMs: sh(p.createdAtMs)
    };
  });

  /* ---------------- simulated event factories ---------------- */

  function makeSimPost(bucketIndex, bucketStart) {
    const key = 'post:' + bucketIndex;
    const r = (i) => rand(key, i);

    const pIdx = weightedPick(platformTable, r(1));
    const platform = seed.platforms[pIdx];
    const platformTrends = trendsByPlatform.get(platform.id) || [];
    const trend = platformTrends.length
      ? platformTrends[Math.min(platformTrends.length - 1, Math.floor(r(2) * platformTrends.length))]
      : seed.trends[Math.min(seed.trends.length - 1, Math.floor(r(2) * seed.trends.length))];

    const locationId = r(3) < 0.55 ? trend.locationId : seed.locations[weightedPick(locationTable, r(4))].id;
    const author = authorPool[Math.min(authorPool.length - 1, Math.floor(r(5) * authorPool.length))];

    const toneR = r(6);
    const tone = toneR < TONE_SPLIT[0] ? 'positive' : toneR < TONE_SPLIT[1] ? 'neutral' : 'negative';
    const templates = POST_TEMPLATES[tone];
    const template = templates[Math.min(templates.length - 1, Math.floor(r(7) * templates.length))];
    const text = template.replace('{topic}', trend.topic).replace('{hashtag}', trend.hashtag || '#' + trend.category);

    const sentimentScore = tone === 'positive'
      ? round(0.35 + r(8) * 0.55, 2)
      : tone === 'negative'
        ? round(-0.35 - r(8) * 0.55, 2)
        : round(-0.12 + r(8) * 0.3, 2);

    const avgLikes = avgLikesByPlatform.get(platform.id) || 80;
    const likes = Math.round(avgLikes * (0.3 + 1.7 * r(9) * r(9)));
    const comments = Math.round(likes * (0.04 + 0.12 * r(10)));
    const shares = Math.round(likes * (0.02 + 0.09 * r(11)));
    const views = Math.round((likes * 14 + 150) * (0.6 + r(12)));

    const modR = r(13);
    const moderation = modR < 0.92 ? 'published' : modR < 0.98 ? 'flagged' : 'removed';

    const postedAtMs = bucketStart + 15000 + Math.floor(r(14) * (POST_BUCKET_MS - 45000));
    const createdLimit = bucketStart + POST_BUCKET_MS;
    const createdAtMs = Math.min(postedAtMs + Math.floor(r(15) * 90000), createdLimit);

    const id = 'SIM-P-' + String(bucketIndex).padStart(5, '0');
    return {
      id,
      platformId: platform.id,
      locationId,
      trendId: null,
      category: trend.category,
      topic: trend.topic,
      authorName: author.name,
      authorHandle: author.handle,
      text,
      language: 'en',
      mediaType: null,
      permalink: `https://social.example/${platform.slug}/p/${id}`,
      sentimentScore,
      likes,
      comments,
      shares,
      views,
      isVerified: r(16) < 0.12,
      isSponsored: r(17) < 0.08,
      moderation,
      postedAtMs,
      createdAtMs,
      simulated: true
    };
  }

  function makeSimThreat(bucketIndex, bucketStart, nowMs) {
    const key = 'threat:' + bucketIndex;
    const r = (i) => rand(key, i);

    const platform = seed.platforms[weightedPick(platformTable, r(1))];
    const location = seed.locations[weightedPick(locationTable, r(2))];
    const type = THREAT_TYPES[Math.min(THREAT_TYPES.length - 1, Math.floor(r(3) * THREAT_TYPES.length))];

    const sevR = r(4);
    const severity = sevR < 0.12 ? 'critical' : sevR < 0.37 ? 'high' : sevR < 0.75 ? 'medium' : 'low';
    const statusR = r(5);
    const status = statusR < 0.42 ? 'open' : statusR < 0.68 ? 'investigating' : statusR < 0.80 ? 'contained' : statusR < 0.96 ? 'resolved' : 'false_positive';
    const coordinated = r(6) < (severity === 'critical' || severity === 'high' ? 0.4 : 0.14);

    const riskBase = { critical: 85, high: 66, medium: 42, low: 18 }[severity];
    const riskSpan = { critical: 14, high: 18, medium: 23, low: 23 }[severity];
    const riskScore = riskBase + Math.floor(r(7) * (riskSpan + 1));
    const confidence = round(0.6 + r(8) * 0.38, 2);

    // Category comes from the platform's own trends when available, otherwise
    // from a random trend, so simulated threats always have a mapped category.
    const platformTrends = trendsByPlatform.get(platform.id) || [];
    const trend = (platformTrends.length && r(9) < 0.7)
      ? platformTrends[Math.min(platformTrends.length - 1, Math.floor(r(10) * platformTrends.length))]
      : seed.trends[Math.min(seed.trends.length - 1, Math.floor(r(10) * seed.trends.length))];

    // Indicators use their own deterministic sub-stream, separate from the
    // fields drawn above, so each value is stable and cheap to compute.
    const indKey = 'threat-ind:' + bucketIndex;
    const ir = (i) => rand(indKey, i);
    const indCount = 2 + Math.floor(ir(0) * 2);
    const fixedIndicators = [];
    for (let i = 0; i < indCount; i++) {
      const kind = ['keyword', 'account', 'domain', 'url', 'ip', 'hashtag'][Math.min(5, Math.floor(ir(1 + i * 2) * 6))];
      const conf = 60 + Math.floor(ir(2 + i * 2) * 38);
      const digits = String(100000 + Math.floor(ir(50 + i) * 899999));
      if (kind === 'keyword') fixedIndicators.push({ type: 'keyword', value: KEYWORDS[Math.min(KEYWORDS.length - 1, Math.floor(ir(30 + i) * KEYWORDS.length))], confidence: conf });
      else if (kind === 'account') fixedIndicators.push({ type: 'account', value: '@' + ACCOUNT_PREFIXES[Math.min(ACCOUNT_PREFIXES.length - 1, Math.floor(ir(30 + i) * ACCOUNT_PREFIXES.length))] + digits, confidence: conf });
      else if (kind === 'domain') fixedIndicators.push({ type: 'domain', value: `cdn-${digits}.example`, confidence: conf });
      else if (kind === 'url') fixedIndicators.push({ type: 'url', value: `https://secure-verify-${digits}.example/login`, confidence: conf });
      else if (kind === 'ip') fixedIndicators.push({ type: 'ip', value: `203.0.113.${1 + Math.floor(ir(70 + i) * 254)}`, confidence: conf });
      else fixedIndicators.push({ type: 'hashtag', value: HASHTAGS[Math.min(HASHTAGS.length - 1, Math.floor(ir(30 + i) * HASHTAGS.length))], confidence: conf });
    }
    const indicatorsText = fixedIndicators.map((i) => `${i.type}=${i.value}`).join(', ');
    const description = THREAT_DESCRIPTIONS[type.type](platform.name, location.city) + ' Indicators: ' + indicatorsText + '.';

    const detectedAtMs = bucketStart + 60000 + Math.floor(r(12) * (THREAT_BUCKET_MS - 180000));
    const createdAtMs = Math.min(detectedAtMs + Math.floor(r(13) * 60000), bucketStart + THREAT_BUCKET_MS);
    let resolvedAtMs = null;
    if (['contained', 'resolved', 'false_positive'].includes(status)) {
      // Closed signals resolve 2–48 hours after detection, capped at the end of
      // their bucket: the bucket has already completed, so the timestamp is
      // always in the past and never depends on the exact request time.
      const hours = 2 + r(14) * 46;
      resolvedAtMs = Math.min(
        detectedAtMs + Math.floor(hours * 60 * 60 * 1000),
        bucketStart + THREAT_BUCKET_MS - 60000
      );
    }
    const actor = authorPool[Math.min(authorPool.length - 1, Math.floor(r(15) * authorPool.length))];
    const source = SEED_SOURCES[Math.min(SEED_SOURCES.length - 1, Math.floor(r(16) * SEED_SOURCES.length))];

    return {
      id: 'SIM-T-' + String(bucketIndex).padStart(5, '0'),
      postId: null,
      platformId: platform.id,
      locationId: location.id,
      threatType: type.type,
      severity,
      status,
      title: `${type.label} on ${platform.name}`,
      description,
      riskScore,
      confidence,
      coordinated,
      actorHandle: actor.handle,
      source,
      indicators: fixedIndicators,
      evidenceHash: hashCode(key),
      detectedAtMs,
      resolvedAtMs,
      createdAtMs,
      category: trend.category,
      topic: trend.topic,
      simulated: true
    };
  }

  /* ---------------- snapshot ---------------- */

  let cache = null;

  function snapshot(nowMsInput) {
    const nowMs = Number.isFinite(nowMsInput) ? nowMsInput : clock();
    const cacheKey = Math.floor((nowMs - originMs) / POST_BUCKET_MS);
    const today = utcDate(nowMs);
    // The post/threat arrays only change when a bucket completes, so they are
    // cached. The snapshot is still stamped with the current request time
    // (and rebuilt if the UTC date rolled over inside the same bucket).
    if (cache && cache.cacheKey === cacheKey && cache.anchorMs === anchorMs && cache.today === today) {
      if (cache.snapshot.nowMs === nowMs) return cache.snapshot;
      return Object.assign({}, cache.snapshot, { nowMs });
    }

    const simPosts = [];
    const simRetentionStart = nowMs - SIM_RETENTION_MS;

    const firstPostBucket = Math.max(0, Math.floor((simRetentionStart - originMs) / POST_BUCKET_MS));
    const lastCompletePostBucket = Math.floor((nowMs - originMs) / POST_BUCKET_MS) - 1;
    for (let k = firstPostBucket; k <= lastCompletePostBucket; k++) {
      if (rand('sim-post', k) < SIM_POST_RATE) {
        simPosts.push(makeSimPost(k, originMs + k * POST_BUCKET_MS));
      }
    }

    const simThreats = [];
    const firstThreatBucket = Math.max(0, Math.floor((simRetentionStart - originMs) / THREAT_BUCKET_MS));
    const lastCompleteThreatBucket = Math.floor((nowMs - originMs) / THREAT_BUCKET_MS) - 1;
    for (let k = firstThreatBucket; k <= lastCompleteThreatBucket; k++) {
      if (rand('sim-threat', k) < SIM_THREAT_RATE) {
        simThreats.push(makeSimThreat(k, originMs + k * THREAT_BUCKET_MS, nowMs));
      }
    }

    const posts = simPosts.length ? basePosts.concat(simPosts) : basePosts.slice();
    const threats = simThreats.length ? baseThreats.concat(simThreats) : baseThreats.slice();

    const snap = {
      nowMs,
      anchorMs,
      originMs,
      today,
      platforms: seed.platforms,
      platformById: seed.platformById,
      platformBySlug: seed.platformBySlug,
      platformOrder,
      locations: seed.locations,
      locationById: seed.locationById,
      regions: seed.regions,
      trends: baseTrends,
      trendById: baseTrendById,
      predictions: basePredictions,
      posts,
      threats,
      segments: seed.segments,
      segmentsById: seed.segmentsById,
      threatTypes: seed.threatTypes,
      threatLabels: seed.threatLabels,
      threatTypeByType: new Map(seed.threatTypes.map((t) => [t.type, t])),
      severities: seed.severities,
      severityRank: seed.severityRank,
      statuses: seed.statuses,
      categories: seed.categories,
      dbTotals: {
        platforms: seed.platforms.length,
        locations: seed.locations.length,
        trends: baseTrends.length,
        predictions: basePredictions.length,
        posts: posts.length,
        threats: threats.length
      }
    };
    cache = { cacheKey, anchorMs, today, snapshot: snap };
    return snap;
  }

  return {
    snapshot,
    get anchorMs() { return anchorMs; },
    get originMs() { return originMs; },
    get shiftMs() { return shiftMs; },
    constants: { POST_BUCKET_MS, THREAT_BUCKET_MS, FRESH_LAG_MS, SIM_POST_RATE, SIM_THREAT_RATE, SIM_RETENTION_MS, DAY_MS }
  };
}

module.exports = { createWorldEngine, POST_BUCKET_MS, THREAT_BUCKET_MS, SIM_POST_RATE, SIM_THREAT_RATE, FRESH_LAG_MS, DAY_MS };
