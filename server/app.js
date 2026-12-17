import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { apexUrl, config, ROOT, tenantUrl } from './config.js';
import { createSession, deviceMiddleware, sessionMiddleware } from './lib/auth.js';
import { getContest } from './lib/contests.js';
import { stats as sseStats } from './lib/events.js';
import { feedHealth } from './lib/espn.js';
import { serveMedia } from './lib/uploads.js';
import { brandingOf } from './lib/tenants.js';
import { HttpError, RESERVED_SLUGS } from './lib/util.js';
import { authPage, errorPage, landingPage, legalPage, sandboxPage, tenantPage } from './pages.js';
import { adminRoutes } from './routes/admin.js';
import { platformRoutes } from './routes/platform.js';
import { sandboxRoutes } from './routes/sandbox.js';
import { ensureSandboxTenant, sandboxUser, verifySso } from './lib/sandbox.js';
import { handleSnsPost } from './lib/inbound.js';
import { confirmClick, recordClick, recordOpen } from './lib/emailtrack.js';
import { applySettings } from './lib/settings.js';
import { authRoutes } from './routes/auth.js';
import { publicRoutes } from './routes/public.js';

const AUTH_PAGES = new Set(['login', 'signup', 'forgot', 'reset', 'verify', 'invite']);

/** Determine whether the request is for the apex site or a tenant subdomain. */
function siteFor(req) {
  const host = String(req.hostname || '').toLowerCase();
  const base = config.baseDomain;
  if (host === base || host === `www.${base}`) return { apex: true };
  if (host.endsWith(`.${base}`)) {
    const sub = host.slice(0, -(base.length + 1));
    if (/^[a-z0-9-]+$/.test(sub)) return { slug: sub };
  }
  return { apex: true };
}

function allowedOrigin(origin) {
  try {
    const h = new URL(origin).hostname.toLowerCase();
    return h === config.baseDomain || h.endsWith(`.${config.baseDomain}`);
  } catch { return false; }
}

