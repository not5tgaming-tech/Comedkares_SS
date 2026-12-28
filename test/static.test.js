'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const STATIC = path.join(ROOT, 'static');
const html = fs.readFileSync(path.join(STATIC, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(STATIC, 'api-client.js'), 'utf8');
const css = fs.readFileSync(path.join(STATIC, 'assets', 'app.css'), 'utf8');
const fontsCss = fs.readFileSync(path.join(STATIC, 'assets', 'fonts.css'), 'utf8');

test('index.html: production head, self-hosted assets only, no third-party runtime', () => {
  assert.match(html, /^<!DOCTYPE html>/i);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta charset="UTF-8" \/>/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1\.0" \/>/);
  const desc = html.match(/<meta name="description" content="([^"]+)"/);
  assert.ok(desc && desc[1].length >= 60 && desc[1].length <= 180, 'description meta should be present and a sensible length');
  assert.match(desc[1], /synthetic/i);
  assert.match(html, /<meta name="robots" content="index,follow" \/>/);
  assert.match(html, /<meta property="og:title" content="[^"]+" \/>/);
  assert.match(html, /<meta property="og:description" content="[^"]+" \/>/);
  assert.match(html, /<meta name="theme-color" content="#020617" \/>/);
  assert.match(html, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml" \/>/);
  assert.match(html, /<link rel="alternate icon" href="\/favicon\.ico"/);
  assert.match(html, /<link rel="stylesheet" href="\/assets\/fonts\.css" \/>/);
  assert.match(html, /<link rel="stylesheet" href="\/assets\/app\.css" \/>/);
  assert.match(html, /<script src="\/vendor\/chart\.umd\.min\.js" defer><\/script>/);
  assert.match(html, /<script src="\/vendor\/lucide\.min\.js" defer><\/script>/);
  assert.match(html, /<script src="\/api-client\.js" defer><\/script>/);

  // No Play CDN, no unpinned latest, no remote fonts or scripts at all.
  assert.ok(!/cdn\.tailwindcss\.com/.test(html));
  assert.ok(!/unpkg\.com|lucide@latest/.test(html));
  assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(html));
  assert.ok(!/https?:\/\//.test(html.replace(/xmlns="[^"]*"/g, '')), 'index.html should not reference remote URLs');
  // No inline script/style blocks (everything is served from self).
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'no inline <script> blocks');
  assert.ok(!/<style[\s>]/i.test(html), 'no inline <style> blocks');
  assert.ok(!/\son[a-z]+="/i.test(html), 'no inline event handlers');
  // No stale Tailwind runtime config or unused root font preconnects.
  assert.ok(!/tailwind\.config/.test(html));
});

test('index.html: honest synthetic-demo copy and corrected labels', () => {
  assert.match(html, /SYNTHETIC DEMO/);
  assert.match(html, /fully synthetic demo dataset/i);
  assert.match(html, /Nothing here is live user data/i);
  assert.match(html, /<details id="aboutData"/);
  assert.match(html, /About this data/);
  assert.match(html, /Threat score \(0–100\)/);

  // Labels that previously mislabelled the data.
  assert.match(html, /Posts in scope/);
  assert.match(html, /Active trends/);
  assert.match(html, /Avg forecast confidence/);
  assert.match(html, /High-risk clusters/);
  assert.match(html, /Active phishing signals/);
  assert.match(html, /Active botnet signals/);
  assert.match(html, /Priority Threat Signals/);
  assert.match(html, /Sorted by severity, then most recent/);
  assert.match(html, /Suggested next steps/);
  assert.match(html, /Top Threat Category/);
  assert.match(html, /Fastest-rising vector vs prior 30 days/);
  assert.match(html, /Coordinated Signals/);
  assert.match(html, /90-day extrapolation of post interactions/);

  // Removed claims/labels.
  for (const bad of [/LIVE DB/, /LIVE · just now/, />LIVE</, /live SQLite/i, /Feeds live/i, /Highest-severity matching records/, /Sentiment &amp; top topic/, /Recent Threat Signals/]) {
    assert.ok(!bad.test(html), `stale copy still present: ${bad}`);
  }
  // The old hard-coded peak window and model version must not appear in markup.
  assert.ok(!html.includes('20:00–22:00'));
  assert.ok(!/27\.5%|Peak window:/.test(html));
});

test('api-client.js: read-only GETs only, no ingestion loop, no shared server state, UTC clock', () => {
  assert.ok(!/method\s*:\s*['"]POST['"]/i.test(js), 'client must not issue POST requests');
  assert.ok(!/\/api\/live-feed/.test(js), 'client must not call the retired live-feed endpoint');
  assert.ok(!/\/api\/state/.test(js), 'client must not sync preferences to the server');
  assert.ok(!/syncServerState|LIVE_INTERVAL_MS|pageshow/.test(js));
  assert.ok(!/LIVE · just now|LIVE DB|Database intelligence signals/.test(js));
  assert.ok(!/random_/.test(js));

  // Read-only refresh behaviour.
  assert.match(js, /const REFRESH_INTERVAL_MS = 60000;/);
  assert.match(js, /method: 'GET'/);
  assert.match(js, /\/api\/analytics\/overview\?/);
  assert.match(js, /\/api\/summary\?/);
  assert.match(js, /\/api\/analytics\/threats\?/);
  assert.match(js, /\/api\/filters/);
  assert.match(js, /\/api\/health/);
  assert.match(js, /localStorage\.setItem\(STORAGE_KEY/);
  assert.match(js, /localStorage\.getItem\(STORAGE_KEY/);

  // UTC time handling.
  assert.match(js, /timeZone: 'UTC'/);
  assert.match(js, /' UTC'/);
  assert.ok(!/toLocaleTimeString\(\)/.test(js), 'no local-time clock');
  assert.ok(!/getHours\(\)/.test(js), 'no local-time hour math');

  // Corrected labels and empty states.
  assert.match(js, /Sentiment & top category/);
  assert.match(js, /Peak activity window \(UTC\)/);
  assert.match(js, /Suggested actions/);
  assert.match(js, /Peak posting window for this view/);
  assert.match(js, /Signal: \$\{topPred\.topic\}/);
  assert.match(js, /no active forecasts/);
  assert.match(js, /No posts match this platform and audience combination/);
  assert.match(js, /truncate\(sp\.text, 280\)/);
  assert.match(js, /\['overview', 'apps', 'threats'\]\.includes\(local\.activeView\)/);
  assert.match(js, /in this category/);
  assert.match(js, /peak_top_category_time/);
  assert.match(js, /No active forecasts exist for platforms in this filter/);
  assert.match(js, /No threat signals match the selected platform and threat category/);
  assert.match(js, /No published posts match this filter/);
  assert.match(js, /No threat type is rising versus the prior 30 days/);
  assert.match(js, /vs prior 30 days/);
  assert.ok(!/20:00–22:00/.test(js), 'client must not hard-code the global peak window');
  assert.ok(!/\[\+\d+ chars\]/.test(js));
  assert.ok(!/\+50 chars/.test(js));
});

test('api-client.js: every element id it touches exists in index.html, and every icon exists in pinned Lucide', () => {
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const usedIds = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
  for (const id of usedIds) assert.ok(htmlIds.has(id), `missing element id: ${id}`);
  // No duplicate ids in the document.
  const all = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(all).size, all.length, 'duplicate ids in index.html');

  // Static icons referenced from markup and script.
  const icons = new Set();
  for (const m of (html + '\n' + js).matchAll(/data-lucide="([a-z0-9-]+)"/g)) icons.add(m[1]);
  const lucide = require(path.join(STATIC, 'vendor', 'lucide.min.js'));
  const keys = new Set(Object.keys(lucide.icons || lucide));
  assert.ok(keys.size > 2000, 'full Lucide bundle present');
  for (const name of icons) {
    const pascal = name.split('-').map((s) => s[0].toUpperCase() + s.slice(1)).join('');
    assert.ok(keys.has(pascal), `icon "${name}" is not in the pinned Lucide bundle`);
  }
  // Platform icons come from the seed pack and must exist too.
  const seed = require(path.join(ROOT, 'lib', 'seed.js')).loadSeed();
  for (const p of seed.platforms) {
    const pascal = p.icon.split('-').map((s) => s[0].toUpperCase() + s.slice(1)).join('');
    assert.ok(keys.has(pascal), `platform ${p.slug} icon "${p.icon}" is missing from Lucide`);
  }
});

test('compiled stylesheet contains Tailwind output and the custom components', () => {
  assert.ok(css.length > 15000, 'compiled CSS should be a real build, not a placeholder');
  for (const sel of ['.glass', '.glow-border', '.mesh', '.dot-grid', '.nav-item', '.view', '.entry-hide', '.app-show', '.progress-fill', '.live-flash', '.chart-empty', '.noscript-note', 'canvas']) {
    assert.ok(css.includes(sel), `custom CSS missing ${sel}`);
  }
  for (const util of ['.grid', '.rounded-2xl', '.text-rose-300', '.bg-emerald-400', '.opacity-50', '.cursor-not-allowed', '.sm\\:grid-cols-3', '.xl\\:grid-cols-2', '.xl\\:grid-cols-4', '--tw-gradient']) {
    assert.ok(css.includes(util), `Tailwind utility missing: ${util}`);
  }
  assert.ok(/@media \(min-width:\s*640px\)/.test(css));
  assert.ok(!/cdn\.tailwindcss\.com|unpkg\.com|@tailwind\s+(base|components|utilities)/.test(css), 'compiled CSS must not contain Play CDN references or unprocessed directives');
  assert.match(css, /\.shadow-neon\{--tw-shadow:0 0 36px rgba\(139,92,246,\.3\)/);
  assert.match(css, /tailwindcss v3\.4\.17/);
});

test('self-hosted fonts and vendored libraries are pinned and complete', () => {
  // Fonts: every url() in fonts.css resolves to a non-empty woff2 file.
  const urls = [...fontsCss.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 4);
  for (const u of urls) {
    assert.match(u, /^\/fonts\/[a-z0-9.-]+\.woff2$/);
    const file = path.join(STATIC, u.replace(/^\//, ''));
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 5000, `font missing: ${u}`);
    const head = fs.readFileSync(file).subarray(0, 4).toString('latin1');
    assert.equal(head, 'wOF2', `${u} is not a woff2 file`);
  }
  // Variable-weight declarations match the vendored variable fonts.
  assert.match(fontsCss, /font-family: 'Inter';[^}]*font-weight: 100 900/);
  assert.match(fontsCss, /font-family: 'Manrope';[^}]*font-weight: 200 800/);

  const chart = fs.readFileSync(path.join(STATIC, 'vendor', 'chart.umd.min.js'), 'utf8');
  assert.ok(chart.includes('chart.js@4.4.4'), 'Chart.js must be the pinned 4.4.4 build');
  assert.ok(chart.length > 150000);
  const lucide = fs.readFileSync(path.join(STATIC, 'vendor', 'lucide.min.js'), 'utf8');
  assert.ok(/lucide v\d+\.\d+\.\d+/.test(lucide), 'Lucide banner with pinned version');
  assert.ok(!/unpkg/.test(lucide.slice(-300)));

  const ico = fs.readFileSync(path.join(STATIC, 'favicon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.length > 200);
  const svg = fs.readFileSync(path.join(STATIC, 'favicon.svg'), 'utf8');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
});

test('repository docs and build config exist (README, package.json, Tailwind source)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.start, 'node server.js');
  assert.match(pkg.scripts['build:css'], /tailwindcss/);
  assert.equal(pkg.devDependencies.tailwindcss, '3.4.17');
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, 'zero runtime dependencies');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /synthetic/i);
  assert.match(readme, /read-only/i);
  assert.match(readme, /npm start/);
  assert.match(readme, /Threat score/i);
  const input = fs.readFileSync(path.join(ROOT, 'src', 'input.css'), 'utf8');
  assert.match(input, /@tailwind base;/);
  assert.match(input, /@tailwind utilities;/);
});
