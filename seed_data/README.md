# Social Sync synthetic seed data

This package contains fictional development/test data for the Social Sync site:

| File | Records |
| --- | ---: |
| `platforms.json` | 30 |
| `locations.json` | 80 |
| `trends.json` | 80 |
| `predictions.json` | 80 |
| `posts_part1.json`–`posts_part4.json` | 800 total (200 each) |
| `threats_part1.json`–`threats_part2.json` | 500 total (250 each) |

All records use stable string IDs (`plt_001`, `loc_001`, `trd_0001`, `prd_0001`, `pst_00001`, `tht_00001`). Foreign-key fields ending in `_id` refer to those IDs; optional references are `null`. `predictions.trend_id`, `posts.trend_id`, and the threat references link into their corresponding data sets. Dates are UTC ISO-8601 strings from 2025-12-05 through 2026-12-04. The generator uses a fixed seed so its output is reproducible.

## Schema assumptions

The deployed page could not be fetched from this environment, so its actual API/schema and import workflow could not be confirmed. These files model a conventional social-listening dashboard with platform and geographic dimensions, observed trends, forecasts, social posts, and threat signals. Field names and enum values are therefore proposed seed conventions, not verified endpoint contracts. The `example.invalid` links are intentionally non-routable synthetic references; all names and handles are fictional.

The package includes `generate_social_sync_seed.py` to regenerate all JSON files with Python 3. The site was not modified and these records have not been uploaded.
