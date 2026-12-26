using System;
using System.Collections.Generic;

namespace SocialSync
{
    // Creates clearly fictional, ordinary social posts using existing reference rows.
    public static class RandomSocialPosts
    {
        private static readonly Random Random = new Random();
        private static readonly object Gate = new object();
        private static readonly string[] Names = { "Alex Reed", "Morgan Lane", "Taylor Brooks", "Jamie Park", "Casey Ellis", "Robin Vale", "Jordan Lake", "Sam Rivers" };
        private static readonly string[] Topics = { "a weekend book club", "a new coffee blend", "a city cycling route", "a community garden", "a beginner art workshop", "a new puzzle game", "a local food festival", "a photography walk" };
        private static readonly string[] Templates = { "Tried {0} today and really enjoyed it.", "Has anyone else checked out {0}? I'd love to hear your thoughts.", "Sharing a few ideas about {0} with the community this week.", "Looking forward to learning more about {0}." };

        public static List<Dictionary<string, object>> Generate(SqliteDb db)
        {
            lock (Gate)
            {
                var platforms = db.Query("SELECT id FROM platforms WHERE is_active = 1");
                var locations = db.Query("SELECT id FROM locations");
                if (platforms.Count == 0 || locations.Count == 0)
                    throw new InvalidOperationException("Seed platforms and locations before generating posts.");
                var ids = new List<string>();
                db.Execute("BEGIN IMMEDIATE");
                try
                {
                    for (int i = 0; i < 5; i++)
                    {
                        string id = "random_" + Guid.NewGuid().ToString("N");
                        string name = Names[Random.Next(Names.Length)];
                        string body = string.Format(Templates[Random.Next(Templates.Length)], Topics[Random.Next(Topics.Length)]);
                        string now = DateTime.UtcNow.AddMilliseconds(i).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
                        db.ExecuteNonQuery(@"INSERT INTO posts
                            (id,platform_id,location_id,trend_id,author_name,author_handle,text,language,sentiment,published_at,likes,comments,shares,hashtags_json,is_flagged,created_at)
                            VALUES (?,?,?,NULL,?,NULL,?,'en','positive',?,?,?,?,'[]',0,?)",
                            id, platforms[Random.Next(platforms.Count)]["id"], locations[Random.Next(locations.Count)]["id"],
                            name, body, now, Random.Next(1, 250), Random.Next(0, 35), Random.Next(0, 20), now);
                        ids.Add(id);
                    }
                    db.Execute("COMMIT");
                }
                catch
                {
                    db.Execute("ROLLBACK");
                    throw;
                }
                var result = new List<Dictionary<string, object>>();
                foreach (string id in ids)
                    result.Add(db.Query("SELECT ps.id, ps.author_name, ps.text, ps.published_at, p.name AS platform FROM posts ps JOIN platforms p ON p.id = ps.platform_id WHERE ps.id = ?", id)[0]);
                return result;
            }
        }
    }
}
