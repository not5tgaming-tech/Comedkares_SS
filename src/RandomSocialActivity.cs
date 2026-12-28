using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;

namespace SocialSync
{
    public static class RandomSocialActivity
    {
        private static readonly object GenerationGate = new object();

        private static readonly Dictionary<string, string[]> SegmentTopics = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "creator", new[] { "creator economy", "streaming culture", "indie games", "travel planning" } },
            { "branding", new[] { "sustainable packaging", "circular fashion", "coffee trends", "plant-based food" } },
            { "startups", new[] { "AI assistants", "open source", "privacy tools", "climate tech" } },
            { "students", new[] { "digital wellness", "personal finance", "AI assistants", "open source" } }
        };

        private static readonly string[] AllTopics = new[]
        {
            "AI assistants", "open source", "privacy tools", "climate tech",
            "creator economy", "streaming culture", "indie games", "travel planning",
            "plant-based food", "coffee trends", "urban gardening", "sustainable packaging",
            "live commerce", "smart home", "circular fashion", "electric mobility",
            "digital wellness", "wearable health", "personal finance", "remote work"
        };

        private static readonly string[] CoreSlugs = new[] { "youtube", "x", "reddit", "instagram" };

        private static readonly Dictionary<string, string[]> TopicSubTrends = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "AI assistants", new[] { "AI assistants", "local AI copilots", "agentic workflows", "voice AI tools" } },
            { "open source", new[] { "open source", "open-weight models", "self-hosted dev tools", "OSS benchmarks" } },
            { "privacy tools", new[] { "privacy tools", "encrypted messaging", "on-device privacy", "ad-free browsers" } },
            { "climate tech", new[] { "climate tech", "grid storage", "carbon accounting", "clean heat" } },
            { "creator economy", new[] { "creator economy", "micro-creator memberships", "short-form monetization", "creator storefronts" } },
            { "streaming culture", new[] { "streaming culture", "co-streaming formats", "live watch parties", "podcast video clips" } },
            { "indie games", new[] { "indie games", "cozy roguelikes", "solo dev showcases", "demo fest hits" } },
            { "travel planning", new[] { "travel planning", "off-peak itineraries", "rail pass routes", "slow travel guides" } },
            { "plant-based food", new[] { "plant-based food", "high-protein plant meals", "fermented dairy", "whole-food swaps" } },
            { "coffee trends", new[] { "coffee trends", "cold foam brews", "single-origin espresso", "matcha-espresso blends" } },
            { "urban gardening", new[] { "urban gardening", "balcony hydroponics", "compact herb kits", "native pollinators" } },
            { "sustainable packaging", new[] { "sustainable packaging", "refillable pouches", "compostable mailers", "plastic-free shipping" } },
            { "live commerce", new[] { "live commerce", "shoppable livestreams", "flash drop streams", "creator Q&A shopping" } },
            { "smart home", new[] { "smart home", "Matter sensors", "energy-saving thermostats", "ambient lighting" } },
            { "circular fashion", new[] { "circular fashion", "archive resale", "repair workshops", "rental capsules" } },
            { "electric mobility", new[] { "electric mobility", "commuter e-bikes", "fast-charging corridors", "compact city EVs" } },
            { "digital wellness", new[] { "digital wellness", "screen-time detox", "focus mode habits", "minimalist phones" } },
            { "wearable health", new[] { "wearable health", "sleep & recovery scores", "smart ring telemetry", "HRV readiness tracking" } },
            { "personal finance", new[] { "personal finance", "high-yield cash buckets", "automated budgeting", "index DCA strategies" } },
            { "remote work", new[] { "remote work", "async team rituals", "coworking passes", "ergonomic desk setups" } }
        };

        private static readonly string[] Brands = new[]
        {
            "Northstar Labs", "Morrow & Finch", "Brightside Market", "Orbit Mobile",
            "Evergreen Home", "Daybreak Coffee", "Common Thread", "Cloud Harbor",
            "Wildwood Foods", "Studio Juniper", "Lumen Audio", "Fieldnote",
            "Aster Works", "Good Current", "Sunday Supply"
        };

        private static readonly string[] FirstNames = new[]
        {
            "Alex", "Morgan", "Taylor", "Jamie", "Casey", "Avery", "Jordan",
            "Riley", "Quinn", "Maya", "Arjun", "Priya", "Noah", "Leila", "Ethan", "Zoe"
        };

        private static readonly string[] LastNames = new[]
        {
            "Reed", "Lane", "Brooks", "Park", "Ellis", "Bennett", "Kim",
            "Patel", "Nguyen", "Shah", "Rivera", "Carter", "Diaz", "Chen", "Okafor", "Silva"
        };

        private static readonly string[] PostTemplates = new[]
        {
            "Spent the morning benchmarking {topic} tools from {brand}—setup took five minutes and export latency dropped noticeably.",
            "Threads around {topic} are picking up steam today as teams compare {brand} pricing against self-hosted alternatives.",
            "New creator teardown on {topic} just dropped. Commenters are mostly positive on {brand}'s recent reliability improvements.",
            "Interesting shift in {topic}: smaller communities are adopting {brand} workflows faster than enterprise teams right now.",
            "Readers following {topic} are weighing in on {brandProp} accessibility updates and transparent release changelog.",
            "Watched a detailed walkthrough on {topic} earlier—curious whether {brand} keeps this pace once traffic scales up.",
            "Community Q&A on {topic} brought up solid points about privacy defaults and offline support in {brand}.",
            "Side-by-side comparison of {topic} options is trending in the replies, with {brand} getting strong marks for UX."
        };

        private static readonly Dictionary<string, string[]> PlatformTopicAffinities = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "youtube", new[] { "creator economy", "streaming culture", "indie games", "travel planning", "AI assistants", "smart home" } },
            { "x", new[] { "AI assistants", "climate tech", "personal finance", "privacy tools", "electric mobility", "open source" } },
            { "reddit", new[] { "open source", "privacy tools", "indie games", "personal finance", "remote work", "smart home" } },
            { "instagram", new[] { "circular fashion", "coffee trends", "plant-based food", "live commerce", "wearable health", "urban gardening" } }
        };

        private static readonly Dictionary<string, string[]> ThreatCategoryMap = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "scam_phishing", new[] { "phishing", "brand_impersonation", "scam_offer" } },
            { "manipulation_spam", new[] { "misinformation", "coordinated_spam" } },
            { "platform_risk", new[] { "data_privacy", "product_safety", "service_outage" } }
        };

        private static readonly string[] AllThreatTypes = new[]
        {
            "phishing", "brand_impersonation", "scam_offer",
            "misinformation", "coordinated_spam",
            "data_privacy", "product_safety", "service_outage"
        };

        public static Dictionary<string, object> Generate(SqliteDb db)
        {
            return Generate(db, "global", "all", "overview", "all");
        }

        public static Dictionary<string, object> Generate(SqliteDb db, string platformSlug, string segment, string view, string threatType)
        {
            lock (GenerationGate)
            {
                return GenerateLocked(db, platformSlug ?? "global", segment ?? "all", view ?? "overview", threatType ?? "all");
            }
        }

        private static Dictionary<string, object> GenerateLocked(SqliteDb db, string platformSlug, string segment, string view, string threatType)
        {
            var random = new Random(Guid.NewGuid().GetHashCode());
            var allPlatforms = db.Query("SELECT id, slug, name FROM platforms WHERE is_active = 1");
            var locations = db.Query("SELECT id, city, region FROM locations");
            var trends = db.Query("SELECT id, name, topic, platform_id, location_id, volume, growth_percent FROM trends");
            var posts = db.Query("SELECT id, platform_id, trend_id FROM posts");

            if (allPlatforms.Count == 0 || locations.Count == 0 || trends.Count == 0 || posts.Count == 0)
            {
                throw new InvalidOperationException("Seed social analytics data first.");
            }

            var corePlatforms = new List<Dictionary<string, object>>();
            Dictionary<string, object> targetPlatform = null;
            foreach (var p in allPlatforms)
            {
                string slug = Convert.ToString(p["slug"]);
                if (Array.Exists(CoreSlugs, s => string.Equals(s, slug, StringComparison.OrdinalIgnoreCase)))
                {
                    corePlatforms.Add(p);
                }
                if (!string.IsNullOrEmpty(platformSlug) &&
                    !string.Equals(platformSlug, "global", StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(platformSlug, "all", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(slug, platformSlug, StringComparison.OrdinalIgnoreCase))
                {
                    targetPlatform = p;
                }
            }
            if (corePlatforms.Count == 0) corePlatforms = allPlatforms;

            string[] topicPool;
            if (!string.IsNullOrEmpty(segment) && !string.Equals(segment, "all", StringComparison.OrdinalIgnoreCase) && SegmentTopics.ContainsKey(segment))
            {
                topicPool = SegmentTopics[segment];
            }
            else
            {
                topicPool = AllTopics;
            }

            int postsAdded = 0;
            int trendsAdded = 0;
            int predictionsAdded = 0;
            int engagementUpdates = 0;
            int threatsAdded = 0;
            int seq = 0;

            bool isThreatView = string.Equals(view, "threats", StringComparison.OrdinalIgnoreCase);
            bool isAppsView = string.Equals(view, "apps", StringComparison.OrdinalIgnoreCase);
            var threatLabelMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                { "all", "All Threat Categories" },
                { "scam_phishing", "Scams & Phishing" },
                { "manipulation_spam", "Misinformation & Spam" },
                { "platform_risk", "Privacy & Platform Risk" }
            };

            db.Execute("BEGIN IMMEDIATE");
            try
            {
                // 1. Insert 2-3 live posts with platform-weighted topic affinity & staggered realistic timestamps
                int postBurst = isThreatView ? 1 : (random.Next(2) + 2);
                for (int i = 0; i < postBurst; i++)
                {
                    var plat = PickPlatform(random, targetPlatform, corePlatforms, allPlatforms, i == 0 ? 0.9 : 0.7);
                    string platId = Convert.ToString(plat["id"]);
                    string platSlug = Convert.ToString(plat["slug"]);
                    var loc = locations[random.Next(locations.Count)];
                    string topic = PickTopicForPlatform(random, topicPool, platSlug, segment);
                    string brand = Brands[random.Next(Brands.Length)];
                    string now = NextStaggeredTimestamp(random, seq++, 2, 48);

                    var matchingTrend = FindMatchingTrend(random, trends, platId, topic);
                    object trendId = matchingTrend != null ? matchingTrend["id"] : null;

                    string first = FirstNames[random.Next(FirstNames.Length)];
                    string last = LastNames[random.Next(LastNames.Length)];
                    string author = first + " " + last;
                    string handle = "@" + (first + last).ToLowerInvariant() + random.Next(10, 9999);
                    string text = PostTemplates[random.Next(PostTemplates.Length)]
                        .Replace("{topic}", topic)
                        .Replace("{brandProp}", Possessive(brand))
                        .Replace("{brand}", brand);
                    string sentiment = PickSentiment(random);

                    int likes = PickEngagementLikes(random, platSlug);
                    int comments = Math.Max(2, (int)Math.Round(likes * (platSlug == "reddit" ? 0.24 : platSlug == "x" ? 0.16 : 0.11)));
                    int shares = Math.Max(1, (int)Math.Round(likes * (platSlug == "x" ? 0.18 : platSlug == "instagram" ? 0.14 : 0.09)));
                    string tagsJson = "[\"#livefeed\",\"#" + topic.Replace(" ", "").ToLowerInvariant() + "\"]";

                    db.ExecuteNonQuery(@"INSERT INTO posts
                        (id,platform_id,location_id,trend_id,author_name,author_handle,text,language,sentiment,published_at,likes,comments,shares,hashtags_json,is_flagged,created_at)
                        VALUES (?,?,?,?,?,?,?,'en',?,?,?,?,?,?,0,?)",
                        "random_" + Guid.NewGuid().ToString("N"),
                        platId,
                        loc["id"],
                        trendId,
                        author,
                        handle,
                        text,
                        sentiment,
                        now,
                        likes,
                        comments,
                        shares,
                        tagsJson,
                        now);
                    postsAdded++;
                }

                // 2. Insert 1-2 live trends & coherent predictions (direction strictly matches growth_percent)
                int trendBurst = isThreatView ? 0 : (isAppsView && targetPlatform == null ? 2 : 1);
                for (int i = 0; i < trendBurst; i++)
                {
                    var plat = (isAppsView && targetPlatform == null)
                        ? corePlatforms[random.Next(corePlatforms.Count)]
                        : PickPlatform(random, targetPlatform, corePlatforms, allPlatforms, i == 0 ? 1.0 : 0.75);
                    string platId = Convert.ToString(plat["id"]);
                    string platSlug = Convert.ToString(plat["slug"]);
                    string platName = Convert.ToString(plat["name"]);
                    var loc = locations[random.Next(locations.Count)];
                    string locCity = Convert.ToString(loc["city"]);
                    string locRegion = Convert.ToString(loc["region"]);
                    string topic = PickTopicForPlatform(random, topicPool, platSlug, segment);
                    string now = NextStaggeredTimestamp(random, seq++, 1, 25);

                    string direction = PickDirection(random);
                    double growth = direction == "up"
                        ? Math.Round(16.0 + random.NextDouble() * 145.0, 1)
                        : direction == "down"
                            ? Math.Round(-(6.5 + random.NextDouble() * 24.0), 1)
                            : Math.Round(-3.0 + random.NextDouble() * 9.5, 1);

                    double sentScore = direction == "up"
                        ? Math.Round(0.22 + random.NextDouble() * 0.62, 3)
                        : direction == "down"
                            ? Math.Round(-0.48 + random.NextDouble() * 0.45, 3)
                            : Math.Round(-0.05 + random.NextDouble() * 0.35, 3);

                    string status = direction == "up" ? (growth > 75.0 ? "rising" : "emerging")
                        : direction == "down" ? "cooling" : "peak";

                    string trendId = "randomtrend_" + Guid.NewGuid().ToString("N");
                    string trendName = BuildRealisticTrendName(random, topic);
                    int volume = random.Next(14000, 185000);

                    db.ExecuteNonQuery(@"INSERT INTO trends
                        (id,name,topic,hashtag,platform_id,location_id,volume,growth_percent,sentiment_score,status,first_seen_at,last_seen_at,created_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        trendId, trendName, topic, "#" + topic.Replace(" ", "").ToLowerInvariant(),
                        platId, loc["id"], volume, growth, sentScore, status, now, now, now);
                    trendsAdded++;

                    string predType = new[] { "trend_growth", "virality", "sentiment_shift", "volume_forecast" }[random.Next(4)];
                    int horizon = new[] { 15, 30, 45, 60, 90 }[random.Next(5)];
                    double conf = Math.Round(0.68 + random.NextDouble() * 0.27, 2);
                    string modelVer = new[] { "socialpulse-2.2", "socialpulse-3.0", "socialpulse-live" }[random.Next(3)];
                    double factor = Math.Max(0.65, 1.0 + growth / 100.0);
                    double predVal = Math.Round(Math.Max(150.0, volume * factor * (0.35 + random.NextDouble() * 0.45)), 2);

                    string explanation = BuildPredictionExplanation(random, topic, platName, locCity, locRegion, direction, growth, predType, segment);

                    db.ExecuteNonQuery(@"INSERT INTO predictions
                        (id,trend_id,platform_id,location_id,prediction_type,predicted_value,confidence,direction,horizon_days,model_version,generated_at,target_date,explanation)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        "randomprediction_" + Guid.NewGuid().ToString("N"),
                        trendId, platId, loc["id"], predType, predVal, conf, direction, horizon, modelVer,
                        now, DateTime.UtcNow.AddDays(horizon).ToString("yyyy-MM-dd"), explanation);
                    predictionsAdded++;
                }

                // 3. Boost engagement on 1-2 matching posts & refresh 1 existing trend momentum
                int engBurst = random.Next(2) + 1;
                for (int i = 0; i < engBurst; i++)
                {
                    var targetPost = PickPostForPlatform(random, posts, targetPlatform);
                    db.ExecuteNonQuery(
                        "UPDATE posts SET likes = likes + ?, comments = comments + ?, shares = shares + ? WHERE id = ?",
                        random.Next(8, 85), random.Next(2, 18), random.Next(1, 14), targetPost["id"]);
                    engagementUpdates++;
                }

                if (trends.Count > 0)
                {
                    var existingTrend = FindMatchingTrend(random, trends, targetPlatform != null ? Convert.ToString(targetPlatform["id"]) : null, topicPool[random.Next(topicPool.Length)]);
                    if (existingTrend != null)
                    {
                        double deltaGrowth = Math.Round((random.NextDouble() * 22.0) - 6.0, 1);
                        double nextGrowth = Math.Max(-25.0, Math.Round(Convert.ToDouble(existingTrend["growth_percent"]) + deltaGrowth, 1));
                        string now = NextStaggeredTimestamp(random, seq++, 1, 18);
                        db.ExecuteNonQuery(
                            "UPDATE trends SET volume = volume + ?, growth_percent = ?, last_seen_at = ? WHERE id = ?",
                            random.Next(450, 9500), nextGrowth, now, existingTrend["id"]);
                    }
                }

                // 4. Generate live threat signal(s) with staggered timestamps & realistic severity mix
                int threatBurst = isThreatView ? (random.Next(2) + 2) : 1;
                for (int i = 0; i < threatBurst; i++)
                {
                    var plat = PickPlatform(random, targetPlatform, corePlatforms, allPlatforms, i == 0 ? 1.0 : 0.75);
                    string platId = Convert.ToString(plat["id"]);
                    string platName = Convert.ToString(plat["name"]);
                    var loc = locations[random.Next(locations.Count)];
                    string brand = Brands[random.Next(Brands.Length)];
                    string topic = topicPool[random.Next(topicPool.Length)];
                    string tType = PickThreatType(random, threatType);
                    string severity = PickSeverity(random);
                    string status = new[] { "open", "investigating", "open" }[random.Next(3)];
                    double conf = Math.Round(0.61 + random.NextDouble() * 0.36, 2);
                    string now = NextStaggeredTimestamp(random, seq++, i * 4 + 1, i * 18 + 14);
                    string id = "randomthreat_" + Guid.NewGuid().ToString("N");
                    string title = FormatThreatTitle(tType) + " signal · " + brand;
                    string desc = BuildThreatDescription(random, tType, brand, platName, topic);
                    string hash = ComputeSha256(string.Join("|", new[] { id, tType, title, platId, severity, now }));

                    var matchingTrend = FindMatchingTrend(random, trends, platId, topic);
                    object trendId = matchingTrend != null ? matchingTrend["id"] : null;

                    db.ExecuteNonQuery(@"INSERT INTO threats
                        (id,type,title,description,platform_id,location_id,trend_id,post_id,severity,confidence,status,detected_at,updated_at,assigned_to,created_at,evidence_hash)
                        VALUES (?,?,?,?,?,?,?,NULL,?,?,?,?,?,?,?,?)",
                        id, tType, title, desc, platId, loc["id"], trendId,
                        severity, conf, status, now, now, "live-soc@socialsync.local", now, hash);
                    threatsAdded++;
                }

                db.Execute("COMMIT");
            }
            catch
            {
                db.Execute("ROLLBACK");
                throw;
            }

            int totalEvents = postsAdded + trendsAdded + predictionsAdded + engagementUpdates + threatsAdded;
            string scopeDisplay = (targetPlatform != null) ? Convert.ToString(targetPlatform["name"]) : "Global";
            string segDisplay = string.Equals(segment, "all", StringComparison.OrdinalIgnoreCase) ? "All audiences" : segment;
            string threatLabel = threatLabelMap.ContainsKey(threatType) ? threatLabelMap[threatType] : threatType;
            string headline = isThreatView
                ? string.Format("+{0} live signals fed ({1} · {2})", totalEvents, targetPlatform != null ? scopeDisplay : "All Apps", threatLabel)
                : string.Format("+{0} live events fed ({1} · {2})", totalEvents, scopeDisplay, segDisplay);
            string ingestedAt = DateTime.UtcNow.ToString("o");

            try
            {
                db.Execute(@"CREATE TABLE IF NOT EXISTS ui_state (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );");
                db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES ('last_headline', ?, ?)", headline, ingestedAt);
                db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES ('last_view', ?, ?)", view, ingestedAt);
                if (isThreatView)
                {
                    db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES ('threat_app', ?, ?)", platformSlug, ingestedAt);
                    db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES ('threat_category', ?, ?)", threatType, ingestedAt);
                }
                else
                {
                    db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES ('platform', ?, ?)", platformSlug, ingestedAt);
                    db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES ('segment', ?, ?)", segment, ingestedAt);
                }
                db.Execute("PRAGMA wal_checkpoint(TRUNCATE);");
            }
            catch
            {
                // Ignore non-fatal checkpoint or UI state sync contention
            }

            return new Dictionary<string, object>
            {
                { "posts_added", postsAdded },
                { "trends_added", trendsAdded },
                { "predictions_added", predictionsAdded },
                { "engagement_updates", engagementUpdates },
                { "threats_added", threatsAdded },
                { "total_events", totalEvents },
                { "scope", scopeDisplay },
                { "segment", segDisplay },
                { "view", view },
                { "ingested_at", ingestedAt },
                { "headline", headline }
            };
        }

        private static string NextStaggeredTimestamp(Random random, int seq, int minMinutesAgo, int maxMinutesAgo)
        {
            int mins = minMinutesAgo + random.Next(Math.Max(1, maxMinutesAgo - minMinutesAgo + 1));
            return DateTime.UtcNow.AddMinutes(-mins).AddSeconds(-(seq * 7 + random.Next(40))).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        }

        private static string Possessive(string name)
        {
            if (string.IsNullOrEmpty(name)) return "";
            return name.EndsWith("s", StringComparison.OrdinalIgnoreCase) ? (name + "'") : (name + "'s");
        }

        private static string PickTopicForPlatform(Random random, string[] topicPool, string platSlug, string segment)
        {
            if (string.Equals(segment, "all", StringComparison.OrdinalIgnoreCase) &&
                PlatformTopicAffinities.ContainsKey(platSlug) &&
                random.NextDouble() < 0.72)
            {
                var pref = PlatformTopicAffinities[platSlug];
                return pref[random.Next(pref.Length)];
            }
            return topicPool[random.Next(topicPool.Length)];
        }

        private static int PickEngagementLikes(Random random, string platSlug)
        {
            if (string.Equals(platSlug, "youtube", StringComparison.OrdinalIgnoreCase)) return random.Next(95, 520);
            if (string.Equals(platSlug, "x", StringComparison.OrdinalIgnoreCase)) return random.Next(60, 410);
            if (string.Equals(platSlug, "instagram", StringComparison.OrdinalIgnoreCase)) return random.Next(75, 460);
            return random.Next(40, 340);
        }

        private static Dictionary<string, object> PickPlatform(
            Random random,
            Dictionary<string, object> targetPlatform,
            List<Dictionary<string, object>> corePlatforms,
            List<Dictionary<string, object>> allPlatforms,
            double targetBias)
        {
            if (targetPlatform != null && random.NextDouble() < targetBias)
            {
                return targetPlatform;
            }
            if (corePlatforms.Count > 0)
            {
                return corePlatforms[random.Next(corePlatforms.Count)];
            }
            return allPlatforms[random.Next(allPlatforms.Count)];
        }

        private static string BuildRealisticTrendName(Random random, string topic)
        {
            string[] variants;
            if (TopicSubTrends.TryGetValue(topic, out variants) && variants.Length > 0)
            {
                return variants[random.Next(variants.Length)];
            }
            return topic;
        }

        private static Dictionary<string, object> FindMatchingTrend(
            Random random,
            List<Dictionary<string, object>> trends,
            string platformId,
            string topic)
        {
            var exact = new List<Dictionary<string, object>>();
            var byTopic = new List<Dictionary<string, object>>();
            var byPlat = new List<Dictionary<string, object>>();

            foreach (var tr in trends)
            {
                bool samePlat = !string.IsNullOrEmpty(platformId) && string.Equals(Convert.ToString(tr["platform_id"]), platformId, StringComparison.OrdinalIgnoreCase);
                bool sameTopic = string.Equals(Convert.ToString(tr["topic"]), topic, StringComparison.OrdinalIgnoreCase);
                if (samePlat && sameTopic) exact.Add(tr);
                else if (sameTopic) byTopic.Add(tr);
                else if (samePlat) byPlat.Add(tr);
            }

            if (exact.Count > 0) return exact[random.Next(exact.Count)];
            if (byTopic.Count > 0) return byTopic[random.Next(byTopic.Count)];
            if (byPlat.Count > 0) return byPlat[random.Next(byPlat.Count)];
            return trends.Count > 0 ? trends[random.Next(trends.Count)] : null;
        }

        private static Dictionary<string, object> PickPostForPlatform(
            Random random,
            List<Dictionary<string, object>> posts,
            Dictionary<string, object> targetPlatform)
        {
            if (targetPlatform != null)
            {
                string platId = Convert.ToString(targetPlatform["id"]);
                var filtered = new List<Dictionary<string, object>>();
                foreach (var p in posts)
                {
                    if (string.Equals(Convert.ToString(p["platform_id"]), platId, StringComparison.OrdinalIgnoreCase))
                        filtered.Add(p);
                }
                if (filtered.Count > 0) return filtered[random.Next(filtered.Count)];
            }
            return posts[random.Next(posts.Count)];
        }

        private static string PickSentiment(Random random)
        {
            int r = random.Next(100);
            if (r < 48) return "positive";
            if (r < 82) return "neutral";
            return "negative";
        }

        private static string PickDirection(Random random)
        {
            int r = random.Next(100);
            if (r < 62) return "up";
            if (r < 85) return "stable";
            return "down";
        }

        private static string PickThreatType(Random random, string threatCategory)
        {
            string[] candidates;
            if (!string.IsNullOrEmpty(threatCategory) &&
                !string.Equals(threatCategory, "all", StringComparison.OrdinalIgnoreCase))
            {
                if (ThreatCategoryMap.TryGetValue(threatCategory, out candidates))
                {
                    return candidates[random.Next(candidates.Length)];
                }
                if (Array.Exists(AllThreatTypes, t => string.Equals(t, threatCategory, StringComparison.OrdinalIgnoreCase)))
                {
                    return threatCategory;
                }
            }
            return AllThreatTypes[random.Next(AllThreatTypes.Length)];
        }

        private static string PickSeverity(Random random)
        {
            int r = random.Next(100);
            if (r < 12) return "critical";
            if (r < 40) return "high";
            if (r < 78) return "medium";
            return "low";
        }

        private static string FormatThreatTitle(string tType)
        {
            switch (tType)
            {
                case "brand_impersonation": return "Brand Impersonation";
                case "scam_offer": return "Scam Offer";
                case "coordinated_spam": return "Coordinated Spam";
                case "data_privacy": return "Data Privacy";
                case "service_outage": return "Service Outage";
                case "product_safety": return "Product Safety";
                case "misinformation": return "Misinformation";
                default: return "Phishing";
            }
        }

        private static string BuildThreatDescription(Random random, string tType, string brand, string platName, string topic)
        {
            string brandProp = Possessive(brand);
            switch (tType)
            {
                case "phishing":
                    return random.Next(2) == 0
                        ? string.Format("Lookalike login domains targeting {0} users surfaced in {1} threads around {2}.", brand, platName, topic)
                        : string.Format("Credential-harvesting URLs impersonating {0} support were flagged on {1} ({2}).", brand, platName, topic);
                case "brand_impersonation":
                    return random.Next(2) == 0
                        ? string.Format("Recently registered handles on {0} are copying {1} visual branding in {2} discussions.", platName, brandProp, topic)
                        : string.Format("Unverified clone profiles posing as {0} escalated giveaway replies across {1}.", brand, platName);
                case "scam_offer":
                    return random.Next(2) == 0
                        ? string.Format("Repeated bogus discount links referencing {0} appeared across {1} {2} posts.", brand, platName, topic)
                        : string.Format("Fraudulent voucher promotions linked to {0} surged in {1} comment threads.", brand, platName);
                case "misinformation":
                    return random.Next(2) == 0
                        ? string.Format("Unverified claims regarding {0} and {1} gained coordinated traction on {2}.", brand, topic, platName)
                        : string.Format("Misleading product claims tied to {0} circulated rapidly across {1} communities.", brand, platName);
                case "coordinated_spam":
                    return random.Next(2) == 0
                        ? string.Format("Automated reply clusters are pushing repetitive {0} affiliate links on {1} ({2}).", brand, platName, topic)
                        : string.Format("Low-reputation account ring detected flooding {0} {1} threads with duplicate promos.", platName, topic);
                case "data_privacy":
                    return random.Next(2) == 0
                        ? string.Format("Users on {0} flagged unexpected permission prompts in {1} {2} integrations.", platName, brandProp, topic)
                        : string.Format("Privacy analysts noted telemetry disclosure questions around {0} on {1}.", brand, platName);
                case "service_outage":
                    return random.Next(2) == 0
                        ? string.Format("Elevated API timeout and sign-in error reports for {0} surfaced on {1}.", brand, platName)
                        : string.Format("Regional latency complaints tied to {0} spiked across {1} {2} threads.", brand, platName, topic);
                default:
                    return string.Format("Quality and safety variance reports for {0} {1} releases are trending up on {2}.", brandProp, topic, platName);
            }
        }

        private static string BuildPredictionExplanation(
            Random random,
            string topic,
            string platformName,
            string city,
            string region,
            string direction,
            double growth,
            string predType,
            string segment)
        {
            string audienceHint = string.Equals(segment, "creator", StringComparison.OrdinalIgnoreCase) ? "creator-led tutorials and short-form breakdowns"
                : string.Equals(segment, "branding", StringComparison.OrdinalIgnoreCase) ? "brand positioning and product reviews"
                : string.Equals(segment, "startups", StringComparison.OrdinalIgnoreCase) ? "founder launches and early-adopter threads"
                : string.Equals(segment, "students", StringComparison.OrdinalIgnoreCase) ? "campus communities and study workflows"
                : "cross-community sharing and comment threads";

            double replyLift = Math.Round(1.2 + random.NextDouble() * 1.9, 1);
            double saveShareBoost = Math.Round(14.0 + random.NextDouble() * 28.0, 0);

            if (direction == "up")
            {
                string[] upTemplates = new[]
                {
                    "Reply velocity is {0}x baseline on {1} in {2}, with {3}% higher share rate around {4} via {5}.",
                    "Sustained sentiment lift (+{6:0.0}% momentum) on {1} ({7}) indicates {4} is entering an expansion phase across {5}.",
                    "Cross-thread mentions of {4} on {1} ({2}) accelerated over the past 24h, led by {5}."
                };
                return string.Format(upTemplates[random.Next(upTemplates.Length)],
                    replyLift, platformName, city, saveShareBoost, topic, audienceHint, growth, region);
            }
            if (direction == "down")
            {
                string[] downTemplates = new[]
                {
                    "Post saturation on {1} ({7}) is tapering {4} engagement after recent highs; shift creative angles toward {5}.",
                    "{4} ({8}) is moderating from peak velocity on {1} in {2}; focus on high-retention follow-ups for {5}.",
                    "Share-to-like ratio for {4} on {1} softened by {3}% this cycle, signaling a normal post-spike cool-down."
                };
                return string.Format(downTemplates[random.Next(downTemplates.Length)],
                    replyLift, platformName, city, saveShareBoost, topic, audienceHint, growth, region, predType.Replace("_", " "));
            }

            string[] stableTemplates = new[]
            {
                "Consistent daily discussion cadence on {1} ({2}) keeps {4} anchored with steady retention among {5}.",
                "Balanced sentiment and predictable {0}x comment depth on {1} point to durable baseline demand for {4}.",
                "Low volatility across {7} threads on {1} suggests {4} will hold current interaction levels over this horizon."
            };
            return string.Format(stableTemplates[random.Next(stableTemplates.Length)],
                replyLift, platformName, city, saveShareBoost, topic, audienceHint, growth, region);
        }

        private static string ComputeSha256(string input)
        {
            using (var sha = SHA256.Create())
            {
                byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(input ?? ""));
                var sb = new StringBuilder(64);
                foreach (byte b in bytes) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }
    }
}
