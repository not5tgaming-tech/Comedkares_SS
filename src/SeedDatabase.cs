using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace SocialSync
{
    public static class DatabaseSeeder
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public static void Seed(string seedDir, string dbPath, string schemaPath, bool forceReset)
        {
            if (forceReset && File.Exists(dbPath))
            {
                File.Delete(dbPath);
            }

            string schemaSql = File.ReadAllText(schemaPath, Encoding.UTF8);
            using (var db = new SqliteDb(dbPath))
            {
                db.Execute(schemaSql);

                if (!forceReset)
                {
                    var row = db.QuerySingle("SELECT COUNT(*) AS cnt FROM platforms");
                    if (row != null && Convert.ToInt64(row["cnt"]) > 0)
                    {
                        Console.WriteLine("Database already seeded at " + dbPath);
                        return;
                    }
                }

                db.Execute("BEGIN TRANSACTION;");
                try
                {
                    ClearTables(db);
                    int pCount = SeedPlatforms(db, Path.Combine(seedDir, "platforms.json"));
                    int lCount = SeedLocations(db, Path.Combine(seedDir, "locations.json"));
                    int tCount = SeedTrends(db, Path.Combine(seedDir, "trends.json"));
                    int prCount = SeedPredictions(db, Path.Combine(seedDir, "predictions.json"));

                    int postCount = 0;
                    for (int part = 1; part <= 4; part++)
                    {
                        string pFile = Path.Combine(seedDir, "posts_part" + part + ".json");
                        if (File.Exists(pFile)) postCount += SeedPosts(db, pFile);
                    }

                    int threatCount = 0;
                    for (int part = 1; part <= 2; part++)
                    {
                        string tFile = Path.Combine(seedDir, "threats_part" + part + ".json");
                        if (File.Exists(tFile)) threatCount += SeedThreats(db, tFile);
                    }

                    db.Execute("COMMIT;");
                    Console.WriteLine(string.Format(
                        "Seeded SQLite DB ({0}): {1} platforms, {2} locations, {3} trends, {4} predictions, {5} posts, {6} threats.",
                        dbPath, pCount, lCount, tCount, prCount, postCount, threatCount));
                }
                catch
                {
                    db.Execute("ROLLBACK;");
                    throw;
                }
            }
        }

        private static void ClearTables(SqliteDb db)
        {
            db.Execute("DELETE FROM threats;");
            db.Execute("DELETE FROM posts;");
            db.Execute("DELETE FROM predictions;");
            db.Execute("DELETE FROM trends;");
            db.Execute("DELETE FROM locations;");
            db.Execute("DELETE FROM platforms;");
        }

        private static List<Dictionary<string, object>> ReadArray(string filePath)
        {
            string raw = File.ReadAllText(filePath, Encoding.UTF8);
            var arr = Json.Deserialize<object[]>(raw);
            var list = new List<Dictionary<string, object>>(arr.Length);
            foreach (var item in arr)
            {
                list.Add((Dictionary<string, object>)item);
            }
            return list;
        }

        private static string Str(Dictionary<string, object> d, string key)
        {
            object val;
            if (!d.TryGetValue(key, out val) || val == null) return null;
            return Convert.ToString(val);
        }

        private static long Int64(Dictionary<string, object> d, string key)
        {
            object val;
            if (!d.TryGetValue(key, out val) || val == null) return 0L;
            return Convert.ToInt64(val);
        }

        private static double Dbl(Dictionary<string, object> d, string key)
        {
            object val;
            if (!d.TryGetValue(key, out val) || val == null) return 0.0;
            return Convert.ToDouble(val);
        }

        private static bool Bool(Dictionary<string, object> d, string key)
        {
            object val;
            if (!d.TryGetValue(key, out val) || val == null) return false;
            return Convert.ToBoolean(val);
        }

        private static int SeedPlatforms(SqliteDb db, string path)
        {
            var rows = ReadArray(path);
            const string sql = @"INSERT INTO platforms (id, slug, name, category, brand_color, is_active, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?);";
            foreach (var r in rows)
            {
                db.ExecuteNonQuery(sql,
                    Str(r, "id"), Str(r, "slug"), Str(r, "name"), Str(r, "category"),
                    Str(r, "brand_color"), Bool(r, "is_active") ? 1 : 0, Str(r, "created_at"));
            }
            return rows.Count;
        }

        private static int SeedLocations(SqliteDb db, string path)
        {
            var rows = ReadArray(path);
            const string sql = @"INSERT INTO locations (id, city, country, country_name, region, latitude, longitude, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?);";
            foreach (var r in rows)
            {
                db.ExecuteNonQuery(sql,
                    Str(r, "id"), Str(r, "city"), Str(r, "country"), Str(r, "country_name"),
                    Str(r, "region"), Dbl(r, "latitude"), Dbl(r, "longitude"), Str(r, "created_at"));
            }
            return rows.Count;
        }

        private static int SeedTrends(SqliteDb db, string path)
        {
            var rows = ReadArray(path);
            const string sql = @"INSERT INTO trends (id, name, topic, hashtag, platform_id, location_id, volume, growth_percent, sentiment_score, status, first_seen_at, last_seen_at, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);";
            foreach (var r in rows)
            {
                db.ExecuteNonQuery(sql,
                    Str(r, "id"), Str(r, "name"), Str(r, "topic"), Str(r, "hashtag"),
                    Str(r, "platform_id"), Str(r, "location_id"), Int64(r, "volume"),
                    Dbl(r, "growth_percent"), Dbl(r, "sentiment_score"), Str(r, "status"),
                    Str(r, "first_seen_at"), Str(r, "last_seen_at"), Str(r, "created_at"));
            }
            return rows.Count;
        }

        private static int SeedPredictions(SqliteDb db, string path)
        {
            var rows = ReadArray(path);
            const string sql = @"INSERT INTO predictions (id, trend_id, platform_id, location_id, prediction_type, predicted_value, confidence, direction, horizon_days, model_version, generated_at, target_date, explanation)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);";
            foreach (var r in rows)
            {
                db.ExecuteNonQuery(sql,
                    Str(r, "id"), Str(r, "trend_id"), Str(r, "platform_id"), Str(r, "location_id"),
                    Str(r, "prediction_type"), Dbl(r, "predicted_value"), Dbl(r, "confidence"),
                    Str(r, "direction"), Int64(r, "horizon_days"), Str(r, "model_version"),
                    Str(r, "generated_at"), Str(r, "target_date"), Str(r, "explanation"));
            }
            return rows.Count;
        }

        private static int SeedPosts(SqliteDb db, string path)
        {
            var rows = ReadArray(path);
            const string sql = @"INSERT INTO posts (id, platform_id, location_id, trend_id, author_name, author_handle, text, language, sentiment, published_at, likes, comments, shares, hashtags_json, is_flagged, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);";
            foreach (var r in rows)
            {
                object hashtagsObj;
                string hashtagsJson = "[]";
                if (r.TryGetValue("hashtags", out hashtagsObj) && hashtagsObj != null)
                {
                    hashtagsJson = Json.Serialize(hashtagsObj);
                }

                db.ExecuteNonQuery(sql,
                    Str(r, "id"), Str(r, "platform_id"), Str(r, "location_id"), Str(r, "trend_id"),
                    Str(r, "author_name"), Str(r, "author_handle"), Str(r, "text"), Str(r, "language"),
                    Str(r, "sentiment"), Str(r, "published_at"), Int64(r, "likes"), Int64(r, "comments"),
                    Int64(r, "shares"), hashtagsJson, Bool(r, "is_flagged") ? 1 : 0, Str(r, "created_at"));
            }
            return rows.Count;
        }

        private static int SeedThreats(SqliteDb db, string path)
        {
            var rows = ReadArray(path);
            const string sql = @"INSERT INTO threats (id, type, title, description, platform_id, location_id, trend_id, post_id, severity, confidence, status, detected_at, updated_at, assigned_to, created_at, evidence_hash)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);";
            using (var sha = SHA256.Create())
            {
                foreach (var r in rows)
                {
                    string id = Str(r, "id");
                    string type = Str(r, "type");
                    string title = Str(r, "title");
                    string platformId = Str(r, "platform_id");
                    string severity = Str(r, "severity");
                    string detectedAt = Str(r, "detected_at");
                    string canonical = string.Join("|", new[] { id, type, title, platformId, severity, detectedAt });
                    byte[] hashBytes = sha.ComputeHash(Encoding.UTF8.GetBytes(canonical));
                    var sb = new StringBuilder(64);
                    foreach (byte b in hashBytes) sb.Append(b.ToString("x2"));

                    db.ExecuteNonQuery(sql,
                        id, type, title, Str(r, "description"),
                        platformId, Str(r, "location_id"), Str(r, "trend_id"), Str(r, "post_id"),
                        severity, Dbl(r, "confidence"), Str(r, "status"),
                        detectedAt, Str(r, "updated_at"), Str(r, "assigned_to"),
                        Str(r, "created_at"), sb.ToString());
                }
            }
            return rows.Count;
        }
    }

#if SEED_MAIN
    public static class Program
    {
        public static int Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string seedDir = args.Length > 0 ? args[0] : Path.Combine(baseDir, "seed_data");
            string dbPath = args.Length > 1 ? args[1] : Path.Combine(baseDir, "social_sync.db");
            string schemaPath = Path.Combine(baseDir, "schema.sql");
            bool force = Array.Exists(args, a => string.Equals(a, "--force", StringComparison.OrdinalIgnoreCase));
            DatabaseSeeder.Seed(seedDir, dbPath, schemaPath, force);
            return 0;
        }
    }
#endif
}
