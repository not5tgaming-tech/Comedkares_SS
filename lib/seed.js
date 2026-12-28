'use strict';

/**
 * Loads the synthetic seed pack (database/*.json) once and normalises it into
 * plain in-memory records. Nothing in here writes to disk.
 */

const fs = require('fs');
const path = require('path');

const DB_DIR = path.join(__dirname, '..', 'database');

/** ISO country code -> continent. The same taxonomy is used by every view. */
const COUNTRY_CONTINENT = {
  US: 'North America', CA: 'North America', MX: 'North America',
  BR: 'South America', AR: 'South America', CL: 'South America', CO: 'South America', PE: 'South America', VE: 'South America',
  GB: 'Europe', DE: 'Europe', FR: 'Europe', ES: 'Europe', IT: 'Europe', NL: 'Europe', SE: 'Europe', IE: 'Europe', PL: 'Europe', PT: 'Europe', GR: 'Europe', CH: 'Europe', CZ: 'Europe', DK: 'Europe', NO: 'Europe', HU: 'Europe', UA: 'Europe',
  EG: 'Africa', NG: 'Africa', KE: 'Africa', ZA: 'Africa', MA: 'Africa', GH: 'Africa', ET: 'Africa',
  IN: 'Asia', CN: 'Asia', JP: 'Asia', KR: 'Asia', SG: 'Asia', ID: 'Asia', PH: 'Asia', MY: 'Asia', TH: 'Asia', VN: 'Asia', PK: 'Asia', BD: 'Asia', NP: 'Asia', LK: 'Asia', HK: 'Asia', TW: 'Asia', TR: 'Asia', IL: 'Asia', AE: 'Asia', SA: 'Asia', QA: 'Asia',
  AU: 'Oceania', NZ: 'Oceania'
};

/** Continent display order (stable across filters, charts and tests). */
const REGIONS = ['North America', 'Europe', 'Asia', 'South America', 'Africa', 'Oceania'];

/**
 * Lucide does not ship brand marks, so each platform maps to a generic icon
 * that exists in the pinned, self-hosted icon set.
 */
const PLATFORM_ICONS = {
  instagram: 'camera', youtube: 'circle-play', linkedin: 'briefcase', facebook: 'users',
  whatsapp: 'message-circle', telegram: 'send', x: 'at-sign', discord: 'gamepad-2',
  snapchat: 'ghost', tiktok: 'music', reddit: 'message-square', pinterest: 'image',
  twitch: 'tv', threads: 'at-sign', bluesky: 'cloud', mastodon: 'server', wechat: 'messages-square',
  weibo: 'radio', line: 'message-circle-more', vk: 'users', qq: 'message-circle', douyin: 'video',
  kuaishou: 'clapperboard', tumblr: 'pen-tool', flickr: 'camera', vimeo: 'film', medium: 'book-open',
  quora: 'circle-help', clubhouse: 'mic', signal: 'lock'
};

const THREAT_TYPES = [
  { type: 'phishing', label: 'Phishing' },
  { type: 'scams', label: 'Scams & Fraud' },
  { type: 'botnets', label: 'Botnets & Automation' },
  { type: 'disinformation', label: 'Disinformation' },
  { type: 'malware', label: 'Malware' },
  { type: 'radicalization', label: 'Radicalization' }
];
const THREAT_LABELS = Object.fromEntries(THREAT_TYPES.map((t) => [t.type, t.label]));

const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
const STATUSES = ['open', 'investigating', 'contained', 'resolved', 'false_positive'];

/**
 * Audience segments are category bundles. A post, trend or threat belongs to a
 * segment when its resolved category is in the bundle. `all` matches everything.
 */
