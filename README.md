# Social Sync — Database-Backed Backend & Dashboard

A cohesive local backend, SQLite database, seeder, and dynamic frontend binding for **Social Sync**, powered exclusively by the synthetic seed dataset (`platforms.json`, `locations.json`, `trends.json`, `predictions.json`, `posts_part1-4.json`, `threats_part1-2.json`).

## Architecture

- **Database:** Local SQLite (`social_sync.db`) via Windows' built-in `winsqlite3.dll`, defined in [`schema.sql`](schema.sql) with foreign keys and indexes across `platforms` (30), `locations` (80), `trends` (80), `predictions` (80), `posts` (800), and `threats` (500).
- **Seeder:** [`src/SeedDatabase.cs`](src/SeedDatabase.cs) (`SeedDatabase.exe`) ingests all 12 JSON files and computes deterministic SHA-256 evidence hashes for threat records.
- **Backend Server:** [`src/SocialSyncServer.cs`](src/SocialSyncServer.cs) (`SocialSyncServer.exe`) is a zero-dependency .NET Framework HTTP server (`TcpListener`) serving [`static/index.html`](static/index.html), [`static/api-client.js`](static/api-client.js), and the REST API with CORS enabled.
- **Frontend:** [`static/index.html`](static/index.html) preserves the exact UI layout, CSS, and DOM structure while removing all hardcoded mock data and driving every chart, filter, KPI, insight, and threat feed from `/api/*` via [`static/api-client.js`](static/api-client.js). No dataset or external media/image assets are rendered.

## Quick Start (One Command)

Run from `C:\Users\amogh\.gemini\antigravity\scratch\social-sync-app`:

```powershell
.\start.bat
```

Or using PowerShell directly:

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

Then open **http://localhost:8080/** in your browser.

### Optional Flags

```powershell
# Force re-compile and re-seed from scratch on a custom port
powershell -ExecutionPolicy Bypass -File .\start.ps1 -Port 8080 -ForceReseed -Rebuild
```

## API Endpoints

### Health & Reference
- `GET /api/health` — Server status and live SQLite row counts across all 6 tables.
- `GET /api/filters` — Menu platforms (`YouTube`, `X`, `Reddit`, `Instagram`), geographic regions, threat types, severities, statuses, and audience segments (`All audiences`, `Content Creator`, `Brands`, `Startups`, `Students`).
- `GET /api/platforms` — All 30 platforms with aggregated trend counts, volume, post counts, engagement, and threat counts.
- `GET /api/locations?region=&country=&q=` — Filterable geographic locations with post/trend/threat counts.

### Summary & Analytics
- `GET /api/summary?platform=global|<slug>&segment=all|<id>&timeframe=all|7d|30d|90d|180d|365d` — Aggregated KPIs, post sentiment breakdown, platform distribution, location hotspots, cybersecurity intelligence metrics, priority signals, and SHA-256 evidence snapshot.
- `GET /api/analytics/overview?platform=global|<slug>&segment=all|<id>` — Chart datasets (`popularity_chart`, `category_chart`, `compare_chart`, `forecast_chart`), peak activity windows, platform deep-dive cards, and prediction tiles.
- `GET /api/analytics/discovery` — Discovery platform volume comparison, top discussed topics, and growth highlights.
- `GET /api/analytics/threats?platform=all|<slug>&type=all|<type>&region=all|<region>&severity=all|<sev>&status=all|<status>&timeframe=...` — Threat KPIs, matrix counts, peak threat window, category/region/app exposure bars, velocity/escalation metrics, priority feed, and forecast radar.

### Paginated Feeds & Tables
All feed endpoints support `page`, `limit` (max 100), `q` (full-text `LIKE` search), `platform`, `location`, `region`, and `timeframe`:
- `GET /api/posts?platform=&location=&region=&sentiment=&language=&trend_id=&timeframe=&q=&sort=published_at|likes|comments|shares&page=1&limit=20`
- `GET /api/threats?platform=&location=&region=&type=&severity=&status=&timeframe=&q=&page=1&limit=20`
- `GET /api/trends?platform=&location=&region=&status=&topic=&timeframe=&q=&sort=volume|growth_percent|sentiment_score&page=1&limit=20`
- `GET /api/predictions?platform=&location=&region=&prediction_type=&direction=&timeframe=&q=&page=1&limit=20`




## Synthetic social analytics

The dashboard summary and overview requests generate five random social
analytics actions for the selected platform and audience. Worldwide and All
audiences are supported. An action creates a post, creates a trend with a
derived forecast, or increases likes, comments and shares on a post. Paired
summary and overview requests share a batch. The existing dashboard reads
the updated database. Direct requests to these APIs can also trigger a batch.

The generator is src/RandomSocialActivity.cs. The frontend is unchanged.
## Database persistence

The server opens the existing SQLite database when it starts. It seeds only
when the database file is missing or empty. Normal restarts preserve all rows.

Set SOCIAL_SYNC_DB to an absolute file path on persistent storage. Windows
start.ps1 and the server both honor this variable. The --db argument overrides
it. Avoid -ForceReseed when preserving data.

The Docker image defaults to /data/social_sync.db. Mount persistent storage
at /data when running or deploying the container. For example, with Docker:

    docker run -p 8080:8080 -v social-sync-data:/data YOUR_IMAGE

For hosted deployments, configure the equivalent persistent disk or volume in
your hosting dashboard. A container's temporary filesystem can be replaced
during deployment. Before switching paths, back up the current SQLite database
using SQLite's backup facility or stop the app cleanly and copy the database
to the persistent location. Do not replace the persisted database with the
repository's seed database during deployment.

The dashboard still generates a batch when its analytics APIs load. A restart
alone does not generate data or reset the counts.
