using System;

namespace SocialSync
{
    public static class RandomSocialActivity
    {
        private static readonly object GenerationGate = new object();

        public static void Generate(SqliteDb db, string platformSlug = null, string[] preferredTopics = null)
        {
            lock (GenerationGate) GenerateLocked(db, platformSlug, preferredTopics);
        }

        private static void GenerateLocked(SqliteDb db, string platformSlug, string[] preferredTopics)
        {
            var random = new Random(Guid.NewGuid().GetHashCode());
            var platforms = string.IsNullOrEmpty(platformSlug)
                ? db.Query("SELECT id FROM platforms WHERE is_active = 1")
                : db.Query("SELECT id FROM platforms WHERE is_active = 1 AND slug = ?", platformSlug);
            var locations = db.Query("SELECT id FROM locations");
            var trends = string.IsNullOrEmpty(platformSlug)
                ? db.Query("SELECT id, platform_id, location_id, topic FROM trends")
                : db.Query("SELECT t.id, t.platform_id, t.location_id, t.topic FROM trends t JOIN platforms p ON p.id = t.platform_id WHERE p.slug = ?", platformSlug);
            var posts = string.IsNullOrEmpty(platformSlug)
                ? db.Query("SELECT id, trend_id FROM posts")
                : db.Query("SELECT ps.id, ps.trend_id FROM posts ps JOIN platforms p ON p.id = ps.platform_id WHERE p.slug = ?", platformSlug);
            if (platforms.Count == 0 || locations.Count == 0)
                throw new InvalidOperationException("Seed social analytics data first.");
            string[] topics = { "community gardening", "coffee tasting", "digital art", "cycling routes",
                "indie games", "book clubs", "local food festivals", "photography walks" };
            if (preferredTopics != null && preferredTopics.Length > 0)
            {
                topics = preferredTopics;
                var matching = trends.FindAll(t => Array.Exists(preferredTopics,
                    topic => string.Equals(topic, Convert.ToString(t["topic"]), StringComparison.OrdinalIgnoreCase)));
                if (matching.Count > 0)
                {
                    trends = matching;
                    var ids = new System.Collections.Generic.HashSet<string>();
                    foreach (var trend in trends) ids.Add(Convert.ToString(trend["id"]));
                    var matchingPosts = posts.FindAll(p => ids.Contains(Convert.ToString(p["trend_id"])));
                    if (matchingPosts.Count > 0) posts = matchingPosts;
                }
            }
            string[] names = { "Alex Reed", "Morgan Lane", "Taylor Brooks", "Jamie Park", "Casey Ellis" };
            db.Execute("BEGIN IMMEDIATE");
            try
            {
                // Include each type once, then randomize the remaining two actions.
                int[] actions = { 0, 1, 2, random.Next(3), random.Next(3) };
                for (int i = actions.Length - 1; i > 0; i--)
                {
                    int j = random.Next(i + 1);
                    int temporary = actions[i];
                    actions[i] = actions[j];
                    actions[j] = temporary;
                }
                for (int i = 0; i < actions.Length; i++)
                {
                    string now = DateTime.UtcNow.AddMilliseconds(i).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
                    int action = actions[i];
                    if ((action == 0 && trends.Count == 0) || (action == 2 && posts.Count == 0)) action = 1;
                    if (action == 0)
                    {
                        var trend = trends[random.Next(trends.Count)];
                        db.ExecuteNonQuery(@"INSERT INTO posts
                            (id,platform_id,location_id,trend_id,author_name,text,language,sentiment,published_at,likes,comments,shares,hashtags_json,is_flagged,created_at)
                            VALUES (?,?,?,?,?,?,'en',?,?,?,?,?,'[]',0,?)",
                            "random_" + Guid.NewGuid().ToString("N"), trend["platform_id"], trend["location_id"],
                            trend["id"], names[random.Next(names.Length)], "Sharing ideas about " + trend["topic"] + " today.",
                            new[] { "positive", "neutral", "negative" }[random.Next(3)], now,
                            random.Next(1, 250), random.Next(0, 35), random.Next(0, 20), now);
                    }
                    else if (action == 1)
                    {
                        string topic = topics[random.Next(topics.Length)];
                        string trendId = "randomtrend_" + Guid.NewGuid().ToString("N");
                        object platform = platforms[random.Next(platforms.Count)]["id"];
                        object location = locations[random.Next(locations.Count)]["id"];
                        int volume = random.Next(500, 50000);
                        double growth = Math.Round(random.NextDouble() * 80 + 5, 2);
                        db.ExecuteNonQuery(@"INSERT INTO trends
                            (id,name,topic,hashtag,platform_id,location_id,volume,growth_percent,sentiment_score,status,first_seen_at,last_seen_at,created_at)
                            VALUES (?,?,?,?,?,?,?,?,?,'emerging',?,?,?)",
                            trendId, topic, topic, "#" + topic.Replace(" ", ""),
                            platform, location, volume, growth,
                            Math.Round(random.NextDouble() * 0.8 + 0.1, 3), now, now, now);
                        // A derived forecast supplies the existing suggestions panel.
                        db.ExecuteNonQuery(@"INSERT INTO predictions
                            (id,trend_id,platform_id,location_id,prediction_type,predicted_value,confidence,direction,horizon_days,model_version,generated_at,target_date,explanation)
                            VALUES (?,?,?,?,'trend_growth',?,?,'up',7,'synthetic-demo',?,?,?)",
                            "randomprediction_" + Guid.NewGuid().ToString("N"), trendId, platform, location,
                            Math.Round(volume * (1 + growth / 100), 2), 0.75, now,
                            DateTime.UtcNow.AddDays(7).ToString("yyyy-MM-dd"), "Synthetic forecast for " + topic + ".");
                    }
                    else
                    {
                        db.ExecuteNonQuery("UPDATE posts SET likes = likes + ?, comments = comments + ?, shares = shares + ? WHERE id = ?",
                            random.Next(1, 50), random.Next(0, 10), random.Next(0, 8), posts[random.Next(posts.Count)]["id"]);
                    }
                }
                db.Execute("COMMIT");
            }
            catch
            {
                db.Execute("ROLLBACK");
                throw;
            }
        }
    }
}
