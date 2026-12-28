'use strict';

/**
 * Social Sync — read-only synthetic demo server.
 *
 * Zero runtime dependencies (Node 18+). Every API route is a GET that reads a
 * deterministic in-memory snapshot. There are no write endpoints, no shared
 * per-visitor state and no external network calls at runtime.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const analytics = require('./lib/analytics');
const { createWorldEngine } = require('./lib/world');
const { iso } = require('./lib/util');

const STATIC_DIR = path.join(__dirname, 'static');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

function parseAllowedOrigins(value) {
  const raw = Array.isArray(value) ? value.join(',') : String(value || '');
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== '*')
  );
}

function applyCommonHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

function applyCors(req, res, allowedOrigins) {
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (!origin) return;
  if (allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function safeHost(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
  return /^[a-zA-Z0-9.\-:[\]]+$/.test(host) ? host : 'localhost:3000';
}

function baseUrl(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = forwardedProto === 'https' || forwardedProto === 'http'
    ? forwardedProto
    : req.socket && req.socket.encrypted ? 'https' : 'http';
  return `${proto}://${safeHost(req)}`;
}

function escapeXml(value) {
  return String(value).replace(/[<>&'"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]));
}

function createApp(options = {}) {
  const engine = options.engine || createWorldEngine(options);
  const staticDir = path.resolve(options.staticDir || STATIC_DIR);
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins != null ? options.allowedOrigins : process.env.ALLOWED_ORIGINS);
  const logger = options.logger || console;

  function sendJson(req, res, status, body, extraHeaders) {
    const payload = Buffer.from(JSON.stringify(body));
    applyCommonHeaders(res);
    applyCors(req, res, allowedOrigins);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', payload.length);
    res.setHeader('Cache-Control', 'no-store');
    if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
    if (req.method === 'HEAD') return res.end();
    return res.end(payload);
  }

  function sendText(req, res, status, text, contentType, extraHeaders) {
    const payload = Buffer.from(text);
    applyCommonHeaders(res);
    applyCors(req, res, allowedOrigins);
    res.statusCode = status;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', payload.length);
    res.setHeader('Cache-Control', 'no-store');
    if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
    if (req.method === 'HEAD') return res.end();
    return res.end(payload);
  }

  function methodNotAllowed(req, res, allow) {
    return sendJson(req, res, 405, {
      error: 'Method not allowed',
      message: 'This is a read-only demo API. Use GET (state is simulated deterministically; nothing is ever written).',
      allow
    }, { Allow: allow });
  }

  function handleApi(req, res, url) {
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      applyCommonHeaders(res);
      applyCors(req, res, allowedOrigins);
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      return res.end();
    }

    // Live ingestion is retired. Answer clearly instead of pretending.
    if (pathname === '/api/live-feed') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(req, res, 'GET, HEAD');
      return sendJson(req, res, 410, {
        error: 'Gone',
        message: 'Live ingestion has been retired. The demo uses a deterministic read-only simulation; refreshing a view simply recomputes it for the current time. Reads never mutate data.',
        simulation: 'deterministic-read-only'
      });
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return methodNotAllowed(req, res, 'GET, HEAD');
    }

    const q = url.searchParams;

    if (pathname === '/api/health') {
      return sendJson(req, res, 200, analytics.getHealth(engine.snapshot()));
    }
    if (pathname === '/api/state') {
      // Neutral defaults only: visitor preferences live in localStorage.
      return sendJson(req, res, 200, analytics.getNeutralState());
    }
    if (pathname === '/api/filters') {
      return sendJson(req, res, 200, analytics.getFilters(engine.snapshot()));
    }
    if (pathname === '/api/analytics/overview') {
      const world = engine.snapshot();
      return sendJson(req, res, 200, analytics.getOverview(world, {
        platform: q.get('platform'),
        segment: q.get('segment')
      }));
    }
    if (pathname === '/api/summary') {
      const world = engine.snapshot();
      return sendJson(req, res, 200, analytics.getSummary(world, {
        platform: q.get('platform'),
        segment: q.get('segment')
      }));
    }
    if (pathname === '/api/analytics/threats') {
      const world = engine.snapshot();
      return sendJson(req, res, 200, analytics.getThreats(world, {
        platform: q.get('platform'),
        type: q.get('type')
      }));
    }

    return sendJson(req, res, 404, {
      error: 'Not found',
      message: `No API route matches ${pathname}.`,
      routes: ['/api/health', '/api/filters', '/api/analytics/overview', '/api/summary', '/api/analytics/threats', '/api/state']
    });
  }

  function serveStatic(req, res, url) {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendText(req, res, 405, 'Method not allowed', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch (_) {
      return sendText(req, res, 400, 'Bad request', 'text/plain; charset=utf-8');
    }
    if (pathname.includes('\0')) return sendText(req, res, 400, 'Bad request', 'text/plain; charset=utf-8');
    if (pathname === '/') pathname = '/index.html';

    // Resolve inside the static directory only. path.resolve normalises "..".
    const rel = pathname.replace(/^\/+/, '');
    const filePath = path.resolve(staticDir, rel);
    if (filePath !== staticDir && !filePath.startsWith(staticDir + path.sep)) {
      return sendText(req, res, 404, 'Not found', 'text/plain; charset=utf-8');
    }

    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        return sendText(req, res, 404, 'Not found', 'text/plain; charset=utf-8');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      // The shell and the app script revalidate on every load; pinned vendor
      // libraries, fonts and built assets are content-stable and cached for a year.
      const revalidate = pathname === '/' || pathname === '/index.html' || pathname === '/api-client.js';
      const immutable = /^\/(vendor|fonts|assets)\//.test(pathname) && ext !== '.css';
      const fontOrBuiltCss = /^\/(fonts|assets)\//.test(pathname);
      const cacheControl = revalidate
        ? 'no-cache'
        : immutable
          ? 'public, max-age=31536000, immutable'
          : fontOrBuiltCss
            ? 'public, max-age=86400'
            : 'public, max-age=3600';

      applyCommonHeaders(res);
      applyCors(req, res, allowedOrigins);
      res.statusCode = 200;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', cacheControl);
      res.setHeader('Last-Modified', stat.mtime.toUTCString());

      if (method === 'HEAD') return res.end();

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) {
          applyCommonHeaders(res);
          res.statusCode = 500;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Internal server error');
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
      return undefined;
    });
    return undefined;
  }

  function handleRequest(req, res) {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch (_) {
      return sendJson(req, res, 400, { error: 'Bad request', message: 'Malformed request URL.' });
    }

    try {
      if (url.pathname === '/robots.txt') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendText(req, res, 405, 'Method not allowed', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
        }
        const body = [
          'User-agent: *',
          'Allow: /',
          'Disallow: /api/',
          '',
          `Sitemap: ${baseUrl(req)}/sitemap.xml`,
          ''
        ].join('\n');
        return sendText(req, res, 200, body, 'text/plain; charset=utf-8');
      }

      if (url.pathname === '/sitemap.xml') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendText(req, res, 405, 'Method not allowed', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
        }
        const base = escapeXml(baseUrl(req));
        const lastmod = iso(engine.anchorMs).slice(0, 10);
        const body = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          '  <url>',
          `    <loc>${base}/</loc>`,
          `    <lastmod>${lastmod}</lastmod>`,
          '    <changefreq>daily</changefreq>',
          '    <priority>1.0</priority>',
          '  </url>',
          '</urlset>',
          ''
        ].join('\n');
        return sendText(req, res, 200, body, 'application/xml; charset=utf-8');
      }

      if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
      return serveStatic(req, res, url);
    } catch (err) {
      if (err instanceof analytics.ApiError) {
        return sendJson(req, res, err.status, {
          error: err.message,
          details: err.details
        });
      }
      if (logger && typeof logger.error === 'function') {
        logger.error(`[${new Date().toISOString()}] Unhandled error for ${req.method} ${url.pathname}:`, err && err.stack ? err.stack : err);
      }
      if (!res.headersSent) {
        return sendJson(req, res, 500, { error: 'Internal server error', message: 'An unexpected error occurred while processing the request.' });
      }
      return res.destroy();
    } finally {
      res.once('finish', () => {
        if (options.accessLog && logger && typeof logger.log === 'function') {
          logger.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
        }
      });
    }
  }

  return { handleRequest, engine };
}

function createServer(options = {}) {
  const app = createApp(options);
  const server = http.createServer(app.handleRequest);
  server.engine = app.engine;
  return server;
}

function startServer(options = {}) {
  const port = Number(options.port != null ? options.port : process.env.PORT || 3000);
  const host = String(options.host != null ? options.host : process.env.HOST || '0.0.0.0');
  const server = createServer(options);
  server.listen(port, host, () => {
    const anchor = iso(server.engine.anchorMs);
    console.log(`Social Sync (synthetic demo) listening on http://localhost:${port}`);
    console.log(`Read-only API · deterministic simulation anchored at ${anchor} · no runtime dependencies`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp, createServer, startServer, CONTENT_SECURITY_POLICY, SECURITY_HEADERS };
