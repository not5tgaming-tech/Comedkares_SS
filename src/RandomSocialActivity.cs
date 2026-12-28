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
            "Live take on {topic}: {brand}'s newest rollout is driving real discussion around workflow speed and quality.",
            "Seeing a surge in {topic} threads today—{brand} users are comparing real-world reliability and pricing.",
            "Fresh creator breakdown on {topic} just went up. Community sentiment leans curious on {brand}'s latest update.",
            "Quick pulse check on {topic}: adoption keeps climbing as teams test {brand} alongside open tools.",
            "People following {topic} are sharing strong feedback about {brand}'s accessibility and transparency this hour.",
            "Watching {topic} momentum build fast—{brand} sparked a lively debate in the replies."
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

            db.Execute("BEGIN IMMEDIATE");
            try
            {
                // 1. Insert 2-3 live posts matching the active platform & segment combination
                int postBurst = isThreatView ? 1 : (random.Next(2) + 2);
                for (int i = 0; i < postBurst; i++)
                {
                    var plat = PickPlatform(random, targetPlatform, corePlatforms, allPlatforms, i == 0 ? 0.85 : 0.65);
                    string platId = Convert.ToString(plat["id"]);
                    var loc = locations[random.Next(locations.Count)];
                    string topic = topicPool[random.Next(topicPool.Length)];
                    string brand = Brands[random.Next(Brands.Length)];
                    string now = NextTimestamp(seq++);

                    var matchingTrend = FindMatchingTrend(random, trends, platId, topic);
                    object trendId = matchingTrend != null ? matchingTrend["id"] : null;

                    string first = FirstNames[random.Next(FirstNames.Length)];
                    string last = LastNames[random.Next(LastNames.Length)];
                    string author = first + " " + last;
                    string handle = "@" + (first + last).ToLowerInvariant() + random.Next(10, 9999);
                    string text = PostTemplates[random.Next(PostTemplates.Length)]
                        .Replace("{topic}", topic)
                        .Replace("{brand}", brand);
                    string sentiment = PickSentiment(random);

                    int likes = random.Next(18, 420);
                    int comments = random.Next(3, 65);
                    int shares = random.Next(2, 45);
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

                // 2. Insert 1-2 live trends & derived predictions with varied direction, horizon, confidence, and explanation
                int trendBurst = isThreatView ? 0 : (isAppsView && targetPlatform == null ? 2 : 1);
                for (int i = 0; i < trendBurst; i++)
                {
                    var plat = (isAppsView && targetPlatform == null)
                        ? corePlatforms[random.Next(corePlatforms.Count)]
                        : PickPlatform(random, targetPlatform, corePlatforms, allPlatforms, i == 0 ? 1.0 : 0.75);
                    string platId = Convert.ToString(plat["id"]);
                    string platName = Convert.ToString(plat["name"]);
                    var loc = locations[random.Next(locations.Count)];
                    string locCity = Convert.ToString(loc["city"]);
                    string locRegion = Convert.ToString(loc["region"]);
                    string topic = topicPool[random.Next(topicPool.Length)];
                    string brand = Brands[random.Next(Brands.Length)];
                    string now = NextTimestamp(seq++);

                    string trendId = "randomtrend_" + Guid.NewGuid().ToString("N");
                    string trendName = BuildRealisticTrendName(random, topic);
                    int volume = random.Next(12000, 235000);
                    double growth = Math.Round(random.NextDouble() * 260.0 + 18.0, 2);
                    double sentScore = Math.Round(random.NextDouble() * 1.4 - 0.35, 3);
                    string status = new[] { "emerging", "rising", "peak" }[random.Next(3)];

                    db.ExecuteNonQuery(@"INSERT INTO trends
                        (id,name,topic,hashtag,platform_id,location_id,volume,growth_percent,sentiment_score,status,first_seen_at,last_seen_at,created_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        trendId, trendName, topic, "#" + topic.Replace(" ", "").ToLowerInvariant(),
                        platId, loc["id"], volume, growth, sentScore, status, now, now, now);
                    trendsAdded++;

                    string predType = new[] { "trend_growth", "virality", "sentiment_shift", "volume_forecast" }[random.Next(4)];
                    string direction = PickDirection(random);
                    int horizon = new[] { 7, 14, 30, 60, 90 }[random.Next(5)];
                    double conf = Math.Round(0.64 + random.NextDouble() * 0.32, 2);
                    string modelVer = new[] { "socialpulse-2.2", "socialpulse-3.0", "socialpulse-live" }[random.Next(3)];
                    double factor = direction == "up" ? (1.0 + growth / 100.0) : direction == "down" ? 0.86 : 1.05;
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
                        random.Next(6, 75), random.Next(1, 16), random.Next(1, 12), targetPost["id"]);
                    engagementUpdates++;
                }

                if (trends.Count > 0)
                {
                    var existingTrend = FindMatchingTrend(random, trends, targetPlatform != null ? Convert.ToString(targetPlatform["id"]) : null, topicPool[random.Next(topicPool.Length)]);
                    if (existingTrend != null)
                    {
                        double deltaGrowth = Math.Round((random.NextDouble() * 34.0) - 8.0, 2);
                        double nextGrowth = Math.Max(-20.0, Math.Round(Convert.ToDouble(existingTrend["growth_percent"]) + deltaGrowth, 2));
                        string now = NextTimestamp(seq++);
                        db.ExecuteNonQuery(
                            "UPDATE trends SET volume = volume + ?, growth_percent = ?, last_seen_at = ? WHERE id = ?",
                            random.Next(450, 12500), nextGrowth, now, existingTrend["id"]);
                    }
                }

                // 4. Generate live threat signal(s) so Threat Snapshot, App threat counts, and Threat Analysis feed live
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
                    double conf = Math.Round(0.58 + random.NextDouble() * 0.39, 2);
                    string now = NextTimestamp(seq++);
                    string id = "randomthreat_" + Guid.NewGuid().ToString("N");
                    string title = FormatThreatTitle(tType) + " signal for " + brand;
                    string desc = BuildThreatDescription(tType, brand, platName, topic);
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
            string headline = string.Format("+{0} live events fed ({1} · {2})", totalEvents, scopeDisplay, segDisplay);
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

        private static string NextTimestamp(int seq)
        {
            return DateTime.UtcNow.AddMilliseconds(seq * 15).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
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

        private static string BuildThreatDescription(string tType, string brand, string platName, string topic)
        {
            switch (tType)
            {
                case "phishing":
                    return string.Format("Live telemetry on {0} flagged lookalike login links targeting {1} followers discussing {2}.", platName, brand, topic);
                case "brand_impersonation":
                    return string.Format("Newly active accounts on {0} are mimicking {1}'s branding inside {2} threads.", platName, brand, topic);
                case "scam_offer":
                    return string.Format("Spike in unverified promo codes tied to {0} spotted across {1} {2} posts.", brand, platName, topic);
                case "misinformation":
                    return string.Format("Burst of unverified claims regarding {0} and {1} circulating rapidly on {2}.", brand, topic, platName);
                case "coordinated_spam":
                    return string.Format("Automated reply clusters detected amplifying repetitive {0} links on {1} ({2}).", brand, platName, topic);
                case "data_privacy":
                    return string.Format("Community discussion on {0} raised telemetry & permission concerns for {1}'s {2} integration.", platName, brand, topic);
                case "service_outage":
                    return string.Format("Elevated latency and login failure reports for {0} surfacing across {1} {2} threads.", brand, platName, topic);
                default:
                    return string.Format("Reviewers on {0} flagged quality and safety variance in {1}'s recent {2} release.", platName, brand, topic);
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
