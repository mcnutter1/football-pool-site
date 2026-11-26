import { apexUrl, config, tenantUrl } from './config.js';
import { brandingOf, cssVars, fontsHref, DEFAULT_BRANDING, publicTenant } from './lib/tenants.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export const PLATFORM_BRANDING = { ...DEFAULT_BRANDING, primary: '#2563EB', dark: '#0B1220', charcoal: '#1E293B', accent: '#FACC15', background: '#F5F7FB', heading_font: 'Oswald', body_font: 'Inter' };

export function shell({ title, description = '', branding = PLATFORM_BRANDING, entry, boot = {}, bodyClass = '', ogImage = null, content = '', canonical = null }) {
  const b = { ...DEFAULT_BRANDING, ...branding };
  const v = config.version;
  const icon = b.logo || '/static/img/favicon.svg';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="${esc(b.dark)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
<meta name="twitter:card" content="summary">
<link rel="icon" href="${esc(icon)}">
<link rel="apple-touch-icon" href="${esc(icon)}">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${esc(fontsHref(b))}">
<link rel="stylesheet" href="/static/css/app.css?v=${v}">
<style>${cssVars(b)}</style>
</head>
<body class="${esc(bodyClass)}">
<a class="skip-link" href="#main">Skip to content</a>
<div id="app">${content}</div>
<div id="toasts" class="toasts" role="status" aria-live="polite"></div>
<script type="application/json" id="boot">${safeJson({ ...boot, apex: apexUrl('/'), wildcard: config.wildcard, baseDomain: config.baseDomain, version: v })}</script>
${entry ? `<script type="module" src="/static/js/${entry}.js?v=${v}"></script>` : ''}
</body>
</html>`;
}

const loading = '<main id="main" class="page-loading"><div class="spinner" aria-label="Loading"></div></main>';

export function tenantPage(tenant, { base, page, contest = null, sub = null }) {
  const b = brandingOf(tenant);
  const pt = publicTenant(tenant);
  const ogLogo = b.logo ? `${new URL(tenantUrl(tenant.slug, '/')).origin}${b.logo}` : null;
  if (page === 'contest') {
    return shell({
      title: `${contest.title} · ${tenant.name}`,
      description: contest.settings.subtitle || `${tenant.name} — ${contest.type === 'squares' ? 'football squares' : "pick'em"} pool. Pick your ${contest.type === 'squares' ? 'squares' : 'winners'} online.`,
      branding: b, entry: 'contest', bodyClass: `tenant contest-page ${sub === 'print' ? 'print-mode' : ''}`,
      boot: { page, base, tenant: pt, contestSlug: contest.slug, print: sub === 'print' },
      ogImage: ogLogo, content: loading, canonical: tenantUrl(tenant.slug, `/${contest.slug}`),
    });
  }
  if (page === 'admin') {
    return shell({ title: `Admin · ${tenant.name}`, branding: b, entry: 'admin/app', bodyClass: 'tenant admin-page', boot: { page, base, tenant: pt }, content: loading });
  }
  return shell({
    title: `${tenant.name} · Pools`, description: tenant.tagline || `${tenant.name} football pools and fundraisers`, branding: b, entry: 'tenant',
    bodyClass: 'tenant tenant-home', boot: { page: 'home', base, tenant: pt }, ogImage: ogLogo, content: loading, canonical: tenantUrl(tenant.slug, '/'),
  });
}

export function authPage(kind, { tenant = null, base = '' } = {}) {
  const titles = { login: 'Sign in', signup: 'Create your team site', forgot: 'Reset password', reset: 'Choose a new password', verify: 'Confirm email', invite: 'Accept invite', platform: 'Platform admin' };
  return shell({
    title: `${titles[kind] || 'Account'} · TeamPoolHub`,
    branding: tenant ? brandingOf(tenant) : PLATFORM_BRANDING,
    entry: kind === 'platform' ? 'platform' : 'auth',
    bodyClass: 'auth-page',
    boot: { page: kind, base, tenant: tenant ? publicTenant(tenant) : null },
    content: loading,
  });
}

export function errorPage(status, message, branding) {
  return shell({
    title: `${status} · TeamPoolHub`, branding: branding || PLATFORM_BRANDING, bodyClass: 'error-page',
    content: `<main id="main" class="error-wrap"><div class="error-card"><div class="error-code">${status}</div><h1>${esc(message)}</h1><p><a class="btn btn-primary" href="${esc(apexUrl('/'))}">Go to TeamPoolHub</a></p></div></main>`,
  });
}

export function landingPage() {
  const demo = tenantUrl('demo', '/superbowl');
  const cells = Array.from({ length: 100 }, (_, i) => {
    const r = (i * 37 + 11) % 100;
    const cls = r < 22 ? 'a' : r < 40 ? 'u' : 'p';
    return `<span class="mini-sq ${i === 46 ? 'win' : cls}"></span>`;
  }).join('');
  const content = `
<header class="mk-nav">
  <a class="mk-logo" href="/"><span class="mk-mark">TP</span><span>TeamPool<b>Hub</b></span></a>
  <nav><a href="#features">Features</a><a href="#games">Game types</a><a href="#how">How it works</a><a href="/login" class="mk-signin">Sign in</a><a href="/signup" class="btn btn-primary btn-sm">Start free</a></nav>
</header>
<main id="main">
<section class="mk-hero">
  <div class="mk-hero-copy">
    <p class="mk-eyebrow">Football pools for teams, schools &amp; fundraisers</p>
    <h1>The football pool your parents will actually <span>love using.</span></h1>
    <p class="mk-lead">Launch a branded squares board or pick'em in minutes. Tap to pick boxes on any phone, collect Venmo or cash, and let live scores crown winners automatically — every quarter.</p>
    <div class="mk-cta"><a class="btn btn-primary btn-lg" href="/signup">Create your team site</a><a class="btn btn-ghost btn-lg" href="${esc(demo)}">Watch a live demo</a></div>
    <ul class="mk-proof"><li>No app to install</li><li>Free live scores</li><li>Your logo &amp; colors</li></ul>
  </div>
  <div class="mk-hero-art" aria-hidden="true">
    <div class="mk-phone">
      <div class="mk-phone-head"><span class="mk-dot"></span><b>REDBIRDS</b><small>SUPER BOWL POOL</small></div>
      <div class="mk-score"><span>KC <b>17</b></span><em>Q3 · 4:12</em><span><b>21</b> PHI</span></div>
      <div class="mini-grid">${cells}</div>
      <div class="mk-phone-bar">3 squares · $30 <b>Reserve →</b></div>
    </div>
  </div>
</section>
<section id="features" class="mk-section">
  <h2>Better than the spreadsheet. Better than the other sites.</h2>
  <div class="mk-features">
    <article><i>📱</i><h3>Built for thumbs</h3><p>Big tap targets, pinch-free zoom, sticky checkout bar and a one-screen form. Works great on any phone.</p></article>
    <article><i>⚡</i><h3>Live, automatic scoring</h3><p>Scores stream in from a free live feed. Quarter winners light up on the board the moment a period ends.</p></article>
    <article><i>🎨</i><h3>Your brand, your URL</h3><p>yourteam.teampoolhub.com with your logo, colors and fonts. Run as many pools as you like.</p></article>
    <article><i>💸</i><h3>Venmo &amp; cash tracking</h3><p>Show your QR code, track paid vs. unpaid with yellow/green outlines, and export to CSV in a click.</p></article>
    <article><i>⭐</i><h3>Remembers your boxes</h3><p>Every device remembers its own squares, so families can find their boxes instantly on game day.</p></article>
    <article><i>🖨️</i><h3>Print-perfect</h3><p>One click prints a clean, full-page board with names and numbers for the fridge or the team tent.</p></article>
    <article><i>🧪</i><h3>Demo mode</h3><p>Make a demo copy, fill it with fake fans and simulate a whole game in a minute before you go live.</p></article>
    <article><i>🔒</i><h3>Safe &amp; private</h3><p>Phone numbers stay private. Atomic reservations mean no double-booked squares — ever.</p></article>
  </div>
</section>
<section id="games" class="mk-section mk-alt">
  <h2>Pools for every game on the calendar</h2>
  <div class="mk-types">
    <article><h3>Squares (10×10)</h3><p>The classic 100-box board with quarter, halftime and final payouts. Unsold winners can roll over.</p></article>
    <article><h3>Quick Squares (5×5)</h3><p>25 bigger boxes with two numbers each — perfect for smaller teams or higher price points.</p></article>
    <article><h3>Pick'em</h3><p>Pick winners for a slate — Thanksgiving, a Sunday, a playoff round or bowl season — with tiebreakers.</p></article>
    <article><h3>Confidence Pick'em</h3><p>Rank your picks by confidence for more strategy. Ties split automatically.</p></article>
  </div>
  <p class="mk-note">Browse the full NFL and college schedule — regular season, playoffs, Super Bowl and bowl games — or add a custom TBD game and link it later.</p>
</section>
<section id="how" class="mk-section">
  <h2>Live in three steps</h2>
  <ol class="mk-steps">
    <li><b>Create your site</b><span>Pick your address, upload your logo and choose colors.</span></li>
    <li><b>Set up a pool</b><span>Choose a game, price and payouts. Add your Venmo QR.</span></li>
    <li><b>Share the link</b><span>Text it to the team. We handle the board, the scores and the winners.</span></li>
  </ol>
  <div class="mk-cta center"><a class="btn btn-primary btn-lg" href="/signup">Get started — it's free</a></div>
</section>
</main>
<footer class="mk-footer"><span>© ${new Date().getFullYear()} TeamPoolHub</span><span>Organizers are responsible for following local fundraising and gaming rules.</span></footer>`;
  return shell({
    title: 'TeamPoolHub — Football squares & pick\'em pools for teams and fundraisers',
    description: 'Branded, mobile-first football squares and pick\'em pools with live scoring, Venmo/cash tracking and automatic winners.',
    entry: null, bodyClass: 'landing', content, canonical: apexUrl('/'),
  });
}