export function createApp(db) {
  applySettings(db);
  const app = express();
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
        'img-src': ["'self'", 'data:', 'https://a.espncdn.com', 'https://*.espncdn.com', `${config.scheme}://${config.baseDomain}`, `${config.scheme}://*.${config.baseDomain}`],
        'connect-src': ["'self'"],
        'frame-ancestors': ["'none'"],
        'form-action': ["'self'"],
        'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));
  if (config.sandbox.enabled) app.use((_req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });

  // JS/CSS revalidate via ETag so module imports never go stale after a deploy; images cache longer.
  const staticOpts = {
    index: false,
    setHeaders(res, file) {
      res.set('Cache-Control', /\.(js|css)$/.test(file) ? 'no-cache' : `public, max-age=${config.isProd ? 604800 : 0}`);
    },
  };
  app.use('/static', express.static(path.join(ROOT, 'public'), staticOpts));
  app.use('/assets', express.static(path.join(ROOT, 'public', 'assets'), staticOpts));
  app.get('/media/:t/:file', serveMedia);
  app.get('/robots.txt', (_req, res) => res.type('text/plain').send(config.sandbox.enabled ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nDisallow: /api/\nDisallow: /admin\n'));
  app.get('/favicon.ico', (_req, res) => res.redirect(301, '/static/img/favicon.svg'));
  app.get('/sw.js', (_req, res) => {
    res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
    res.sendFile(path.join(ROOT, 'public', 'sw.js'));
  });
  app.get('/manifest.webmanifest', (req, res) => {
    const site = siteFor(req);
    const tenant = site.slug ? db.get("SELECT * FROM tenants WHERE slug = ? AND status = 'active'", site.slug) : null;
    const b = tenant ? brandingOf(tenant) : null;
    const icon = b?.logo || '/static/img/favicon.svg';
    res.type('application/manifest+json').set('Cache-Control', 'no-cache').send(JSON.stringify({
      name: tenant ? tenant.name : 'TeamPoolHub',
      short_name: (tenant ? tenant.name : 'TeamPoolHub').slice(0, 24),
      start_url: '/', scope: '/', display: 'standalone',
      background_color: b?.background || '#F5F7FB', theme_color: b?.dark || '#0B1220',
      icons: [{ src: icon, sizes: 'any', type: icon.endsWith('.svg') ? 'image/svg+xml' : 'image/png', purpose: 'any' }],
    }));
  });

  // Email tracking: open pixel and click redirect (destinations come only from the stored email, never the URL).
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const who = (req) => ({ ip: req.ip, ua: req.get('user-agent') || '' });
  app.get('/e/o/:token.gif', (req, res) => {
    try { if (/^[\w-]{20,40}$/.test(req.params.token)) recordOpen(db, req.params.token, who(req)); } catch (err) { console.error('[track]', err.message); }
    res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0', 'Referrer-Policy': 'no-referrer' }).send(GIF);
  });
  app.get('/e/c/:token/:i', (req, res) => {
    const url = /^[\w-]{20,40}$/.test(req.params.token) && /^\d{1,3}$/.test(req.params.i) ? recordClick(db, req.params.token, req.params.i, who(req)) : null;
    if (!url) return res.redirect(302, `${config.scheme}://${config.baseDomain}/`);
    const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' }).type('html').send(`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Opening…</title>
<script src="/static/js/go.js" defer></script></head><body style="font-family:system-ui,sans-serif;text-align:center;padding:3rem 1rem;color:#334155">
<p>Opening your link…</p><p><a id="go" href="${esc(url)}" data-confirm="/e/c/${req.params.token}/${req.params.i}/h">Continue</a></p></body></html>`);
  });
  app.post('/e/c/:token/:i/h', (req, res) => {
    if (/^[\w-]{20,40}$/.test(req.params.token) && /^\d{1,3}$/.test(req.params.i)) {
      try { confirmClick(db, req.params.token, req.params.i, who(req)); } catch (err) { console.error('[track]', err.message); }
    }
    res.sendStatus(204);
  });

  // SES inbound mail arrives via SNS (text/plain JSON); authenticity is checked by SNS signature + topic allow-list.
  if (!config.sandbox.enabled) app.post('/api/inbound/ses', express.text({ type: '*/*', limit: '1mb' }), async (req, res) => {
    try { res.sendStatus(await handleSnsPost(db, req.body)); } catch (err) { console.error('[inbound]', err.message); res.sendStatus(500); }
  });

  // ---------- API ----------
  const api = express.Router();
  api.use((req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      if (origin && !allowedOrigin(origin)) return next(new HttpError(403, 'Cross-site request blocked'));
    }
    next();
  });
  api.use(sessionMiddleware(db));
  api.use(deviceMiddleware);
  api.get('/health', (_req, res) => {
    db.get('SELECT 1');
    res.json({ ok: true, version: config.version, sse: sseStats(), feed: feedHealth() });
  });
  api.use('/auth', authRoutes(db));
  api.use('/admin', adminRoutes(db));
  api.use('/platform', platformRoutes(db));
  if (config.sandbox.enabled) api.use('/sandbox', sandboxRoutes(db));
  api.use('/', publicRoutes(db));
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found')));
  app.use('/api', api);

  // ---------- Pages ----------
  app.use(sessionMiddleware(db));
  app.use(deviceMiddleware);
  app.get('/{*path}', (req, res, next) => {
    const site = siteFor(req);
    const parts = req.path.split('/').filter(Boolean).map((p) => decodeURIComponent(p).toLowerCase());
    let slug = site.slug;
    let base = '';
    if (parts.length === 1 && (parts[0] === 'privacy' || parts[0] === 'terms')) {
      const t = site.apex ? null : db.get("SELECT * FROM tenants WHERE slug = ? AND status = 'active'", site.slug);
      return res.send(legalPage(parts[0], t ? { branding: brandingOf(t), teamName: t.name } : {}));
    }
    if (site.apex) {
      if (!parts.length) return res.send(landingPage());
      if (AUTH_PAGES.has(parts[0])) return res.send(authPage(parts[0]));
      if (parts[0] === 'platform') return res.send(authPage('platform'));
      if (parts[0] === 'logout') return res.redirect('/login?logout=1');
      if (config.sandbox.enabled && parts[0] === 'sandbox') {
        res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        if (parts[1] !== 'sso') return res.send(sandboxPage());
        let team;
        try {
          const user = sandboxUser(db, verifySso(db, req.query.t));
          createSession(db, res, user, req);
          team = ensureSandboxTenant(db, user);
        } catch (err) {
          return res.status(err.status || 500).send(errorPage(err.status || 500, err.status ? err.message : 'Sandbox sign-in failed'));
        }
        // Land in a real team admin (sidebar and all); sandbox tools live under 🧪 Sandbox tools.
        return res.redirect(303, tenantUrl(team.slug, '/admin'));
      }
      slug = parts.shift();
      if (RESERVED_SLUGS.has(slug)) return next();
      if (config.wildcard) {
        const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
        return res.redirect(302, tenantUrl(slug, `/${parts.join('/')}${qs}`));
      }
      base = `/${slug}`;
    }
    // Platform pages only exist on the apex; team subdomains bounce there instead of 404ing.
    if (!site.apex && (parts[0] === 'platform' || (config.sandbox.enabled && parts[0] === 'sandbox'))) return res.redirect(302, apexUrl(`/${parts[0]}`));
    const tenant = db.get('SELECT * FROM tenants WHERE slug = ?', slug);
    if (!tenant || tenant.status !== 'active') return res.status(404).send(errorPage(404, tenant ? 'This site is unavailable' : 'We couldn\'t find that team site'));
    if (!parts.length) return res.send(tenantPage(tenant, { base, page: 'home' }));
    if (parts[0] === 'admin') return res.send(tenantPage(tenant, { base, page: 'admin' }));
    if (parts[0] === 'payout' && parts.length === 2) {
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
      return res.send(tenantPage(tenant, { base, page: 'payout' }));
    }
    if (AUTH_PAGES.has(parts[0])) return res.send(authPage(parts[0], { tenant, base }));
    const contest = getContest(db, tenant.id, parts[0]);
    if (!contest || contest.status === 'archived') return res.status(404).send(errorPage(404, 'That pool doesn\'t exist (yet!)', brandingOf(tenant)));
    if (parts.length > 2 || (parts[1] && parts[1] !== 'print')) return next();
    res.set('Cache-Control', 'no-store');
    res.send(tenantPage(tenant, { base, page: 'contest', contest, sub: parts[1] || null }));
  });

  app.use((req, res) => res.status(404).send(errorPage(404, 'Page not found')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const status = err instanceof HttpError ? err.status : err.status || err.statusCode || 500;
    if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl}`, err);
    const message = status >= 500 && !(err instanceof HttpError) ? 'Something went wrong — please try again.' : err.message;
    if (req.originalUrl.startsWith('/api/')) return res.status(status).json({ error: message, ...(err.extra || {}) });
    res.status(status).send(errorPage(status, message));
  });

  return app;
}
