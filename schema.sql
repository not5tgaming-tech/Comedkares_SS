PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS platforms (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    brand_color TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS locations (
    id TEXT PRIMARY KEY,
    city TEXT NOT NULL,
    country TEXT NOT NULL,
    country_name TEXT NOT NULL,
    region TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trends (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    topic TEXT NOT NULL,
    hashtag TEXT NOT NULL,
    platform_id TEXT NOT NULL REFERENCES platforms(id),
    location_id TEXT NOT NULL REFERENCES locations(id),
    volume INTEGER NOT NULL,
    growth_percent REAL NOT NULL,
    sentiment_score REAL NOT NULL,
    status TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS predictions (
    id TEXT PRIMARY KEY,
    trend_id TEXT NOT NULL REFERENCES trends(id),
    platform_id TEXT NOT NULL REFERENCES platforms(id),
    location_id TEXT NOT NULL REFERENCES locations(id),
    prediction_type TEXT NOT NULL,
    predicted_value REAL NOT NULL,
    confidence REAL NOT NULL,
    direction TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    model_version TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    target_date TEXT NOT NULL,
    explanation TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    platform_id TEXT NOT NULL REFERENCES platforms(id),
    location_id TEXT NOT NULL REFERENCES locations(id),
    trend_id TEXT REFERENCES trends(id),
    author_name TEXT NOT NULL,
    author_handle TEXT,
    text TEXT NOT NULL,
    language TEXT NOT NULL,
    sentiment TEXT NOT NULL,
    published_at TEXT NOT NULL,
    likes INTEGER NOT NULL DEFAULT 0,
    comments INTEGER NOT NULL DEFAULT 0,
    shares INTEGER NOT NULL DEFAULT 0,
    hashtags_json TEXT NOT NULL DEFAULT '[]',
    is_flagged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threats (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    platform_id TEXT NOT NULL REFERENCES platforms(id),
    location_id TEXT NOT NULL REFERENCES locations(id),
    trend_id TEXT REFERENCES trends(id),
    post_id TEXT REFERENCES posts(id),
    severity TEXT NOT NULL,
    confidence REAL NOT NULL,
    status TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    assigned_to TEXT,
    created_at TEXT NOT NULL,
    evidence_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trends_platform ON trends(platform_id);
CREATE INDEX IF NOT EXISTS idx_trends_location ON trends(location_id);
CREATE INDEX IF NOT EXISTS idx_trends_topic ON trends(topic);
CREATE INDEX IF NOT EXISTS idx_trends_status ON trends(status);

CREATE INDEX IF NOT EXISTS idx_predictions_trend ON predictions(trend_id);
CREATE INDEX IF NOT EXISTS idx_predictions_platform ON predictions(platform_id);
CREATE INDEX IF NOT EXISTS idx_predictions_location ON predictions(location_id);

CREATE INDEX IF NOT EXISTS idx_posts_platform ON posts(platform_id);
CREATE INDEX IF NOT EXISTS idx_posts_location ON posts(location_id);
CREATE INDEX IF NOT EXISTS idx_posts_trend ON posts(trend_id);
CREATE INDEX IF NOT EXISTS idx_posts_sentiment ON posts(sentiment);
CREATE INDEX IF NOT EXISTS idx_posts_published ON posts(published_at);

CREATE INDEX IF NOT EXISTS idx_threats_platform ON threats(platform_id);
CREATE INDEX IF NOT EXISTS idx_threats_location ON threats(location_id);
CREATE INDEX IF NOT EXISTS idx_threats_type ON threats(type);
CREATE INDEX IF NOT EXISTS idx_threats_severity ON threats(severity);
CREATE INDEX IF NOT EXISTS idx_threats_status ON threats(status);
CREATE INDEX IF NOT EXISTS idx_threats_detected ON threats(detected_at);