const SEGMENTS = [
  { id: 'all', label: 'All audiences', categories: null },
  { id: 'creator', label: 'Content Creator', categories: ['Entertainment', 'Gaming', 'Music', 'Sports', 'Internet Culture', 'Lifestyle'] },
  { id: 'branding', label: 'Brands', categories: ['Business', 'Fashion', 'Food', 'Automotive', 'Travel', 'Lifestyle'] },
  { id: 'startups', label: 'Startups', categories: ['Technology', 'Science', 'Crypto', 'Finance', 'Business', 'Cybersecurity'] },
  { id: 'students', label: 'Students', categories: ['Education', 'Health', 'Environment', 'Politics', 'Science', 'Travel', 'Technology'] }
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(DB_DIR, file), 'utf8'));
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function timeMs(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

/** "Disinformation on Vimeo: MEDIUM signal" -> "Disinformation on Vimeo" */
function cleanThreatTitle(title) {
  return String(title || 'Threat signal')
    .replace(/:\s*(CRITICAL|HIGH|MEDIUM|LOW)\s+signal\s*$/i, '')
    .trim();
}

/** Remove the "Indicators: ..." tail that seed descriptions append. */
function baseThreatDescription(desc) {
  return String(desc || '').replace(/\s*Indicators?:.*$/i, '').trim();
}

let cached = null;

function loadSeed() {
  if (cached) return cached;

  const platformsRaw = readJson('platforms.json');
  const locationsRaw = readJson('locations.json');
  const trendsRaw = readJson('trends.json');
  const predictionsRaw = readJson('predictions.json');
  const postsRaw = [1, 2, 3, 4].flatMap((n) => readJson(`posts_part${n}.json`));
  const threatsRaw = [1, 2].flatMap((n) => readJson(`threats_part${n}.json`));

  const platforms = platformsRaw.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    category: p.category,
    brandColor: p.brand_color || '#818cf8',
    icon: PLATFORM_ICONS[p.slug] || 'globe'
  }));
  const platformById = new Map(platforms.map((p) => [p.id, p]));
  const platformBySlug = new Map(platforms.map((p) => [p.slug, p]));

  const locations = locationsRaw.map((l) => ({
    id: l.id,
    city: l.city,
    country: l.country,
    countryCode: l.country_code,
    region: COUNTRY_CONTINENT[l.country_code] || null,
    timezone: l.timezone || null
  }));
  const locationById = new Map(locations.map((l) => [l.id, l]));

  const trends = trendsRaw.map((t) => ({
    id: t.id,
    platformId: t.platform_id,
    locationId: t.location_id,
    topic: t.topic,
    hashtag: t.hashtag || '',
    category: t.category,
    volume: num(t.volume),
    growthRate: num(t.growth_rate),
    momentum: num(t.momentum),
    sentimentScore: num(t.sentiment_score),
    status: t.status || 'rising',
    startsAtMs: timeMs(t.starts_at),
    endsAtMs: timeMs(t.ends_at),
    createdAtMs: timeMs(t.created_at) || timeMs(t.starts_at) || 0
  }));
  const trendById = new Map(trends.map((t) => [t.id, t]));

  const predictions = predictionsRaw
    .filter((p) => trendById.has(p.trend_id))
    .map((p) => ({
      id: p.id,
      trendId: p.trend_id,
      platformId: p.platform_id,
      locationId: p.location_id,
      predictedVolume: num(p.predicted_volume),
      confidence: clampNum(num(p.confidence) / 100, 0, 1),
      direction: p.direction || 'stable',
      horizonDays: Math.max(1, Math.round(num(p.horizon_days, 30))),
      predictedFor: p.predicted_for || null,
      modelVersion: p.model_version || 'socialsight-forecast-v2.4',
      rationale: p.rationale || '',
      createdAtMs: timeMs(p.created_at) || 0
    }));

  // Topics grouped by category (used to label posts that have no linked trend).
  const topicsByCategory = new Map();
  for (const t of trends) {
    if (!topicsByCategory.has(t.category)) topicsByCategory.set(t.category, []);
    topicsByCategory.get(t.category).push(t);
  }
  const categories = [...topicsByCategory.keys()].sort();

  const posts = postsRaw.map((p) => {
    const trend = p.trend_id ? trendById.get(p.trend_id) : null;
    return {
      id: p.id,
      platformId: p.platform_id,
      locationId: p.location_id,
      trendId: trend ? trend.id : null,
      category: trend ? trend.category : null, // unlinked posts resolved deterministically in world.js
      topic: trend ? trend.topic : null,
      authorName: p.author_display_name || 'Unknown account',
      authorHandle: p.author_handle || '@unknown',
      text: String(p.content == null ? '' : p.content),
      language: p.language || 'en',
      mediaType: p.media_type || null,
      permalink: p.permalink || null,
      sentimentScore: clampNum(num(p.sentiment_score), -1, 1),
      likes: Math.max(0, Math.round(num(p.like_count))),
      comments: Math.max(0, Math.round(num(p.comment_count))),
      shares: Math.max(0, Math.round(num(p.share_count))),
      views: Math.max(0, Math.round(num(p.view_count))),
      isVerified: Boolean(p.is_verified),
      isSponsored: Boolean(p.is_sponsored),
      moderation: p.moderation_status || 'published',
      postedAtMs: timeMs(p.posted_at) || 0,
      createdAtMs: timeMs(p.created_at) || timeMs(p.posted_at) || 0
    };
  });
  const postById = new Map(posts.map((p) => [p.id, p]));

  const threats = threatsRaw.map((t) => {
    const linked = t.post_id ? postById.get(t.post_id) : null;
    return {
      id: t.id,
      postId: linked ? linked.id : null,
      platformId: t.platform_id,
      locationId: t.location_id,
      threatType: t.threat_type || 'phishing',
      severity: SEVERITIES.includes(t.severity) ? t.severity : 'low',
      status: STATUSES.includes(t.status) ? t.status : 'open',
      title: cleanThreatTitle(t.title),
      description: String(t.description || ''),
      riskScore: clampNum(num(t.risk_score), 0, 100),
      confidence: clampNum(num(t.confidence) / 100, 0, 1),
      coordinated: Boolean(t.is_coordinated),
      actorHandle: t.actor_handle || null,
      source: t.source || 'nlp-classifier',
      indicators: Array.isArray(t.indicators) ? t.indicators : [],
      evidenceHash: t.evidence_hash || '',
      detectedAtMs: timeMs(t.detected_at) || 0,
      resolvedAtMs: timeMs(t.resolved_at),
      createdAtMs: timeMs(t.created_at) || timeMs(t.detected_at) || 0,
      category: linked ? linked.category : null, // resolved in world.js after posts are resolved
      topic: linked ? linked.topic : null
    };
  });

  cached = {
    platforms, platformById, platformBySlug,
    locations, locationById,
    regions: REGIONS,
    trends, trendById,
    predictions,
    topicsByCategory, categories,
    posts, postById,
    threats,
    segments: SEGMENTS,
    segmentsById: Object.fromEntries(SEGMENTS.map((s) => [s.id, s])),
    threatTypes: THREAT_TYPES,
    threatLabels: THREAT_LABELS,
    severities: SEVERITIES, severityRank: SEVERITY_RANK,
    statuses: STATUSES
  };
  return cached;
}

function clampNum(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

module.exports = {
  loadSeed, cleanThreatTitle, baseThreatDescription, clampNum,
  PLATFORM_ICONS, SEGMENTS, THREAT_TYPES, THREAT_LABELS, SEVERITIES, SEVERITY_RANK, STATUSES, REGIONS
};
