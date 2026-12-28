using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace SocialSync
{
    public static class SocialSyncServer
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private static SqliteDb _db;
        private static string _staticDir;
        private static int _initialPageServed;

        private static readonly Dictionary<string, string[]> SegmentTopics = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "creator", new[] { "creator economy", "streaming culture", "indie games", "travel planning" } },
            { "branding", new[] { "sustainable packaging", "circular fashion", "coffee trends", "plant-based food" } },
            { "startups", new[] { "AI assistants", "open source", "privacy tools", "climate tech" } },
            { "students", new[] { "digital wellness", "personal finance", "AI assistants", "open source" } }
        };

        private static readonly Dictionary<string, string> SegmentLabels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { "all", "All audiences" },
            { "creator", "Content Creator" },
            { "branding", "Brands" },
            { "startups", "Startups" },
            { "students", "Students" }
        };

        private static readonly string[] CoreAppSlugs = new[] { "youtube", "x", "reddit", "instagram" };

        // Valid Lucide UI icon names (lucide@latest removed brand logos like instagram/youtube/facebook)
        private static readonly Dictionary<string, string> PlatformIcons = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { "instagram", "camera" },
            { "youtube", "play-circle" },
            { "facebook", "share-2" },
            { "whatsapp", "message-circle" },
            { "snapchat", "ghost" },
            { "linkedin", "briefcase" },
            { "x", "at-sign" },
            { "tiktok", "video" },
            { "reddit", "message-square" },
            { "discord", "messages-square" },
            { "telegram", "send" },
            { "github", "code-2" },
            { "stack-overflow", "terminal" },
            { "substack", "newspaper" },
            { "medium", "book-open" },
            { "quora", "help-circle" },
            { "hacker-news", "flame" },
            { "product-hunt", "rocket" },
            { "pinterest", "bookmark" },
            { "twitch", "tv" },
            { "threads", "hash" },
            { "bluesky", "cloud" },
            { "mastodon", "globe" },
            { "tumblr", "file-text" },
            { "behance", "palette" },
            { "dribbble", "sparkles" },
            { "google-reviews", "star" },
            { "trustpilot", "shield-check" },
            { "yelp", "map-pin" },
            { "podcasts", "radio" }
        };

        private static readonly Dictionary<string, string> ThreatTypeLabels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { "scam_phishing", "Scams & Phishing" },
            { "manipulation_spam", "Misinformation & Spam" },
            { "platform_risk", "Privacy & Platform Risk" },
            { "phishing", "Phishing" },
            { "brand_impersonation", "Brand Impersonation" },
            { "misinformation", "Misinformation" },
            { "data_privacy", "Data Privacy" },
            { "service_outage", "Service Outage" },
            { "product_safety", "Product Safety" },
            { "scam_offer", "Scam Offer" },
            { "coordinated_spam", "Coordinated Spam" }
        };

        private static readonly Dictionary<string, string[]> ThreatCategoryGroups = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "scam_phishing", new[] { "phishing", "brand_impersonation", "scam_offer" } },
            { "manipulation_spam", new[] { "misinformation", "coordinated_spam" } },
            { "platform_risk", new[] { "data_privacy", "product_safety", "service_outage" } }
        };

        public static int Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            int port = 8080;
            string dbPath = Path.Combine(baseDir, "social_sync.db");
            string seedDir = Path.Combine(baseDir, "seed_data");
            string schemaPath = Path.Combine(baseDir, "schema.sql");
            _staticDir = Path.Combine(baseDir, "static");

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--port" && i + 1 < args.Length) int.TryParse(args[++i], out port);
                else if (args[i] == "--db" && i + 1 < args.Length) dbPath = args[++i];
                else if (args[i] == "--static" && i + 1 < args.Length) _staticDir = args[++i];
                else if (args[i] == "--seed" && i + 1 < args.Length) seedDir = args[++i];
            }

            string envPort = Environment.GetEnvironmentVariable("PORT");
            if (!string.IsNullOrEmpty(envPort)) int.TryParse(envPort, out port);

            if (!File.Exists(dbPath) || new FileInfo(dbPath).Length == 0)
            {
                DatabaseSeeder.Seed(seedDir, dbPath, schemaPath, false);
            }

            _db = new SqliteDb(dbPath);
            EnsureLastSeenBaseline();

            var listener = new TcpListener(IPAddress.Any, port);
            listener.Start();

            Console.WriteLine(string.Format("Social Sync server listening on http://localhost:{0}/", port));
            Console.WriteLine("Database: " + dbPath);
            Console.WriteLine("Static dir: " + _staticDir);

            using (var stopEvent = new ManualResetEvent(false))
            {
                Console.CancelKeyPress += (s, e) =>
                {
                    e.Cancel = true;
                    stopEvent.Set();
                };
                AppDomain.CurrentDomain.ProcessExit += (s, e) =>
                {
                    try { _db.Execute("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { }
                };

                ThreadPool.QueueUserWorkItem(_ =>
                {
                    while (true)
                    {
                        try
                        {
                            var client = listener.AcceptTcpClient();
                            ThreadPool.QueueUserWorkItem(__ => HandleClient(client, port));
                        }
                        catch (SocketException) { break; }
                        catch (ObjectDisposedException) { break; }
                    }
                });

                stopEvent.WaitOne();
            }

            listener.Stop();
            try { _db.Execute("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { }
            _db.Dispose();
            return 0;
        }

        private sealed class SimpleResponse
        {
            private readonly NetworkStream _stream;
            public int StatusCode = 200;
            public string ContentType = "application/json; charset=utf-8";
            public readonly Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            private bool _sent;

            public SimpleResponse(NetworkStream stream)
            {
                _stream = stream;
            }

            public void Send(byte[] body)
            {
                if (_sent) return;
                _sent = true;
                byte[] payload = body ?? new byte[0];
                string statusText = StatusCode == 200 ? "OK"
                    : StatusCode == 204 ? "No Content"
                    : StatusCode == 404 ? "Not Found"
                    : StatusCode == 400 ? "Bad Request"
                    : "Internal Server Error";

                var sb = new StringBuilder();
                sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", StatusCode, statusText);
                sb.AppendFormat("Content-Type: {0}\r\n", ContentType);
                sb.AppendFormat("Content-Length: {0}\r\n", payload.Length);
                sb.Append("Connection: close\r\n");
                foreach (var kv in Headers)
                {
                    sb.AppendFormat("{0}: {1}\r\n", kv.Key, kv.Value);
                }
                sb.Append("\r\n");

                byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
                _stream.Write(headerBytes, 0, headerBytes.Length);
                if (payload.Length > 0)
                {
                    _stream.Write(payload, 0, payload.Length);
                }
                _stream.Flush();
            }
        }

        private static void HandleClient(TcpClient client, int port)
        {
            using (client)
            {
                client.ReceiveTimeout = 10000;
                client.SendTimeout = 10000;
                using (var stream = client.GetStream())
                {
                    var res = new SimpleResponse(stream);
                    AddCorsHeaders(res);
                    try
                    {
                        var reader = new StreamReader(stream, Encoding.ASCII, false, 4096, true);
                        string requestLine = reader.ReadLine();
                        if (string.IsNullOrWhiteSpace(requestLine)) return;

                        string line;
                        while (!string.IsNullOrEmpty(line = reader.ReadLine())) { }

                        string[] parts = requestLine.Split(' ');
                        if (parts.Length < 2)
                        {
                            WriteJson(res, 400, new Dictionary<string, object> { { "error", "Bad request" } });
                            return;
                        }

                        string method = parts[0].ToUpperInvariant();
                        string rawTarget = parts[1];

                        if (method == "OPTIONS")
                        {
                            res.StatusCode = 204;
                            res.Send(new byte[0]);
                            return;
                        }

                        var uri = new Uri("http://localhost:" + port + rawTarget);
                        string path = (uri.AbsolutePath ?? "/").TrimEnd('/');
                        if (string.IsNullOrEmpty(path)) path = "/";

                        var query = ParseQueryString(uri.Query);

                        if (path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                        {
                            DispatchApi(path.ToLowerInvariant(), query, res);
                        }
                        else
                        {
                            if (method == "GET" && (path == "/" || path.Equals("/index.html", StringComparison.OrdinalIgnoreCase)))
                            {
                                res.Headers["Cache-Control"] = "no-store";
                                if (Interlocked.Exchange(ref _initialPageServed, 1) == 1)
                                {
                                    var st = ReadLastSeenState();
                                    string v = Convert.ToString(st["view"]);
                                    string p = v == "threats" ? Convert.ToString(st["threat_app"]) : Convert.ToString(st["platform"]);
                                    string seg = Convert.ToString(st["segment"]);
                                    string tt = Convert.ToString(st["threat_category"]);
                                    RandomSocialActivity.Generate(_db, p, seg, v, tt);
                                }
                            }
                            ServeStatic(path, res);
                        }
                    }
                    catch (Exception ex)
                    {
                        try
                        {
                            WriteJson(res, 500, new Dictionary<string, object>
                            {
                                { "error", "Internal server error" },
                                { "message", ex.Message }
                            });
                        }
                        catch { }
                    }
                }
            }
        }

        private static NameValueCollection ParseQueryString(string query)
        {
            var nvc = new NameValueCollection(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(query)) return nvc;
            string trimmed = query.StartsWith("?") ? query.Substring(1) : query;
            if (string.IsNullOrEmpty(trimmed)) return nvc;
            foreach (string pair in trimmed.Split('&'))
            {
                if (string.IsNullOrEmpty(pair)) continue;
                int eq = pair.IndexOf('=');
                if (eq >= 0)
                {
                    string k = Uri.UnescapeDataString(pair.Substring(0, eq).Replace('+', ' '));
                    string v = Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                    nvc[k] = v;
                }
                else
                {
                    nvc[Uri.UnescapeDataString(pair.Replace('+', ' '))] = "";
                }
            }
            return nvc;
        }

        private static void AddCorsHeaders(SimpleResponse res)
        {
            res.Headers["Access-Control-Allow-Origin"] = "*";
            res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
            res.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        }

        private static void ServeStatic(string path, SimpleResponse res)
        {
            string rel = path == "/" ? "index.html" : path.TrimStart('/');
            rel = rel.Replace('/', Path.DirectorySeparatorChar);
            string fullPath = Path.GetFullPath(Path.Combine(_staticDir, rel));
            string staticRoot = Path.GetFullPath(_staticDir);

            if (!fullPath.StartsWith(staticRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
            {
                WriteJson(res, 404, new Dictionary<string, object> { { "error", "Not found" } });
                return;
            }

            string ext = Path.GetExtension(fullPath).ToLowerInvariant();
            string contentType = ext == ".html" ? "text/html; charset=utf-8"
                : ext == ".js" ? "application/javascript; charset=utf-8"
                : ext == ".css" ? "text/css; charset=utf-8"
                : ext == ".json" ? "application/json; charset=utf-8"
                : "application/octet-stream";

            byte[] bytes = File.ReadAllBytes(fullPath);
            res.StatusCode = 200;
            res.ContentType = contentType;
            res.Send(bytes);
        }

        private static void DispatchApi(string path, NameValueCollection q, SimpleResponse res)
        {
            res.Headers["Cache-Control"] = "no-store";
            switch (path)
            {
                case "/api/health":
                    WriteJson(res, 200, GetHealth());
                    break;
                case "/api/state":
                    WriteJson(res, 200, HandleState(q));
                    break;
                case "/api/live-feed":
                    WriteJson(res, 200, TriggerLiveFeed(q));
                    break;
                case "/api/filters":
                    WriteJson(res, 200, GetFilters());
                    break;
                case "/api/platforms":
                    WriteJson(res, 200, GetPlatforms());
                    break;
                case "/api/locations":
                    WriteJson(res, 200, GetLocations(q));
                    break;
                case "/api/summary":
                    WriteJson(res, 200, GetSummary(q));
                    break;
                case "/api/analytics/overview":
                    WriteJson(res, 200, GetOverviewAnalytics(q));
                    break;
                case "/api/analytics/discovery":
                    WriteJson(res, 200, GetDiscoveryAnalytics(q));
                    break;
                case "/api/analytics/threats":
                    WriteJson(res, 200, GetThreatAnalytics(q));
                    break;
                case "/api/posts":
                    WriteJson(res, 200, GetPosts(q));
                    break;
                case "/api/threats":
                    WriteJson(res, 200, GetThreats(q));
                    break;
                case "/api/trends":
                    WriteJson(res, 200, GetTrends(q));
                    break;
                case "/api/predictions":
                    WriteJson(res, 200, GetPredictions(q));
                    break;
                default:
                    WriteJson(res, 404, new Dictionary<string, object> { { "error", "Endpoint not found" }, { "path", path } });
                    break;
            }
        }

        private static void WriteJson(SimpleResponse res, int status, object payload)
        {
            string json = Json.Serialize(payload);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            res.StatusCode = status;
            res.ContentType = "application/json; charset=utf-8";
            res.Send(bytes);
        }

        private static string QStr(NameValueCollection q, string key, string fallback = "")
        {
            string val = q[key];
            return string.IsNullOrWhiteSpace(val) ? fallback : val.Trim();
        }

        private static int QInt(NameValueCollection q, string key, int fallback, int min, int max)
        {
            int parsed;
            if (!int.TryParse(QStr(q, key), out parsed)) return fallback;
            if (parsed < min) return min;
            if (parsed > max) return max;
            return parsed;
        }

        private static int TimeframeDays(string timeframe)
        {
            switch ((timeframe ?? "").ToLowerInvariant())
            {
                case "7d": return 7;
                case "30d": return 30;
                case "90d": return 90;
                case "180d": return 180;
                case "365d": return 365;
                default: return 0;
            }
        }

        private static void AppendWhere(List<string> clauses, List<object> args, string clause, params object[] values)
        {
            clauses.Add(clause);
            if (values != null) args.AddRange(values);
        }

        private static void ApplySegmentFilter(string segment, string topicExpr, List<string> clauses, List<object> args)
        {
            string[] topics;
            if (!string.IsNullOrEmpty(segment) && !string.Equals(segment, "all", StringComparison.OrdinalIgnoreCase) && SegmentTopics.TryGetValue(segment, out topics))
            {
                var ph = new string[topics.Length];
                for (int i = 0; i < topics.Length; i++)
                {
                    ph[i] = "?";
                    args.Add(topics[i]);
                }
                clauses.Add(topicExpr + " IN (" + string.Join(", ", ph) + ")");
            }
        }

        private static void ApplySegmentPostFilter(string segment, List<string> clauses, List<object> args)
        {
            string[] topics;
            if (!string.IsNullOrEmpty(segment) && !string.Equals(segment, "all", StringComparison.OrdinalIgnoreCase) && SegmentTopics.TryGetValue(segment, out topics))
            {
                var sub = new List<string>();
                foreach (var t in topics)
                {
                    sub.Add("(ps.text LIKE ? OR COALESCE(tr.topic, '') = ?)");
                    args.Add("%" + t + "%");
                    args.Add(t);
                }
                clauses.Add("(" + string.Join(" OR ", sub) + ")");
            }
        }

        private static void ApplySegmentThreatFilter(string segment, List<string> clauses, List<object> args)
        {
            string[] topics;
            if (!string.IsNullOrEmpty(segment) && !string.Equals(segment, "all", StringComparison.OrdinalIgnoreCase) && SegmentTopics.TryGetValue(segment, out topics))
            {
                var sub = new List<string>();
                foreach (var t in topics)
                {
                    sub.Add("(th.description LIKE ? OR COALESCE(tr.topic, '') = ?)");
                    args.Add("%" + t + "%");
                    args.Add(t);
                }
                clauses.Add("(" + string.Join(" OR ", sub) + ")");
            }
        }

        private static string ComputePlatformPeakWindow(string platformSlug, string segment)
        {
            var clauses = new List<string> { "p.slug = ?", "ps.id NOT LIKE 'random_%'" };
            var args = new List<object> { platformSlug };
            ApplySegmentPostFilter(segment, clauses, args);

            var row = _db.QuerySingle(@"
                SELECT CAST(strftime('%H', ps.published_at) AS INTEGER) AS hr,
                       COUNT(*) AS cnt,
                       COALESCE(SUM(ps.likes + ps.comments * 2 + ps.shares * 2), 0) AS eng
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                LEFT JOIN trends tr ON tr.id = ps.trend_id
                WHERE " + string.Join(" AND ", clauses) + @"
                GROUP BY hr
                ORDER BY eng DESC, cnt DESC, hr ASC
                LIMIT 1", args.ToArray());

            if (row == null || row["hr"] == null)
            {
                row = _db.QuerySingle(@"
                    SELECT CAST(strftime('%H', ps.published_at) AS INTEGER) AS hr,
                           COUNT(*) AS cnt,
                           COALESCE(SUM(ps.likes + ps.comments * 2 + ps.shares * 2), 0) AS eng
                    FROM posts ps JOIN platforms p ON p.id = ps.platform_id
                    WHERE p.slug = ?
                    GROUP BY hr ORDER BY eng DESC, cnt DESC, hr ASC LIMIT 1", platformSlug);
            }

            if (row == null || row["hr"] == null) return "N/A";
            int hr = Convert.ToInt32(row["hr"]);
            return string.Format("{0:00}:00 – {1:00}:00 UTC", hr, (hr + 2) % 24);
        }

        private static void EnsureLastSeenBaseline()
        {
            _db.Execute(@"CREATE TABLE IF NOT EXISTS ui_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );");

            var liveCountRow = _db.QuerySingle("SELECT COUNT(*) AS cnt FROM posts WHERE id LIKE 'random_%'");
            long livePosts = liveCountRow != null ? Convert.ToInt64(liveCountRow["cnt"]) : 0L;
            if (livePosts == 0)
            {
                // Advance past the initial 800-post seed baseline so the dashboard always opens on live-fed data
                string[] seedApps = new[] { "youtube", "x", "reddit", "instagram" };
                string[] seedSegs = new[] { "creator", "startups", "branding", "students" };
                for (int i = 0; i < seedApps.Length; i++)
                {
                    RandomSocialActivity.Generate(_db, seedApps[i], seedSegs[i], "apps", "all");
                }
                RandomSocialActivity.Generate(_db, "global", "all", "overview", "all");
            }
        }

        private static Dictionary<string, object> ReadLastSeenState()
        {
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string updatedAt = DateTime.UtcNow.ToString("o");
            try
            {
                var rows = _db.Query("SELECT key, value, updated_at FROM ui_state");
                foreach (var r in rows)
                {
                    string k = Convert.ToString(r["key"]);
                    map[k] = Convert.ToString(r["value"]);
                    if (k == "last_headline" && r["updated_at"] != null)
                        updatedAt = Convert.ToString(r["updated_at"]);
                }
            }
            catch { }

            string val;
            return new Dictionary<string, object>
            {
                { "view", map.TryGetValue("last_view", out val) && !string.IsNullOrEmpty(val) ? val : "overview" },
                { "platform", map.TryGetValue("platform", out val) && !string.IsNullOrEmpty(val) ? val : "global" },
                { "segment", map.TryGetValue("segment", out val) && !string.IsNullOrEmpty(val) ? val : "all" },
                { "threat_app", map.TryGetValue("threat_app", out val) && !string.IsNullOrEmpty(val) ? val : "all" },
                { "threat_category", map.TryGetValue("threat_category", out val) && !string.IsNullOrEmpty(val) ? val : "all" },
                { "last_headline", map.TryGetValue("last_headline", out val) ? val : "" },
                { "updated_at", updatedAt }
            };
        }

        private static Dictionary<string, object> HandleState(NameValueCollection q)
        {
            string now = DateTime.UtcNow.ToString("o");
            var keys = new Dictionary<string, string>
            {
                { "view", "last_view" },
                { "platform", "platform" },
                { "segment", "segment" },
                { "threat_app", "threat_app" },
                { "threat_category", "threat_category" }
            };
            bool wrote = false;
            foreach (var kv in keys)
            {
                string v = q[kv.Key];
                if (!string.IsNullOrEmpty(v))
                {
                    _db.ExecuteNonQuery("INSERT OR REPLACE INTO ui_state (key, value, updated_at) VALUES (?, ?, ?)", kv.Value, v, now);
                    wrote = true;
                }
            }
            if (wrote)
            {
                try { _db.Execute("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { }
            }
            var st = ReadLastSeenState();
            st["total_posts"] = Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM posts")["c"]);
            st["total_trends"] = Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM trends")["c"]);
            st["total_threats"] = Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM threats")["c"]);
            return st;
        }

        private static Dictionary<string, object> TriggerLiveFeed(NameValueCollection q)
        {
            string platform = QStr(q, "platform", "global");
            string segment = QStr(q, "segment", "all");
            string view = QStr(q, "view", "overview");
            string threatType = QStr(q, "threat_type", QStr(q, "type", "all"));
            return RandomSocialActivity.Generate(_db, platform, segment, view, threatType);
        }

        private static Dictionary<string, object> GetDatabaseTotals()
        {
            return new Dictionary<string, object>
            {
                { "platforms", Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM platforms")["c"]) },
                { "locations", Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM locations")["c"]) },
                { "trends", Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM trends")["c"]) },
                { "predictions", Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM predictions")["c"]) },
                { "posts", Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM posts")["c"]) },
                { "threats", Convert.ToInt64(_db.QuerySingle("SELECT COUNT(*) c FROM threats")["c"]) }
            };
        }

        private static Dictionary<string, object> GetHealth()
        {
            return new Dictionary<string, object>
            {
                { "status", "ok" },
                { "database", "sqlite" },
                { "timestamp", DateTime.UtcNow.ToString("o") },
                { "counts", GetDatabaseTotals() }
            };
        }

        private static Dictionary<string, object> GetFilters()
        {
            var platforms = _db.Query(@"
                SELECT p.id, p.slug, p.name, p.category, p.brand_color,
                       COALESCE((SELECT COUNT(*) FROM posts ps WHERE ps.platform_id = p.id), 0) AS post_count,
                       COALESCE((SELECT SUM(volume) FROM trends t WHERE t.platform_id = p.id), 0) AS total_volume
                FROM platforms p
                WHERE p.is_active = 1 AND p.slug IN ('youtube', 'x', 'reddit', 'instagram')
                ORDER BY CASE p.slug WHEN 'youtube' THEN 1 WHEN 'x' THEN 2 WHEN 'reddit' THEN 3 WHEN 'instagram' THEN 4 ELSE 5 END");

            var regions = _db.Query(@"
                SELECT l.region, COUNT(DISTINCT l.id) AS location_count, COUNT(th.id) AS threat_count
                FROM locations l
                LEFT JOIN threats th ON th.location_id = l.id
                GROUP BY l.region
                ORDER BY threat_count DESC, l.region ASC");

            var threatTypes = new List<Dictionary<string, object>>();
            foreach (var grp in ThreatCategoryGroups)
            {
                var ph = string.Join(",", Array.ConvertAll(grp.Value, _ => "?"));
                var cntRow = _db.QuerySingle("SELECT COUNT(*) AS cnt FROM threats WHERE type IN (" + ph + ")", grp.Value);
                threatTypes.Add(new Dictionary<string, object>
                {
                    { "type", grp.Key },
                    { "label", ThreatTypeLabels[grp.Key] },
                    { "count", cntRow != null ? cntRow["cnt"] : 0L }
                });
            }

            var segments = new List<Dictionary<string, object>>();
            foreach (var kv in SegmentLabels)
            {
                segments.Add(new Dictionary<string, object>
                {
                    { "id", kv.Key },
                    { "label", kv.Value },
                    { "topics", kv.Key == "all" ? new string[0] : SegmentTopics[kv.Key] }
                });
            }

            return new Dictionary<string, object>
            {
                { "platforms", platforms },
                { "regions", regions },
                { "threat_types", threatTypes },
                { "severities", new[] { "critical", "high", "medium", "low" } },
                { "statuses", new[] { "open", "investigating", "mitigated", "dismissed" } },
                { "segments", segments }
            };
        }

        private static Dictionary<string, object> GetPlatforms()
        {
            var rows = _db.Query(@"
                SELECT p.id, p.slug, p.name, p.category, p.brand_color, p.is_active, p.created_at,
                       COALESCE((SELECT COUNT(*) FROM trends t WHERE t.platform_id = p.id), 0) AS trend_count,
                       COALESCE((SELECT SUM(volume) FROM trends t WHERE t.platform_id = p.id), 0) AS total_volume,
                       COALESCE((SELECT COUNT(*) FROM posts ps WHERE ps.platform_id = p.id), 0) AS post_count,
                       COALESCE((SELECT SUM(likes + comments + shares) FROM posts ps WHERE ps.platform_id = p.id), 0) AS total_engagement,
                       COALESCE((SELECT COUNT(*) FROM threats th WHERE th.platform_id = p.id), 0) AS threat_count
                FROM platforms p
                ORDER BY post_count DESC, total_engagement DESC, p.name ASC");

            return new Dictionary<string, object> { { "items", rows }, { "total", rows.Count } };
        }

        private static Dictionary<string, object> GetLocations(NameValueCollection q)
        {
            var clauses = new List<string>();
            var args = new List<object>();
            string region = QStr(q, "region");
            string country = QStr(q, "country");
            string search = QStr(q, "q");

            if (!string.IsNullOrEmpty(region) && !string.Equals(region, "all", StringComparison.OrdinalIgnoreCase))
                AppendWhere(clauses, args, "l.region = ?", region);
            if (!string.IsNullOrEmpty(country) && !string.Equals(country, "all", StringComparison.OrdinalIgnoreCase))
                AppendWhere(clauses, args, "(l.country = ? OR l.country_name = ?)", country, country);
            if (!string.IsNullOrEmpty(search))
            {
                string pat = "%" + search + "%";
                AppendWhere(clauses, args, "(l.city LIKE ? OR l.country_name LIKE ? OR l.region LIKE ?)", pat, pat, pat);
            }

            string whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";
            var rows = _db.Query(@"
                SELECT l.id, l.city, l.country, l.country_name, l.region, l.latitude, l.longitude, l.created_at,
                       COALESCE((SELECT COUNT(*) FROM posts ps WHERE ps.location_id = l.id), 0) AS post_count,
                       COALESCE((SELECT COUNT(*) FROM trends tr WHERE tr.location_id = l.id), 0) AS trend_count,
                       COALESCE((SELECT COUNT(*) FROM threats th WHERE th.location_id = l.id), 0) AS threat_count
                FROM locations l " + whereSql + " ORDER BY threat_count DESC, post_count DESC, l.city ASC", args.ToArray());

            return new Dictionary<string, object> { { "items", rows }, { "total", rows.Count } };
        }

        private static Dictionary<string, object> GetSummary(NameValueCollection q)
        {
            string platform = QStr(q, "platform", "global");
            string segment = QStr(q, "segment", "all");
            int days = TimeframeDays(QStr(q, "timeframe", "all"));

            var postClauses = new List<string>();
            var postArgs = new List<object>();
            var trendClauses = new List<string>();
            var trendArgs = new List<object>();
            var threatClauses = new List<string>();
            var threatArgs = new List<object>();

            if (!string.IsNullOrEmpty(platform) && !string.Equals(platform, "global", StringComparison.OrdinalIgnoreCase) && !string.Equals(platform, "all", StringComparison.OrdinalIgnoreCase))
            {
                AppendWhere(postClauses, postArgs, "p.slug = ?", platform);
                AppendWhere(trendClauses, trendArgs, "p.slug = ?", platform);
                AppendWhere(threatClauses, threatArgs, "p.slug = ?", platform);
            }

            ApplySegmentPostFilter(segment, postClauses, postArgs);
            ApplySegmentFilter(segment, "tr.topic", trendClauses, trendArgs);
            ApplySegmentThreatFilter(segment, threatClauses, threatArgs);

            if (days > 0)
            {
                AppendWhere(postClauses, postArgs, "ps.published_at >= datetime((SELECT MAX(published_at) FROM posts), ?)", "-" + days + " days");
                AppendWhere(trendClauses, trendArgs, "tr.last_seen_at >= datetime((SELECT MAX(last_seen_at) FROM trends), ?)", "-" + days + " days");
                AppendWhere(threatClauses, threatArgs, "th.detected_at >= datetime((SELECT MAX(detected_at) FROM threats), ?)", "-" + days + " days");
            }

            string postWhere = postClauses.Count > 0 ? "WHERE " + string.Join(" AND ", postClauses) : "";
            string trendWhere = trendClauses.Count > 0 ? "WHERE " + string.Join(" AND ", trendClauses) : "";
            string threatWhere = threatClauses.Count > 0 ? "WHERE " + string.Join(" AND ", threatClauses) : "";

            var postStats = _db.QuerySingle(@"
                SELECT COUNT(*) AS total_posts,
                       COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS total_interactions,
                       COALESCE(SUM(ps.likes), 0) AS total_likes,
                       COALESCE(SUM(ps.comments), 0) AS total_comments,
                       COALESCE(SUM(ps.shares), 0) AS total_shares,
                       SUM(CASE WHEN ps.sentiment = 'positive' THEN 1 ELSE 0 END) AS positive_posts,
                       SUM(CASE WHEN ps.sentiment = 'neutral' THEN 1 ELSE 0 END) AS neutral_posts,
                       SUM(CASE WHEN ps.sentiment = 'negative' THEN 1 ELSE 0 END) AS negative_posts
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                LEFT JOIN trends tr ON tr.id = ps.trend_id " + postWhere, postArgs.ToArray());

            var trendStats = _db.QuerySingle(@"
                SELECT COUNT(*) AS active_trends,
                       COALESCE(SUM(tr.volume), 0) AS total_volume,
                       COALESCE(AVG(tr.growth_percent), 0) AS avg_growth,
                       COALESCE(AVG(pr.confidence), 0) AS avg_confidence
                FROM trends tr
                JOIN platforms p ON p.id = tr.platform_id
                LEFT JOIN predictions pr ON pr.trend_id = tr.id " + trendWhere, trendArgs.ToArray());

            var threatStats = _db.QuerySingle(@"
                SELECT COUNT(*) AS total_threats,
                       SUM(CASE WHEN th.status IN ('open', 'investigating') THEN 1 ELSE 0 END) AS active_threats,
                       SUM(CASE WHEN th.severity IN ('high', 'critical') AND th.status IN ('open', 'investigating') THEN 1 ELSE 0 END) AS high_risk_clusters,
                       SUM(CASE WHEN th.type IN ('phishing', 'brand_impersonation') THEN 1 ELSE 0 END) AS phishing_signals,
                       SUM(CASE WHEN th.type IN ('coordinated_spam', 'misinformation') THEN 1 ELSE 0 END) AS bot_coordination,
                       SUM(CASE WHEN LENGTH(th.evidence_hash) = 64 THEN 1 ELSE 0 END) AS verified_hashes,
                       COALESCE(AVG(th.confidence), 0) AS avg_threat_confidence,
                       COALESCE(SUM(CASE th.severity WHEN 'critical' THEN 100 WHEN 'high' THEN 75 WHEN 'medium' THEN 45 ELSE 20 END), 0) AS severity_weight_sum
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                LEFT JOIN trends tr ON tr.id = th.trend_id " + threatWhere, threatArgs.ToArray());

            long totalThreats = Convert.ToInt64(threatStats["total_threats"] ?? 0L);
            if (totalThreats == 0 && !string.IsNullOrEmpty(segment) && segment != "all")
            {
                // If a narrow platform+segment has 0 threats directly mentioning topic text, scope to platform or segment
                threatClauses.Clear();
                threatArgs.Clear();
                if (!string.IsNullOrEmpty(platform) && platform != "global" && platform != "all")
                    AppendWhere(threatClauses, threatArgs, "p.slug = ?", platform);
                threatWhere = threatClauses.Count > 0 ? "WHERE " + string.Join(" AND ", threatClauses) : "";
                threatStats = _db.QuerySingle(@"
                    SELECT COUNT(*) AS total_threats,
                           SUM(CASE WHEN th.status IN ('open', 'investigating') THEN 1 ELSE 0 END) AS active_threats,
                           SUM(CASE WHEN th.severity IN ('high', 'critical') AND th.status IN ('open', 'investigating') THEN 1 ELSE 0 END) AS high_risk_clusters,
                           SUM(CASE WHEN th.type IN ('phishing', 'brand_impersonation') THEN 1 ELSE 0 END) AS phishing_signals,
                           SUM(CASE WHEN th.type IN ('coordinated_spam', 'misinformation') THEN 1 ELSE 0 END) AS bot_coordination,
                           SUM(CASE WHEN LENGTH(th.evidence_hash) = 64 THEN 1 ELSE 0 END) AS verified_hashes,
                           COALESCE(AVG(th.confidence), 0) AS avg_threat_confidence,
                           COALESCE(SUM(CASE th.severity WHEN 'critical' THEN 100 WHEN 'high' THEN 75 WHEN 'medium' THEN 45 ELSE 20 END), 0) AS severity_weight_sum
                    FROM threats th
                    JOIN platforms p ON p.id = th.platform_id
                    LEFT JOIN trends tr ON tr.id = th.trend_id " + threatWhere, threatArgs.ToArray());
                totalThreats = Convert.ToInt64(threatStats["total_threats"] ?? 0L);
            }

            long verifiedHashes = Convert.ToInt64(threatStats["verified_hashes"] ?? 0L);
            long highRiskClusters = Convert.ToInt64(threatStats["high_risk_clusters"] ?? 0L);
            long activeThreats = Convert.ToInt64(threatStats["active_threats"] ?? 0L);
            double weightSum = Convert.ToDouble(threatStats["severity_weight_sum"] ?? 0.0);
            double avgSeverity = totalThreats > 0 ? (weightSum / totalThreats) : 0.0;
            double highRatio = totalThreats > 0 ? ((double)highRiskClusters / totalThreats) : 0.0;
            double activeRatio = totalThreats > 0 ? ((double)activeThreats / totalThreats) : 0.0;
            int threatScore = totalThreats > 0
                ? Math.Min(98, Math.Max(12, (int)Math.Round(avgSeverity * 0.65 + highRatio * 42.0 + activeRatio * 14.0)))
                : 0;
            if (highRiskClusters == 0 && threatScore >= 55) threatScore = 44;
            string riskLevel = threatScore >= 80 ? "CRITICAL" : threatScore >= 60 ? "HIGH" : threatScore >= 38 ? "MEDIUM" : "LOW";
            double integrityPct = totalThreats > 0 ? Math.Round(verifiedHashes * 100.0 / totalThreats, 1) : 100.0;

            var prioritySignals = _db.Query(@"
                SELECT * FROM (
                    SELECT th.id, th.title, th.type, th.severity, th.status, th.confidence, th.detected_at, th.evidence_hash,
                           p.name AS platform_name, p.slug AS platform_slug, l.city, l.region
                    FROM threats th
                    JOIN platforms p ON p.id = th.platform_id
                    JOIN locations l ON l.id = th.location_id
                    LEFT JOIN trends tr ON tr.id = th.trend_id " +
                    threatWhere + @"
                    ORDER BY CASE WHEN th.id LIKE 'randomthreat_%' THEN 0 ELSE 1 END,
                             th.detected_at DESC,
                             CASE th.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC
                    LIMIT 8
                )
                ORDER BY CASE WHEN id LIKE 'randomthreat_%' THEN 0 ELSE 1 END, detected_at DESC, RANDOM()
                LIMIT 4", threatArgs.ToArray());

            var platformDistribution = _db.Query(@"
                SELECT p.slug, p.name, p.brand_color, p.category,
                       COUNT(DISTINCT ps.id) AS posts,
                       COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS interactions
                FROM platforms p
                LEFT JOIN posts ps ON ps.platform_id = p.id
                GROUP BY p.id
                ORDER BY interactions DESC, posts DESC
                LIMIT 8");

            var locationHotspots = _db.Query(@"
                SELECT l.region, l.city, l.country_name,
                       COUNT(DISTINCT th.id) AS threat_count,
                       COUNT(DISTINCT ps.id) AS post_count
                FROM locations l
                LEFT JOIN threats th ON th.location_id = l.id
                LEFT JOIN posts ps ON ps.location_id = l.id
                GROUP BY l.id
                ORDER BY threat_count DESC, post_count DESC
                LIMIT 6");

            var topEvidence = prioritySignals.Count > 0 ? prioritySignals[0] : null;
            string evidenceId = topEvidence != null ? "SOC-" + Convert.ToString(topEvidence["id"]).ToUpperInvariant() : "SOC-NONE";
            string sha256 = topEvidence != null ? Convert.ToString(topEvidence["evidence_hash"]) : ComputeSha256("empty");

            double avgConf = Convert.ToDouble(trendStats["avg_confidence"] ?? 0.0);
            if (avgConf <= 0.0) avgConf = Convert.ToDouble(threatStats["avg_threat_confidence"] ?? 0.0);

            return new Dictionary<string, object>
            {
                { "db_totals", GetDatabaseTotals() },
                { "kpis", new Dictionary<string, object>
                    {
                        { "total_posts", postStats["total_posts"] ?? 0L },
                        { "total_interactions", postStats["total_interactions"] ?? 0L },
                        { "active_trends", trendStats["active_trends"] ?? 0L },
                        { "total_volume", trendStats["total_volume"] ?? 0L },
                        { "avg_confidence_pct", Math.Round(avgConf * 100.0, 1) },
                        { "total_threats", totalThreats },
                        { "active_threats", threatStats["active_threats"] ?? 0L }
                    }
                },
                { "sentiment_breakdown", new Dictionary<string, object>
                    {
                        { "positive", postStats["positive_posts"] ?? 0L },
                        { "neutral", postStats["neutral_posts"] ?? 0L },
                        { "negative", postStats["negative_posts"] ?? 0L }
                    }
                },
                { "platform_distribution", platformDistribution },
                { "location_hotspots", locationHotspots },
                { "cyber_layer", new Dictionary<string, object>
                    {
                        { "high_risk_clusters", threatStats["high_risk_clusters"] ?? 0L },
                        { "phishing_signals", threatStats["phishing_signals"] ?? 0L },
                        { "bot_coordination", threatStats["bot_coordination"] ?? 0L },
                        { "evidence_integrity_pct", integrityPct },
                        { "threat_score", threatScore },
                        { "risk_level", riskLevel },
                        { "priority_signals", prioritySignals },
                        { "latest_evidence", new Dictionary<string, object>
                            {
                                { "evidence_id", evidenceId },
                                { "sha256", sha256 },
                                { "threat_id", topEvidence != null ? topEvidence["id"] : null },
                                { "detected_at", topEvidence != null ? topEvidence["detected_at"] : null }
                            }
                        }
                    }
                }
            };
        }

        private static Dictionary<string, object> GetOverviewAnalytics(NameValueCollection q)
        {
            string platform = QStr(q, "platform", "global");
            string segment = QStr(q, "segment", "all");
            if (QStr(q, "live") == "1")
            {
                RandomSocialActivity.Generate(_db, platform, segment, QStr(q, "view", "overview"), "all");
            }
            bool isGlobal = string.IsNullOrEmpty(platform) || string.Equals(platform, "global", StringComparison.OrdinalIgnoreCase);

            var trendClauses = new List<string>();
            var trendArgs = new List<object>();
            var postClauses = new List<string>();
            var postArgs = new List<object>();

            Dictionary<string, object> selectedPlatform = null;
            if (!isGlobal)
            {
                selectedPlatform = _db.QuerySingle("SELECT id, slug, name, category, brand_color FROM platforms WHERE slug = ?", platform);
                if (selectedPlatform == null)
                {
                    isGlobal = true;
                }
                else
                {
                    AppendWhere(trendClauses, trendArgs, "p.slug = ?", platform);
                    AppendWhere(postClauses, postArgs, "p.slug = ?", platform);
                }
            }

            ApplySegmentFilter(segment, "tr.topic", trendClauses, trendArgs);
            ApplySegmentPostFilter(segment, postClauses, postArgs);

            string trendWhere = trendClauses.Count > 0 ? "WHERE " + string.Join(" AND ", trendClauses) : "";
            string postWhere = postClauses.Count > 0 ? "WHERE " + string.Join(" AND ", postClauses) : "";

            // Post KPIs directly reflect the exact (platform, segment) slice in the 800 posts
            var postKpis = _db.QuerySingle(@"
                SELECT COUNT(*) AS post_count,
                       COUNT(DISTINCT ps.trend_id) AS linked_trends,
                       COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS total_interactions,
                       COALESCE(SUM(ps.likes), 0) AS total_likes,
                       COALESCE(SUM(ps.comments), 0) AS total_comments,
                       COALESCE(SUM(ps.shares), 0) AS total_shares,
                       SUM(CASE WHEN ps.sentiment = 'positive' THEN 1 ELSE 0 END) AS pos_cnt,
                       SUM(CASE WHEN ps.sentiment = 'neutral' THEN 1 ELSE 0 END) AS neu_cnt,
                       SUM(CASE WHEN ps.sentiment = 'negative' THEN 1 ELSE 0 END) AS neg_cnt
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                LEFT JOIN trends tr ON tr.id = ps.trend_id " + postWhere, postArgs.ToArray());

            var trendKpis = _db.QuerySingle(@"
                SELECT COUNT(*) AS cnt,
                       COALESCE(SUM(tr.volume), 0) AS total_volume,
                       COALESCE(AVG(pr.confidence), 0) AS avg_conf
                FROM trends tr
                JOIN platforms p ON p.id = tr.platform_id
                LEFT JOIN predictions pr ON pr.trend_id = tr.id " + trendWhere, trendArgs.ToArray());

            long activeTrendCount = Convert.ToInt64(trendKpis["cnt"] ?? 0L);
            if (activeTrendCount == 0)
            {
                activeTrendCount = Convert.ToInt64(postKpis["linked_trends"] ?? 0L);
            }

            // Fallback ONLY for prediction confidence if a narrow platform+segment has 0 direct rows in trends
            double confidencePct = Math.Round(Convert.ToDouble(trendKpis["avg_conf"] ?? 0.0) * 100.0, 1);
            if (confidencePct <= 0.0)
            {
                var segPredRow = _db.QuerySingle(@"
                    SELECT COALESCE(AVG(pr.confidence), 0) AS avg_conf
                    FROM predictions pr
                    JOIN trends tr ON tr.id = pr.trend_id
                    JOIN platforms p ON p.id = pr.platform_id " +
                    (segment != "all" && SegmentTopics.ContainsKey(segment)
                        ? "WHERE tr.topic IN ('" + string.Join("','", SegmentTopics[segment]) + "')"
                        : (!isGlobal ? "WHERE p.slug = ?" : "")),
                    (segment != "all" || isGlobal) ? new object[0] : new object[] { platform });
                confidencePct = Math.Round(Convert.ToDouble(segPredRow["avg_conf"] ?? 0.72) * 100.0, 1);
            }

            // Popularity / Engagement Mix Chart from real posts in the (platform, segment) slice
            List<Dictionary<string, object>> popRows;
            if (isGlobal)
            {
                // Compare the 4 menu apps (YouTube, X, Reddit, Instagram) directly from SQLite posts
                var coreClauses = new List<string>(postClauses);
                var coreArgs = new List<object>(postArgs);
                coreClauses.Add("p.slug IN ('youtube', 'x', 'reddit', 'instagram')");
                string coreWhere = "WHERE " + string.Join(" AND ", coreClauses);

                popRows = _db.Query(@"
                    SELECT p.name AS label,
                           COUNT(ps.id) AS post_count,
                           COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS volume
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    LEFT JOIN trends tr ON tr.id = ps.trend_id " + coreWhere + @"
                    GROUP BY p.id
                    ORDER BY volume DESC, post_count DESC", coreArgs.ToArray());
            }
            else
            {
                popRows = _db.Query(@"
                    SELECT l.region AS label,
                           COUNT(ps.id) AS post_count,
                           COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS volume
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    JOIN locations l ON l.id = ps.location_id
                    LEFT JOIN trends tr ON tr.id = ps.trend_id " + postWhere + @"
                    GROUP BY l.region
                    ORDER BY volume DESC, post_count DESC
                    LIMIT 5", postArgs.ToArray());
            }

            // Category / Topic Demand Chart from real posts & trends in the active (platform, segment) slice
            var topicRows = new List<Dictionary<string, object>>();
            if (segment != "all" && SegmentTopics.ContainsKey(segment))
            {
                foreach (var topic in SegmentTopics[segment])
                {
                    string platCond = !isGlobal ? " AND p.slug = ?" : "";
                    var r = _db.QuerySingle(@"
                        SELECT COUNT(ps.id) AS post_count,
                               COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS volume,
                               COALESCE((SELECT ROUND(AVG(tr2.growth_percent), 1) FROM trends tr2 WHERE tr2.topic = ?), 0.0) AS avg_growth
                        FROM posts ps
                        JOIN platforms p ON p.id = ps.platform_id
                        LEFT JOIN trends tr ON tr.id = ps.trend_id
                        WHERE (ps.text LIKE ? OR COALESCE(tr.topic, '') = ?)" + platCond,
                        new object[] { topic, "%" + topic + "%", topic }.ConcatArray(!isGlobal ? new object[] { platform } : new object[0]));

                    if (Convert.ToInt64(r["post_count"] ?? 0L) > 0)
                    {
                        topicRows.Add(new Dictionary<string, object>
                        {
                            { "label", CultureInfo.InvariantCulture.TextInfo.ToTitleCase(topic) },
                            { "post_count", r["post_count"] ?? 0L },
                            { "volume", r["volume"] ?? 0L },
                            { "avg_growth", r["avg_growth"] ?? 0.0 }
                        });
                    }
                }
                if (topicRows.Count == 0)
                {
                    topicRows = _db.Query(@"
                        SELECT COALESCE(tr.topic, 'General') AS label,
                               COUNT(ps.id) AS post_count,
                               COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS volume,
                               ROUND(COALESCE(AVG(tr.growth_percent), 0.0), 1) AS avg_growth
                        FROM posts ps
                        JOIN platforms p ON p.id = ps.platform_id
                        LEFT JOIN trends tr ON tr.id = ps.trend_id " +
                        (!isGlobal ? "WHERE p.slug = ?" : "") + @"
                        GROUP BY label
                        ORDER BY volume DESC LIMIT 5",
                        !isGlobal ? new object[] { platform } : new object[0]);
                }
                topicRows.Sort((a, b) => Convert.ToInt64(b["post_count"]).CompareTo(Convert.ToInt64(a["post_count"])));
            }
            else
            {
                // Group all 20 DB topics into 5 clean content categories directly in SQLite
                var categories = new[]
                {
                    new { Name = "AI & Tech", Topics = new[] { "AI assistants", "open source", "privacy tools", "climate tech" } },
                    new { Name = "Creator & Media", Topics = new[] { "creator economy", "streaming culture", "indie games", "travel planning" } },
                    new { Name = "Lifestyle & Food", Topics = new[] { "plant-based food", "coffee trends", "urban gardening", "sustainable packaging" } },
                    new { Name = "Commerce & Home", Topics = new[] { "live commerce", "smart home", "circular fashion", "electric mobility" } },
                    new { Name = "Wellness & Finance", Topics = new[] { "digital wellness", "wearable health", "personal finance", "remote work" } }
                };

                foreach (var cat in categories)
                {
                    var sub = new List<string>();
                    var cArgs = new List<object>();
                    foreach (var t in cat.Topics)
                    {
                        sub.Add("(ps.text LIKE ? OR COALESCE(tr.topic, '') = ?)");
                        cArgs.Add("%" + t + "%");
                        cArgs.Add(t);
                    }
                    string platCond = !isGlobal ? " AND p.slug = ?" : "";
                    if (!isGlobal) cArgs.Add(platform);

                    var r = _db.QuerySingle(@"
                        SELECT COUNT(ps.id) AS post_count,
                               COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS volume,
                               ROUND(COALESCE(AVG(tr.growth_percent), 0.0), 1) AS avg_growth
                        FROM posts ps
                        JOIN platforms p ON p.id = ps.platform_id
                        LEFT JOIN trends tr ON tr.id = ps.trend_id
                        WHERE (" + string.Join(" OR ", sub) + ")" + platCond, cArgs.ToArray());

                    if (Convert.ToInt64(r["post_count"] ?? 0L) > 0)
                    {
                        topicRows.Add(new Dictionary<string, object>
                        {
                            { "label", cat.Name },
                            { "post_count", r["post_count"] ?? 0L },
                            { "volume", r["volume"] ?? 0L },
                            { "avg_growth", r["avg_growth"] ?? 0.0 }
                        });
                    }
                }
                topicRows.Sort((a, b) => Convert.ToInt64(b["post_count"]).CompareTo(Convert.ToInt64(a["post_count"])));
            }

            // Compare Chart (Likes & Shares vs Comments)
            List<Dictionary<string, object>> compareRows;
            if (isGlobal)
            {
                var coreClauses = new List<string>(postClauses);
                var coreArgs = new List<object>(postArgs);
                coreClauses.Add("p.slug IN ('youtube', 'x', 'reddit', 'instagram')");
                string coreWhere = "WHERE " + string.Join(" AND ", coreClauses);

                compareRows = _db.Query(@"
                    SELECT p.name AS label,
                           COALESCE(SUM(ps.likes + ps.shares), 0) AS amplification,
                           COALESCE(SUM(ps.comments), 0) AS conversations,
                           COUNT(ps.id) AS post_count
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    LEFT JOIN trends tr ON tr.id = ps.trend_id " + coreWhere + @"
                    GROUP BY p.id
                    ORDER BY amplification DESC", coreArgs.ToArray());
            }
            else
            {
                compareRows = _db.Query(@"
                    SELECT l.region AS label,
                           COALESCE(SUM(ps.likes + ps.shares), 0) AS amplification,
                           COALESCE(SUM(ps.comments), 0) AS conversations,
                           COUNT(ps.id) AS post_count
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    JOIN locations l ON l.id = ps.location_id
                    LEFT JOIN trends tr ON tr.id = ps.trend_id " + postWhere + @"
                    GROUP BY l.region
                    ORDER BY amplification DESC
                    LIMIT 5", postArgs.ToArray());
            }

            // Sampled Post from the active (platform, segment) slice (favors freshly ingested live posts while rotating)
            var sampledPost = _db.QuerySingle(@"
                SELECT * FROM (
                    SELECT ps.id, ps.author_name, ps.author_handle, ps.text, ps.sentiment, ps.likes, ps.comments, ps.shares,
                           ps.published_at, ps.created_at, p.name AS platform_name, l.city, l.region
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    JOIN locations l ON l.id = ps.location_id
                    LEFT JOIN trends tr ON tr.id = ps.trend_id " + postWhere + @"
                    ORDER BY CASE WHEN ps.id LIKE 'random_%' THEN 0 ELSE 1 END, ps.created_at DESC, ps.published_at DESC
                    LIMIT 5
                )
                ORDER BY RANDOM()
                LIMIT 1", postArgs.ToArray());

            // Predictions Panel matching (platform, segment): prioritize core platforms globally & newest live forecast first
            var predCandidates = _db.Query(@"
                SELECT pr.id, pr.prediction_type, pr.predicted_value, pr.confidence, pr.direction,
                       pr.horizon_days, pr.model_version, pr.generated_at, pr.target_date, pr.explanation,
                       tr.name AS trend_name, tr.topic, tr.volume, tr.growth_percent, tr.sentiment_score,
                       p.name AS platform_name, p.slug AS platform_slug, l.city, l.region
                FROM predictions pr
                JOIN trends tr ON tr.id = pr.trend_id
                JOIN platforms p ON p.id = pr.platform_id
                JOIN locations l ON l.id = pr.location_id " + trendWhere + @"
                ORDER BY " + (isGlobal ? "CASE WHEN p.slug IN ('youtube','x','reddit','instagram') THEN 0 ELSE 1 END, " : "") + @"
                         CASE WHEN pr.id LIKE 'randomprediction_%' THEN 0 ELSE 1 END, pr.generated_at DESC, pr.confidence DESC
                LIMIT 16", trendArgs.ToArray());

            var predRows = new List<Dictionary<string, object>>();
            if (predCandidates.Count > 0)
            {
                predRows.Add(predCandidates[0]);
                var rng = new Random(Guid.NewGuid().GetHashCode());
                var rest = new List<Dictionary<string, object>>();
                for (int i = 1; i < predCandidates.Count; i++) rest.Add(predCandidates[i]);

                // Prefer distinct trend names/topics, distinct platforms (when global), and varied directions
                while (predRows.Count < 3 && rest.Count > 0)
                {
                    int pickedIdx = -1;
                    var candidates = new List<int>();
                    for (int i = 0; i < rest.Count; i++)
                    {
                        string slug = Convert.ToString(rest[i]["platform_slug"]);
                        string tName = Convert.ToString(rest[i]["trend_name"]);
                        string tTopic = Convert.ToString(rest[i]["topic"]);
                        string dirVal = Convert.ToString(rest[i]["direction"]);
                        bool newName = !predRows.Exists(x => string.Equals(Convert.ToString(x["trend_name"]), tName, StringComparison.OrdinalIgnoreCase));
                        bool newTopic = !predRows.Exists(x => string.Equals(Convert.ToString(x["topic"]), tTopic, StringComparison.OrdinalIgnoreCase));
                        bool newPlat = !isGlobal || !predRows.Exists(x => string.Equals(Convert.ToString(x["platform_slug"]), slug, StringComparison.OrdinalIgnoreCase));
                        bool newDir = !predRows.Exists(x => string.Equals(Convert.ToString(x["direction"]), dirVal, StringComparison.OrdinalIgnoreCase));
                        if (newName && newTopic && newPlat && newDir) candidates.Add(i);
                    }
                    if (candidates.Count == 0)
                    {
                        for (int i = 0; i < rest.Count; i++)
                        {
                            string slug = Convert.ToString(rest[i]["platform_slug"]);
                            string tName = Convert.ToString(rest[i]["trend_name"]);
                            bool newName = !predRows.Exists(x => string.Equals(Convert.ToString(x["trend_name"]), tName, StringComparison.OrdinalIgnoreCase));
                            bool newPlat = !isGlobal || !predRows.Exists(x => string.Equals(Convert.ToString(x["platform_slug"]), slug, StringComparison.OrdinalIgnoreCase));
                            if (newName && newPlat) candidates.Add(i);
                        }
                    }
                    if (candidates.Count == 0)
                    {
                        for (int i = 0; i < rest.Count; i++)
                        {
                            string tName = Convert.ToString(rest[i]["trend_name"]);
                            if (!predRows.Exists(x => string.Equals(Convert.ToString(x["trend_name"]), tName, StringComparison.OrdinalIgnoreCase)))
                                candidates.Add(i);
                        }
                    }
                    if (candidates.Count > 0) pickedIdx = candidates[rng.Next(candidates.Count)];
                    if (pickedIdx < 0) pickedIdx = rng.Next(rest.Count);
                    predRows.Add(rest[pickedIdx]);
                    rest.RemoveAt(pickedIdx);
                }
            }

            if (predRows.Count < 3 && !isGlobal)
            {
                var platPreds = _db.Query(@"
                    SELECT pr.id, pr.prediction_type, pr.predicted_value, pr.confidence, pr.direction,
                           pr.horizon_days, pr.model_version, pr.target_date, pr.explanation,
                           tr.name AS trend_name, tr.topic, tr.volume, tr.growth_percent, tr.sentiment_score,
                           p.name AS platform_name, p.slug AS platform_slug, l.city, l.region
                    FROM predictions pr
                    JOIN trends tr ON tr.id = pr.trend_id
                    JOIN platforms p ON p.id = pr.platform_id
                    JOIN locations l ON l.id = pr.location_id
                    WHERE p.slug = ?
                    ORDER BY RANDOM()
                    LIMIT 3", platform);
                foreach (var pp in platPreds)
                {
                    if (predRows.Count >= 3) break;
                    string ppName = Convert.ToString(pp["trend_name"]);
                    if (!predRows.Exists(x => Convert.ToString(x["id"]) == Convert.ToString(pp["id"]) ||
                                              string.Equals(Convert.ToString(x["trend_name"]), ppName, StringComparison.OrdinalIgnoreCase)))
                        predRows.Add(pp);
                }
            }

            if (predRows.Count < 3 && segment != "all" && SegmentTopics.ContainsKey(segment))
            {
                var segArgs = new List<object>();
                var segClauses = new List<string>();
                ApplySegmentFilter(segment, "tr.topic", segClauses, segArgs);
                var segPreds = _db.Query(@"
                    SELECT pr.id, pr.prediction_type, pr.predicted_value, pr.confidence, pr.direction,
                           pr.horizon_days, pr.model_version, pr.target_date, pr.explanation,
                           tr.name AS trend_name, tr.topic, tr.volume, tr.growth_percent, tr.sentiment_score,
                           p.name AS platform_name, p.slug AS platform_slug, l.city, l.region
                    FROM predictions pr
                    JOIN trends tr ON tr.id = pr.trend_id
                    JOIN platforms p ON p.id = pr.platform_id
                    JOIN locations l ON l.id = pr.location_id
                    WHERE " + string.Join(" AND ", segClauses) + @"
                    ORDER BY RANDOM()
                    LIMIT 3", segArgs.ToArray());
                foreach (var sp2 in segPreds)
                {
                    if (predRows.Count >= 3) break;
                    if (!predRows.Exists(x => Convert.ToString(x["id"]) == Convert.ToString(sp2["id"])))
                        predRows.Add(sp2);
                }
            }

            // Reconcile direction and growth_percent on all returned predictions so UI never shows "+260% · down"
            foreach (var pr in predRows)
            {
                double g = Convert.ToDouble(pr["growth_percent"] ?? 0.0);
                string d = Convert.ToString(pr["direction"] ?? "stable");
                if (d == "down" && g > -2.0)
                {
                    pr["direction"] = g >= 12.0 ? "up" : "stable";
                }
                else if (d == "up" && g < 3.0)
                {
                    pr["direction"] = g <= -5.0 ? "down" : "stable";
                }
                else if (d == "stable" && Math.Abs(g) > 15.0)
                {
                    pr["direction"] = g > 0 ? "up" : "down";
                }
            }

            // Peak window for active scope
            var peakHourRow = _db.QuerySingle(@"
                SELECT CAST(strftime('%H', ps.published_at) AS INTEGER) AS hr,
                       COUNT(*) AS cnt,
                       COALESCE(SUM(ps.likes + ps.comments * 2 + ps.shares * 2), 0) AS eng
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                LEFT JOIN trends tr ON tr.id = ps.trend_id " + postWhere + @"
                GROUP BY hr
                ORDER BY eng DESC, cnt DESC, hr ASC
                LIMIT 1", postArgs.ToArray());

            string scopePeakWindow = "N/A";
            if (peakHourRow != null && peakHourRow["hr"] != null)
            {
                int hr = Convert.ToInt32(peakHourRow["hr"]);
                scopePeakWindow = string.Format("{0:00}:00 – {1:00}:00 UTC", hr, (hr + 2) % 24);
            }

            // App Cards: the 4 core platforms (YouTube, X, Reddit, Instagram) for this segment, or the single selected platform
            var appCardClauses = new List<string>();
            var appCardArgs = new List<object>();
            if (!isGlobal) AppendWhere(appCardClauses, appCardArgs, "p.slug = ?", platform);
            else AppendWhere(appCardClauses, appCardArgs, "p.slug IN ('youtube', 'x', 'reddit', 'instagram')");
            ApplySegmentPostFilter(segment, appCardClauses, appCardArgs);
            string appCardWhere = appCardClauses.Count > 0 ? "WHERE " + string.Join(" AND ", appCardClauses) : "";

            var appCardRows = _db.Query(@"
                SELECT p.id, p.slug, p.name, p.category, p.brand_color,
                       COUNT(ps.id) AS post_count,
                       COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS interactions
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                LEFT JOIN trends tr ON tr.id = ps.trend_id " + appCardWhere + @"
                GROUP BY p.id
                ORDER BY interactions DESC, post_count DESC
                LIMIT 4", appCardArgs.ToArray());

            foreach (var card in appCardRows)
            {
                string slug = Convert.ToString(card["slug"]);
                string icon;
                card["icon"] = PlatformIcons.TryGetValue(slug, out icon) ? icon : "globe";
                card["peak_time"] = ComputePlatformPeakWindow(slug, segment);

                var trClauses = new List<string> { "p.slug = ?" };
                var trArgs = new List<object> { slug };
                ApplySegmentFilter(segment, "t.topic", trClauses, trArgs);
                string trWhere = "WHERE " + string.Join(" AND ", trClauses);

                var topTopicRow = _db.QuerySingle(@"
                    SELECT t.topic, t.volume
                    FROM trends t
                    JOIN platforms p ON p.id = t.platform_id " + trWhere + @"
                    ORDER BY t.last_seen_at DESC, t.volume DESC
                    LIMIT 1", trArgs.ToArray());

                if (topTopicRow == null)
                {
                    topTopicRow = _db.QuerySingle(@"
                        SELECT t.topic, t.volume
                        FROM trends t
                        JOIN platforms p ON p.id = t.platform_id
                        WHERE p.slug = ?
                        ORDER BY t.last_seen_at DESC, t.volume DESC
                        LIMIT 1", slug);
                }

                var boomRow = _db.QuerySingle(@"
                    SELECT t.name, ROUND(t.growth_percent, 1) AS growth_percent
                    FROM trends t
                    JOIN platforms p ON p.id = t.platform_id " + trWhere + @" AND t.growth_percent > 0
                    ORDER BY CASE WHEN t.id LIKE 'randomtrend_%' THEN 0 ELSE 1 END, t.last_seen_at DESC, t.growth_percent DESC
                    LIMIT 1", trArgs.ToArray());

                if (boomRow == null)
                {
                    boomRow = _db.QuerySingle(@"
                        SELECT t.name, ROUND(t.growth_percent, 1) AS growth_percent
                        FROM trends t
                        JOIN platforms p ON p.id = t.platform_id
                        WHERE p.slug = ?
                        ORDER BY CASE WHEN t.growth_percent > 0 THEN 0 ELSE 1 END, t.growth_percent DESC
                        LIMIT 1", slug);
                }

                var volRow = _db.QuerySingle(@"
                    SELECT COALESCE(SUM(t.volume), 0) AS trend_volume
                    FROM trends t
                    JOIN platforms p ON p.id = t.platform_id " + trWhere, trArgs.ToArray());

                card["trend_volume"] = volRow != null ? (volRow["trend_volume"] ?? 0L) : 0L;
                card["top_topic"] = topTopicRow != null ? Convert.ToString(topTopicRow["topic"]) : "General";
                card["booming_trend"] = boomRow != null ? Convert.ToString(boomRow["name"]) : "Emerging Signals";
                card["top_growth"] = boomRow != null ? (boomRow["growth_percent"] ?? 0.0) : 0.0;

                var cpClauses = new List<string> { "p.slug = ?" };
                var cpArgs = new List<object> { slug };
                ApplySegmentFilter(segment, "tr.topic", cpClauses, cpArgs);
                var cardPreds = _db.Query(@"
                    SELECT pr.explanation, pr.direction, pr.horizon_days, tr.topic
                    FROM predictions pr
                    JOIN trends tr ON tr.id = pr.trend_id
                    JOIN platforms p ON p.id = pr.platform_id
                    WHERE " + string.Join(" AND ", cpClauses) + @"
                    ORDER BY CASE WHEN pr.id LIKE 'randomprediction_%' THEN 0 ELSE 1 END, pr.generated_at DESC, RANDOM()
                    LIMIT 2", cpArgs.ToArray());

                if (cardPreds.Count == 0)
                {
                    cardPreds = _db.Query(@"
                        SELECT pr.explanation, pr.direction, pr.horizon_days, tr.topic
                        FROM predictions pr
                        JOIN trends tr ON tr.id = pr.trend_id
                        JOIN platforms p ON p.id = pr.platform_id
                        WHERE p.slug = ?
                        ORDER BY CASE WHEN pr.id LIKE 'randomprediction_%' THEN 0 ELSE 1 END, pr.generated_at DESC, RANDOM()
                        LIMIT 2", slug);
                }

                var cardThreat = _db.QuerySingle(@"
                    SELECT COUNT(*) AS cnt
                    FROM threats th JOIN platforms p ON p.id = th.platform_id
                    WHERE p.slug = ? AND th.status IN ('open','investigating')", slug);

                var adviceList = new List<string>();
                foreach (var cp in cardPreds)
                {
                    adviceList.Add(string.Format("{0} ({1} over {2}d): {3}",
                        cp["topic"], cp["direction"], cp["horizon_days"], cp["explanation"]));
                }
                long activeThreatCnt = cardThreat != null ? Convert.ToInt64(cardThreat["cnt"]) : 0L;
                adviceList.Add(string.Format("Active threat signals on {0}: {1} open/investigating.", card["name"], activeThreatCnt));
                card["advice"] = adviceList;
            }

            // Forecast Chart series: uniform 15-day intervals anchored to real platform/topic post interactions
            var horizonLabels = new[] { "Now", "15d", "30d", "45d", "60d", "75d", "90d" };
            var daySteps = new[] { 0.0, 15.0, 30.0, 45.0, 60.0, 75.0, 90.0 };
            var forecastDatasets = new List<Dictionary<string, object>>();
            var palette = new[] { "#818cf8", "#22d3ee", "#f472b6" };
            for (int i = 0; i < predRows.Count && i < 3; i++)
            {
                var pr = predRows[i];
                string prSlug = Convert.ToString(pr["platform_slug"]);
                string prTopic = Convert.ToString(pr["topic"]);
                string prId = Convert.ToString(pr["id"]);

                var topicIntRow = _db.QuerySingle(@"
                    SELECT COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS inter
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    LEFT JOIN trends tr ON tr.id = ps.trend_id
                    WHERE p.slug = ? AND (ps.text LIKE ? OR COALESCE(tr.topic, '') = ?)",
                    prSlug, "%" + prTopic + "%", prTopic);

                var platIntRow = _db.QuerySingle(@"
                    SELECT COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS inter
                    FROM posts ps
                    JOIN platforms p ON p.id = ps.platform_id
                    WHERE p.slug = ?", prSlug);

                double topicInter = topicIntRow != null ? Convert.ToDouble(topicIntRow["inter"] ?? 0.0) : 0.0;
                double platInter = platIntRow != null ? Convert.ToDouble(platIntRow["inter"] ?? 0.0) : 0.0;
                double conf = Convert.ToDouble(pr["confidence"] ?? 0.75);
                double growthPct = Convert.ToDouble(pr["growth_percent"] ?? 25.0);
                double sentScore = pr.ContainsKey("sentiment_score") && pr["sentiment_score"] != null ? Convert.ToDouble(pr["sentiment_score"]) : 0.25;
                string dir = Convert.ToString(pr["direction"]);

                int seedHash = Math.Abs((prId + "|" + prSlug + "|" + prTopic).GetHashCode());

                double baseVal = topicInter >= 600.0
                    ? topicInter
                    : (platInter >= 600.0 ? Math.Round(platInter * (0.36 + (seedHash % 24) * 0.014), 0) : (1840.0 + (seedHash % 1750)));
                if (platInter > 0 && baseVal > platInter * 1.1) baseVal = Math.Round(platInter * (0.72 + (seedHash % 13) * 0.015), 0);
                if (baseVal < 650.0) baseVal = 1280.0 + (seedHash % 1430);
                // Ensure non-round realistic baseline (avoid exact multiples of 500/1000)
                if (((long)Math.Round(baseVal)) % 500 == 0) baseVal += 137 + (seedHash % 97);

                var pts = new List<double>();
                for (int h = 0; h < daySteps.Length; h++)
                {
                    double tNorm = daySteps[h] / 90.0;
                    double multiplier = 1.0;

                    if (h > 0)
                    {
                        if (dir == "up")
                        {
                            double maxLift = Math.Min(0.76, Math.Max(0.24, (Math.Abs(growthPct) / 420.0) + conf * 0.30 + Math.Max(0.0, sentScore) * 0.12));
                            double steepness = 5.0 + (seedHash % 18) * 0.13;
                            double midPoint = 0.28 + (seedHash % 16) * 0.015;
                            double s0 = 1.0 / (1.0 + Math.Exp(-steepness * (0.0 - midPoint)));
                            double s1 = 1.0 / (1.0 + Math.Exp(-steepness * (1.0 - midPoint)));
                            double sT = 1.0 / (1.0 + Math.Exp(-steepness * (tNorm - midPoint)));
                            double normS = (sT - s0) / Math.Max(0.0001, (s1 - s0));
                            double ripple = (0.042 + (1.0 - conf) * 0.025) * Math.Sin(tNorm * Math.PI * (3.2 + (seedHash % 3)) + (seedHash % 7)) * Math.Sin(tNorm * Math.PI);
                            multiplier = 1.0 + maxLift * normS + ripple;
                        }
                        else if (dir == "down")
                        {
                            double maxDrop = Math.Min(0.38, Math.Max(0.15, (1.0 - conf) * 0.32 + 0.16));
                            double decay = (1.0 - Math.Exp(-3.0 * tNorm)) / (1.0 - Math.Exp(-3.0));
                            double ripple = 0.048 * Math.Sin(tNorm * Math.PI * 3.6 + (seedHash % 5)) * Math.Sin(tNorm * Math.PI);
                            multiplier = 1.0 - maxDrop * decay + ripple;
                        }
                        else
                        {
                            double drift = ((seedHash % 11) - 4) * 0.011;
                            double wave = (0.055 + (seedHash % 4) * 0.012) * Math.Sin(tNorm * Math.PI * 4.0 + (seedHash % 6));
                            multiplier = 1.0 + drift * tNorm + wave * Math.Min(1.0, tNorm * 3.5);
                        }
                    }

                    pts.Add(Math.Round(Math.Max(220.0, baseVal * multiplier), 0));
                }

                double endVal = pts[pts.Count - 1];
                double deltaPct = baseVal > 0 ? Math.Round(((endVal - baseVal) / baseVal) * 100.0, 1) : 0.0;
                string dsLabel = isGlobal
                    ? string.Format("{0} ({1})", pr["trend_name"], pr["platform_name"])
                    : Convert.ToString(pr["trend_name"]);
                forecastDatasets.Add(new Dictionary<string, object>
                {
                    { "label", dsLabel },
                    { "data", pts },
                    { "baseline", Math.Round(baseVal, 0) },
                    { "delta_pct", deltaPct },
                    { "color", palette[i] },
                    { "direction", dir },
                    { "confidence", Math.Round(conf * 100.0, 1) }
                });
            }

            string segLabel;
            if (!SegmentLabels.TryGetValue(segment, out segLabel)) segLabel = "All suggestions";

            return new Dictionary<string, object>
            {
                { "db_totals", GetDatabaseTotals() },
                { "scope", isGlobal ? "global" : platform },
                { "scope_label", isGlobal ? "Worldwide Social Media" : Convert.ToString(selectedPlatform["name"]) },
                { "segment", segment },
                { "segment_label", segLabel },
                { "kpis", new Dictionary<string, object>
                    {
                        { "post_count", postKpis["post_count"] ?? 0L },
                        { "total_interactions", postKpis["total_interactions"] ?? 0L },
                        { "trend_count", activeTrendCount },
                        { "total_volume", trendKpis["total_volume"] ?? 0L },
                        { "confidence_pct", confidencePct },
                        { "sentiment", new Dictionary<string, object>
                            {
                                { "positive", postKpis["pos_cnt"] ?? 0L },
                                { "neutral", postKpis["neu_cnt"] ?? 0L },
                                { "negative", postKpis["neg_cnt"] ?? 0L }
                            }
                        }
                    }
                },
                { "popularity_chart", popRows },
                { "category_chart", topicRows },
                { "compare_chart", compareRows },
                { "sampled_post", sampledPost },
                { "predictions", predRows },
                { "peak_window", scopePeakWindow },
                { "app_cards", appCardRows },
                { "forecast_chart", new Dictionary<string, object>
                    {
                        { "labels", horizonLabels },
                        { "datasets", forecastDatasets }
                    }
                }
            };
        }

        private static object[] ConcatArray(this object[] first, object[] second)
        {
            var res = new object[first.Length + second.Length];
            Array.Copy(first, 0, res, 0, first.Length);
            Array.Copy(second, 0, res, first.Length, second.Length);
            return res;
        }

        private static Dictionary<string, object> GetDiscoveryAnalytics(NameValueCollection q)
        {
            var platformRows = _db.Query(@"
                SELECT p.id, p.slug, p.name, p.category, p.brand_color,
                       COALESCE((SELECT SUM(volume) FROM trends t WHERE t.platform_id = p.id), 0) AS trend_volume,
                       COALESCE((SELECT COUNT(*) FROM posts ps WHERE ps.platform_id = p.id), 0) AS post_count,
                       COALESCE((SELECT SUM(likes + comments + shares) FROM posts ps WHERE ps.platform_id = p.id), 0) AS engagement
                FROM platforms p
                WHERE p.category IN ('qa', 'forum', 'developer', 'reviews', 'publishing', 'video', 'social')
                ORDER BY engagement DESC, post_count DESC
                LIMIT 5");

            var topicRows = _db.Query(@"
                SELECT tr.topic,
                       COUNT(DISTINCT tr.id) AS trend_count,
                       SUM(tr.volume) AS total_volume,
                       ROUND(AVG(tr.growth_percent), 1) AS avg_growth
                FROM trends tr
                GROUP BY tr.topic
                ORDER BY total_volume DESC
                LIMIT 5");

            var fastestTopic = _db.QuerySingle(@"
                SELECT topic, ROUND(MAX(growth_percent), 1) AS peak_growth
                FROM trends
                GROUP BY topic
                ORDER BY peak_growth DESC
                LIMIT 1");

            var visualPlatform = _db.QuerySingle(@"
                SELECT p.name, p.category, COALESCE(SUM(ps.likes + ps.comments + ps.shares), 0) AS engagement
                FROM platforms p
                LEFT JOIN posts ps ON ps.platform_id = p.id
                WHERE p.category IN ('video', 'visual', 'creative', 'streaming')
                GROUP BY p.id
                ORDER BY engagement DESC
                LIMIT 1");

            return new Dictionary<string, object>
            {
                { "platforms", platformRows },
                { "topics", topicRows },
                { "highlights", new Dictionary<string, object>
                    {
                        { "top_platform", platformRows.Count > 0 ? platformRows[0]["name"] : "N/A" },
                        { "fastest_topic", fastestTopic != null ? fastestTopic["topic"] : "N/A" },
                        { "fastest_growth", fastestTopic != null ? fastestTopic["peak_growth"] : 0.0 },
                        { "visual_platform", visualPlatform != null ? visualPlatform["name"] : "N/A" }
                    }
                }
            };
        }

        private static Dictionary<string, object> GetThreatAnalytics(NameValueCollection q)
        {
            string platform = QStr(q, "platform", "all");
            string type = QStr(q, "type", "all");
            if (QStr(q, "live") == "1")
            {
                RandomSocialActivity.Generate(_db, platform, "all", "threats", type);
            }
            string region = QStr(q, "region", "all");
            string severity = QStr(q, "severity", "all");
            string status = QStr(q, "status", "all");
            int days = TimeframeDays(QStr(q, "timeframe", "all"));

            var clauses = new List<string>();
            var args = new List<object>();

            if (!string.IsNullOrEmpty(platform) && !string.Equals(platform, "all", StringComparison.OrdinalIgnoreCase))
                AppendWhere(clauses, args, "p.slug = ?", platform);
            if (!string.IsNullOrEmpty(type) && !string.Equals(type, "all", StringComparison.OrdinalIgnoreCase))
            {
                string[] grouped;
                if (ThreatCategoryGroups.TryGetValue(type, out grouped))
                {
                    var ph = new string[grouped.Length];
                    for (int i = 0; i < grouped.Length; i++) { ph[i] = "?"; args.Add(grouped[i]); }
                    clauses.Add("th.type IN (" + string.Join(", ", ph) + ")");
                }
                else
                {
                    AppendWhere(clauses, args, "th.type = ?", type);
                }
            }
            if (!string.IsNullOrEmpty(region) && !string.Equals(region, "all", StringComparison.OrdinalIgnoreCase))
                AppendWhere(clauses, args, "l.region = ?", region);
            if (!string.IsNullOrEmpty(severity) && !string.Equals(severity, "all", StringComparison.OrdinalIgnoreCase))
                AppendWhere(clauses, args, "th.severity = ?", severity);
            if (!string.IsNullOrEmpty(status) && !string.Equals(status, "all", StringComparison.OrdinalIgnoreCase))
                AppendWhere(clauses, args, "th.status = ?", status);
            if (days > 0)
                AppendWhere(clauses, args, "th.detected_at >= datetime((SELECT MAX(detected_at) FROM threats), ?)", "-" + days + " days");

            string whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";

            var summary = _db.QuerySingle(@"
                SELECT COUNT(*) AS overall_threats,
                       SUM(CASE WHEN th.severity IN ('critical', 'high') THEN 1 ELSE 0 END) AS critical_high_threats,
                       SUM(CASE WHEN th.severity = 'critical' THEN 1 ELSE 0 END) AS critical_only,
                       SUM(CASE WHEN th.type IN ('coordinated_spam', 'misinformation', 'brand_impersonation') THEN 1 ELSE 0 END) AS coordinated_clusters,
                       SUM(CASE WHEN LENGTH(th.evidence_hash) = 64 THEN 1 ELSE 0 END) AS verified_count,
                       COALESCE(AVG(th.confidence), 0) AS avg_confidence,
                       SUM(CASE WHEN th.detected_at >= datetime((SELECT MAX(detected_at) FROM threats), '-30 days') THEN 1 ELSE 0 END) AS last_30d,
                       SUM(CASE WHEN th.detected_at < datetime((SELECT MAX(detected_at) FROM threats), '-30 days')
                                 AND th.detected_at >= datetime((SELECT MAX(detected_at) FROM threats), '-60 days') THEN 1 ELSE 0 END) AS prev_30d,
                       SUM(CASE WHEN th.status IN ('open', 'investigating') THEN 1 ELSE 0 END) AS active_count
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql, args.ToArray());

            var catRows = _db.Query(@"
                SELECT CASE
                         WHEN th.type IN ('phishing', 'brand_impersonation', 'scam_offer') THEN 'scam_phishing'
                         WHEN th.type IN ('misinformation', 'coordinated_spam') THEN 'manipulation_spam'
                         ELSE 'platform_risk'
                       END AS type,
                       COUNT(*) AS count,
                       ROUND(AVG(th.confidence) * 100.0, 1) AS avg_conf,
                       SUM(CASE WHEN th.severity IN ('critical', 'high') THEN 1 ELSE 0 END) AS high_count
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql + @"
                GROUP BY 1
                ORDER BY count DESC, high_count DESC", args.ToArray());

            long total = Convert.ToInt64(summary["overall_threats"] ?? 0L);
            long maxCat = 1;
            foreach (var cr in catRows)
            {
                long c = Convert.ToInt64(cr["count"]);
                if (c > maxCat) maxCat = c;
            }
            foreach (var cr in catRows)
            {
                string tKey = Convert.ToString(cr["type"]);
                string lbl;
                cr["label"] = ThreatTypeLabels.TryGetValue(tKey, out lbl) ? lbl : tKey;
                long c = Convert.ToInt64(cr["count"]);
                cr["percent"] = total > 0 ? Math.Round(c * 100.0 / total, 1) : 0.0;
                cr["intensity"] = Math.Min(100, (int)Math.Round(c * 100.0 / maxCat));
            }

            var regionRows = _db.Query(@"
                SELECT CASE
                         WHEN l.region = 'North America' THEN 'North America'
                         WHEN l.region = 'Europe' THEN 'Europe'
                         ELSE 'Asia-Pacific & Global'
                       END AS region,
                       COUNT(*) AS count,
                       SUM(CASE WHEN th.severity IN ('critical', 'high') THEN 1 ELSE 0 END) AS high_count
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql + @"
                GROUP BY 1
                ORDER BY count DESC", args.ToArray());
            long maxReg = 1;
            foreach (var rr in regionRows)
            {
                long c = Convert.ToInt64(rr["count"]);
                if (c > maxReg) maxReg = c;
            }
            foreach (var rr in regionRows)
            {
                long c = Convert.ToInt64(rr["count"]);
                rr["percent"] = total > 0 ? Math.Round(c * 100.0 / total, 1) : 0.0;
                rr["intensity"] = Math.Min(100, (int)Math.Round(c * 100.0 / maxReg));
            }

            var appRows = _db.Query(@"
                SELECT p.slug, p.name, p.brand_color, COUNT(*) AS count,
                       SUM(CASE WHEN th.severity IN ('critical', 'high') THEN 1 ELSE 0 END) AS high_count
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql + @"
                GROUP BY p.id
                ORDER BY count DESC
                LIMIT 8", args.ToArray());
            long maxApp = 1;
            foreach (var ar in appRows)
            {
                long c = Convert.ToInt64(ar["count"]);
                if (c > maxApp) maxApp = c;
            }
            foreach (var ar in appRows)
            {
                long c = Convert.ToInt64(ar["count"]);
                ar["intensity"] = Math.Min(100, (int)Math.Round(c * 100.0 / maxApp));
            }

            // Combine top 2 freshly ingested live signals + top 4 highest-severity signals without duplicates
            var liveFeedRows = _db.Query(@"
                SELECT th.id, th.type, th.title, th.description, th.severity, th.status, th.confidence,
                       th.detected_at, th.evidence_hash, p.name AS platform_name, p.slug AS platform_slug,
                       l.city, l.region
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " +
                (whereSql.Length > 0 ? whereSql + " AND th.id LIKE 'randomthreat_%'" : "WHERE th.id LIKE 'randomthreat_%'") + @"
                ORDER BY th.detected_at DESC,
                         CASE th.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC
                LIMIT 2", args.ToArray());

            var sevFeedRows = _db.Query(@"
                SELECT th.id, th.type, th.title, th.description, th.severity, th.status, th.confidence,
                       th.detected_at, th.evidence_hash, p.name AS platform_name, p.slug AS platform_slug,
                       l.city, l.region
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql + @"
                ORDER BY CASE th.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
                         th.detected_at DESC
                LIMIT 8", args.ToArray());

            var feedRows = new List<Dictionary<string, object>>();
            foreach (var lr in liveFeedRows) feedRows.Add(lr);
            foreach (var sr in sevFeedRows)
            {
                if (feedRows.Count >= 6) break;
                string sid = Convert.ToString(sr["id"]);
                if (!feedRows.Exists(x => Convert.ToString(x["id"]) == sid))
                    feedRows.Add(sr);
            }

            var peakHourRow = _db.QuerySingle(@"
                SELECT CAST(strftime('%H', th.detected_at) AS INTEGER) AS hr, COUNT(*) AS cnt
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql + @"
                GROUP BY hr
                ORDER BY cnt DESC
                LIMIT 1", args.ToArray());

            string peakTime = "N/A";
            if (peakHourRow != null && peakHourRow["hr"] != null)
            {
                int hr = Convert.ToInt32(peakHourRow["hr"]);
                peakTime = string.Format("{0:00}:00 – {1:00}:00 UTC", hr, (hr + 3) % 24);
            }

            var predRow = _db.QuerySingle(@"
                SELECT pr.prediction_type, pr.confidence, pr.direction, pr.horizon_days, pr.model_version, pr.generated_at, pr.explanation,
                       tr.name AS trend_name, tr.topic
                FROM predictions pr
                JOIN trends tr ON tr.id = pr.trend_id
                JOIN platforms p ON p.id = pr.platform_id
                JOIN locations l ON l.id = pr.location_id " +
                (platform != "all" ? "WHERE p.slug = ?" : "") + @"
                ORDER BY CASE WHEN pr.id LIKE 'randomprediction_%' THEN 0 ELSE 1 END, pr.confidence DESC, RANDOM() LIMIT 1",
                platform != "all" ? new object[] { platform } : new object[0]);

            long last30 = Convert.ToInt64(summary["last_30d"] ?? 0L);
            long prev30 = Convert.ToInt64(summary["prev_30d"] ?? 0L);
            double velocityPct = prev30 > 0 ? Math.Round(((last30 - prev30) * 100.0) / prev30, 1) : (last30 > 0 ? 100.0 : 0.0);
            double accel = prev30 > 0 ? Math.Round((double)last30 / prev30, 1) : 1.0;
            long verifiedCnt = Convert.ToInt64(summary["verified_count"] ?? 0L);
            long activeCnt = Convert.ToInt64(summary["active_count"] ?? 0L);
            long critHighCnt = Convert.ToInt64(summary["critical_high_threats"] ?? 0L);
            int escalationIdx = total > 0 ? Math.Min(99, (int)Math.Round(((activeCnt * 0.5 + critHighCnt * 0.5) / total) * 100.0 + 15)) : 0;

            var topCat = catRows.Count > 0 ? catRows[0] : null;
            double avgThreatConf = Convert.ToDouble(summary["avg_confidence"] ?? 0.0);
            int probPct = Math.Min(99, Math.Max(30, (int)Math.Round(avgThreatConf * 100.0)));
            string confLabel = probPct >= 80 ? "High" : probPct >= 65 ? "Moderate" : "Watch";

            var radarList = new List<Dictionary<string, object>>();
            for (int i = 0; i < catRows.Count && i < 5; i++)
            {
                var cr = catRows[i];
                double avgC = Convert.ToDouble(cr["avg_conf"] ?? 70.0);
                int intensity = Convert.ToInt32(cr["intensity"] ?? 50);
                int score = Math.Min(99, (int)Math.Round((avgC + intensity) / 2.0));
                radarList.Add(new Dictionary<string, object>
                {
                    { "type", cr["type"] },
                    { "label", cr["label"] },
                    { "score", score },
                    { "count", cr["count"] }
                });
            }

            var topEvidence = feedRows.Count > 0 ? feedRows[0] : null;

            return new Dictionary<string, object>
            {
                { "db_totals", GetDatabaseTotals() },
                { "kpis", new Dictionary<string, object>
                    {
                        { "overall_threats", total },
                        { "critical_threats", critHighCnt },
                        { "coordinated_clusters", summary["coordinated_clusters"] ?? 0L },
                        { "evidence_verified_pct", total > 0 ? Math.Round(verifiedCnt * 100.0 / total, 1) : 100.0 },
                        { "delta_pct", velocityPct }
                    }
                },
                { "monitoring", new Dictionary<string, object>
                    {
                        { "peak_threat_time", peakTime },
                        { "highest_threat", topCat != null ? topCat["label"] : "No Signals" },
                        { "escalating_vector", topEvidence != null ? topEvidence["title"] : "No Active Vectors" }
                    }
                },
                { "category_bars", catRows },
                { "region_bars", regionRows },
                { "app_bars", appRows },
                { "priority_feed", feedRows },
                { "evidence", new Dictionary<string, object>
                    {
                        { "evidence_id", topEvidence != null ? "SOC-" + Convert.ToString(topEvidence["id"]).ToUpperInvariant() : "SOC-NONE" },
                        { "sha256", topEvidence != null ? topEvidence["evidence_hash"] : ComputeSha256("none") }
                    }
                },
                { "velocity", new Dictionary<string, object>
                    {
                        { "change_30d_pct", velocityPct },
                        { "acceleration", accel },
                        { "escalation_index", escalationIdx },
                        { "detail", string.Format("{0} open/investigating threats out of {1} matching records ({2} critical/high).", activeCnt, total, critHighCnt) }
                    }
                },
                { "ai_forecast", new Dictionary<string, object>
                    {
                        { "predicted_threat", topCat != null ? topCat["label"] : "N/A" },
                        { "probability_pct", probPct },
                        { "confidence_label", confLabel },
                        { "window", predRow != null ? string.Format("{0}-day horizon ({1})", predRow["horizon_days"], predRow["model_version"]) : "30-day horizon" },
                        { "trend_label", velocityPct >= 0 ? "Signal velocity elevated (" + (velocityPct >= 0 ? "+" : "") + velocityPct + "%)" : "Signal velocity stabilizing (" + velocityPct + "%)" },
                        { "reason", predRow != null ? predRow["explanation"] : "Derived from threat severity distribution and confidence scores." },
                        { "generated_at", DateTime.UtcNow.ToString("yyyy-MM-dd HH:mm:ss 'UTC'") },
                        { "radar", radarList }
                    }
                }
            };
        }

        private static Dictionary<string, object> GetPosts(NameValueCollection q)
        {
            int page = QInt(q, "page", 1, 1, 1000);
            int limit = QInt(q, "limit", 20, 1, 100);
            int offset = (page - 1) * limit;

            var clauses = new List<string>();
            var args = new List<object>();

            string platform = QStr(q, "platform");
            string location = QStr(q, "location");
            string region = QStr(q, "region");
            string sentiment = QStr(q, "sentiment");
            string language = QStr(q, "language");
            string trendId = QStr(q, "trend_id");
            string search = QStr(q, "q");
            int days = TimeframeDays(QStr(q, "timeframe"));

            if (!string.IsNullOrEmpty(platform) && platform != "all" && platform != "global")
                AppendWhere(clauses, args, "(p.slug = ? OR p.id = ?)", platform, platform);
            if (!string.IsNullOrEmpty(location) && location != "all")
                AppendWhere(clauses, args, "(l.id = ? OR l.city = ?)", location, location);
            if (!string.IsNullOrEmpty(region) && region != "all")
                AppendWhere(clauses, args, "l.region = ?", region);
            if (!string.IsNullOrEmpty(sentiment) && sentiment != "all")
                AppendWhere(clauses, args, "ps.sentiment = ?", sentiment);
            if (!string.IsNullOrEmpty(language) && language != "all")
                AppendWhere(clauses, args, "ps.language = ?", language);
            if (!string.IsNullOrEmpty(trendId))
                AppendWhere(clauses, args, "ps.trend_id = ?", trendId);
            if (days > 0)
                AppendWhere(clauses, args, "ps.published_at >= datetime((SELECT MAX(published_at) FROM posts), ?)", "-" + days + " days");
            if (!string.IsNullOrEmpty(search))
            {
                string pat = "%" + search + "%";
                AppendWhere(clauses, args, "(ps.text LIKE ? OR ps.author_name LIKE ? OR COALESCE(ps.author_handle,'') LIKE ? OR ps.hashtags_json LIKE ?)", pat, pat, pat, pat);
            }

            string whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";
            string sortCol = QStr(q, "sort", "published_at").ToLowerInvariant();
            string orderBy = sortCol == "likes" ? "ps.likes DESC"
                : sortCol == "comments" ? "ps.comments DESC"
                : sortCol == "shares" ? "ps.shares DESC"
                : "ps.published_at DESC";

            long total = Convert.ToInt64(_db.QuerySingle(@"
                SELECT COUNT(*) AS cnt
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                JOIN locations l ON l.id = ps.location_id " + whereSql, args.ToArray())["cnt"]);

            var queryArgs = new List<object>(args) { limit, offset };
            var items = _db.Query(@"
                SELECT ps.id, ps.platform_id, p.slug AS platform_slug, p.name AS platform_name, p.brand_color,
                       ps.location_id, l.city, l.country_name, l.region,
                       ps.trend_id, tr.name AS trend_name, tr.topic,
                       ps.author_name, ps.author_handle, ps.text, ps.language, ps.sentiment,
                       ps.published_at, ps.likes, ps.comments, ps.shares, ps.hashtags_json, ps.is_flagged
                FROM posts ps
                JOIN platforms p ON p.id = ps.platform_id
                JOIN locations l ON l.id = ps.location_id
                LEFT JOIN trends tr ON tr.id = ps.trend_id " + whereSql + @"
                ORDER BY " + orderBy + @"
                LIMIT ? OFFSET ?", queryArgs.ToArray());

            foreach (var item in items)
            {
                string hJson = Convert.ToString(item["hashtags_json"] ?? "[]");
                item["hashtags"] = Json.Deserialize<string[]>(hJson);
                item.Remove("hashtags_json");
            }

            return new Dictionary<string, object>
            {
                { "items", items },
                { "total", total },
                { "page", page },
                { "limit", limit },
                { "total_pages", (int)Math.Ceiling(total / (double)limit) }
            };
        }

        private static Dictionary<string, object> GetThreats(NameValueCollection q)
        {
            int page = QInt(q, "page", 1, 1, 1000);
            int limit = QInt(q, "limit", 20, 1, 100);
            int offset = (page - 1) * limit;

            var clauses = new List<string>();
            var args = new List<object>();

            string platform = QStr(q, "platform");
            string location = QStr(q, "location");
            string region = QStr(q, "region");
            string type = QStr(q, "type");
            string severity = QStr(q, "severity");
            string status = QStr(q, "status");
            string search = QStr(q, "q");
            int days = TimeframeDays(QStr(q, "timeframe"));

            if (!string.IsNullOrEmpty(platform) && platform != "all" && platform != "global")
                AppendWhere(clauses, args, "(p.slug = ? OR p.id = ?)", platform, platform);
            if (!string.IsNullOrEmpty(location) && location != "all")
                AppendWhere(clauses, args, "(l.id = ? OR l.city = ?)", location, location);
            if (!string.IsNullOrEmpty(region) && region != "all")
                AppendWhere(clauses, args, "l.region = ?", region);
            if (!string.IsNullOrEmpty(type) && type != "all")
                AppendWhere(clauses, args, "th.type = ?", type);
            if (!string.IsNullOrEmpty(severity) && severity != "all")
                AppendWhere(clauses, args, "th.severity = ?", severity);
            if (!string.IsNullOrEmpty(status) && status != "all")
                AppendWhere(clauses, args, "th.status = ?", status);
            if (days > 0)
                AppendWhere(clauses, args, "th.detected_at >= datetime((SELECT MAX(detected_at) FROM threats), ?)", "-" + days + " days");
            if (!string.IsNullOrEmpty(search))
            {
                string pat = "%" + search + "%";
                AppendWhere(clauses, args, "(th.title LIKE ? OR th.description LIKE ? OR COALESCE(th.assigned_to,'') LIKE ?)", pat, pat, pat);
            }

            string whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";

            long total = Convert.ToInt64(_db.QuerySingle(@"
                SELECT COUNT(*) AS cnt
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql, args.ToArray())["cnt"]);

            var queryArgs = new List<object>(args) { limit, offset };
            var items = _db.Query(@"
                SELECT th.id, th.type, th.title, th.description, th.platform_id, p.slug AS platform_slug, p.name AS platform_name,
                       th.location_id, l.city, l.country_name, l.region,
                       th.trend_id, th.post_id, th.severity, th.confidence, th.status,
                       th.detected_at, th.updated_at, th.assigned_to, th.evidence_hash
                FROM threats th
                JOIN platforms p ON p.id = th.platform_id
                JOIN locations l ON l.id = th.location_id " + whereSql + @"
                ORDER BY CASE th.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
                         th.detected_at DESC
                LIMIT ? OFFSET ?", queryArgs.ToArray());

            return new Dictionary<string, object>
            {
                { "items", items },
                { "total", total },
                { "page", page },
                { "limit", limit },
                { "total_pages", (int)Math.Ceiling(total / (double)limit) }
            };
        }

        private static Dictionary<string, object> GetTrends(NameValueCollection q)
        {
            int page = QInt(q, "page", 1, 1, 1000);
            int limit = QInt(q, "limit", 20, 1, 100);
            int offset = (page - 1) * limit;

            var clauses = new List<string>();
            var args = new List<object>();

            string platform = QStr(q, "platform");
            string location = QStr(q, "location");
            string region = QStr(q, "region");
            string status = QStr(q, "status");
            string topic = QStr(q, "topic");
            string search = QStr(q, "q");
            int days = TimeframeDays(QStr(q, "timeframe"));

            if (!string.IsNullOrEmpty(platform) && platform != "all" && platform != "global")
                AppendWhere(clauses, args, "(p.slug = ? OR p.id = ?)", platform, platform);
            if (!string.IsNullOrEmpty(location) && location != "all")
                AppendWhere(clauses, args, "(l.id = ? OR l.city = ?)", location, location);
            if (!string.IsNullOrEmpty(region) && region != "all")
                AppendWhere(clauses, args, "l.region = ?", region);
            if (!string.IsNullOrEmpty(status) && status != "all")
                AppendWhere(clauses, args, "tr.status = ?", status);
            if (!string.IsNullOrEmpty(topic) && topic != "all")
                AppendWhere(clauses, args, "tr.topic = ?", topic);
            if (days > 0)
                AppendWhere(clauses, args, "tr.last_seen_at >= datetime((SELECT MAX(last_seen_at) FROM trends), ?)", "-" + days + " days");
            if (!string.IsNullOrEmpty(search))
            {
                string pat = "%" + search + "%";
                AppendWhere(clauses, args, "(tr.name LIKE ? OR tr.topic LIKE ? OR tr.hashtag LIKE ?)", pat, pat, pat);
            }

            string whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";
            string sortCol = QStr(q, "sort", "volume").ToLowerInvariant();
            string orderBy = sortCol == "growth_percent" ? "tr.growth_percent DESC"
                : sortCol == "sentiment_score" ? "tr.sentiment_score DESC"
                : "tr.volume DESC";

            long total = Convert.ToInt64(_db.QuerySingle(@"
                SELECT COUNT(*) AS cnt
                FROM trends tr
                JOIN platforms p ON p.id = tr.platform_id
                JOIN locations l ON l.id = tr.location_id " + whereSql, args.ToArray())["cnt"]);

            var queryArgs = new List<object>(args) { limit, offset };
            var items = _db.Query(@"
                SELECT tr.id, tr.name, tr.topic, tr.hashtag, tr.platform_id, p.slug AS platform_slug, p.name AS platform_name,
                       tr.location_id, l.city, l.country_name, l.region,
                       tr.volume, tr.growth_percent, tr.sentiment_score, tr.status, tr.first_seen_at, tr.last_seen_at
                FROM trends tr
                JOIN platforms p ON p.id = tr.platform_id
                JOIN locations l ON l.id = tr.location_id " + whereSql + @"
                ORDER BY " + orderBy + @"
                LIMIT ? OFFSET ?", queryArgs.ToArray());

            return new Dictionary<string, object>
            {
                { "items", items },
                { "total", total },
                { "page", page },
                { "limit", limit },
                { "total_pages", (int)Math.Ceiling(total / (double)limit) }
            };
        }

        private static Dictionary<string, object> GetPredictions(NameValueCollection q)
        {
            int page = QInt(q, "page", 1, 1, 1000);
            int limit = QInt(q, "limit", 20, 1, 100);
            int offset = (page - 1) * limit;

            var clauses = new List<string>();
            var args = new List<object>();

            string platform = QStr(q, "platform");
            string location = QStr(q, "location");
            string region = QStr(q, "region");
            string predType = QStr(q, "prediction_type");
            string direction = QStr(q, "direction");
            string search = QStr(q, "q");
            int days = TimeframeDays(QStr(q, "timeframe"));

            if (!string.IsNullOrEmpty(platform) && platform != "all" && platform != "global")
                AppendWhere(clauses, args, "(p.slug = ? OR p.id = ?)", platform, platform);
            if (!string.IsNullOrEmpty(location) && location != "all")
                AppendWhere(clauses, args, "(l.id = ? OR l.city = ?)", location, location);
            if (!string.IsNullOrEmpty(region) && region != "all")
                AppendWhere(clauses, args, "l.region = ?", region);
            if (!string.IsNullOrEmpty(predType) && predType != "all")
                AppendWhere(clauses, args, "pr.prediction_type = ?", predType);
            if (!string.IsNullOrEmpty(direction) && direction != "all")
                AppendWhere(clauses, args, "pr.direction = ?", direction);
            if (days > 0)
                AppendWhere(clauses, args, "pr.generated_at >= datetime((SELECT MAX(generated_at) FROM predictions), ?)", "-" + days + " days");
            if (!string.IsNullOrEmpty(search))
            {
                string pat = "%" + search + "%";
                AppendWhere(clauses, args, "(pr.explanation LIKE ? OR tr.name LIKE ? OR tr.topic LIKE ?)", pat, pat, pat);
            }

            string whereSql = clauses.Count > 0 ? "WHERE " + string.Join(" AND ", clauses) : "";

            long total = Convert.ToInt64(_db.QuerySingle(@"
                SELECT COUNT(*) AS cnt
                FROM predictions pr
                JOIN trends tr ON tr.id = pr.trend_id
                JOIN platforms p ON p.id = pr.platform_id
                JOIN locations l ON l.id = pr.location_id " + whereSql, args.ToArray())["cnt"]);

            var queryArgs = new List<object>(args) { limit, offset };
            var items = _db.Query(@"
                SELECT pr.id, pr.trend_id, tr.name AS trend_name, tr.topic,
                       pr.platform_id, p.slug AS platform_slug, p.name AS platform_name,
                       pr.location_id, l.city, l.country_name, l.region,
                       pr.prediction_type, pr.predicted_value, pr.confidence, pr.direction,
                       pr.horizon_days, pr.model_version, pr.generated_at, pr.target_date, pr.explanation
                FROM predictions pr
                JOIN trends tr ON tr.id = pr.trend_id
                JOIN platforms p ON p.id = pr.platform_id
                JOIN locations l ON l.id = pr.location_id " + whereSql + @"
                ORDER BY pr.confidence DESC, pr.predicted_value DESC
                LIMIT ? OFFSET ?", queryArgs.ToArray());

            return new Dictionary<string, object>
            {
                { "items", items },
                { "total", total },
                { "page", page },
                { "limit", limit },
                { "total_pages", (int)Math.Ceiling(total / (double)limit) }
            };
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
