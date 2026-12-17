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
<meta name="google-adsense-account" content="ca-pub-0128079993284476">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${config.sandbox.enabled ? '<meta name="robots" content="noindex, nofollow">' : ''}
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
<script type="application/json" id="boot">${safeJson({ ...boot, apex: apexUrl('/'), wildcard: config.wildcard, baseDomain: config.baseDomain, version: v, ...(config.sandbox.enabled ? { sandbox: true } : {}) })}</script>
${config.sandbox.enabled ? `<script type="module" src="/static/js/sandbox/widget.js?v=${v}"></script>` : ''}
${entry ? `<script type="module" src="/static/js/${entry}.js?v=${v}"></script>` : ''}
<script type="module" src="/static/js/consent.js?v=${v}"></script>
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
  if (page === 'payout') {
    return shell({ title: `Your prize · ${tenant.name}`, branding: b, entry: 'payout', bodyClass: 'tenant payout-page', boot: { page, base, tenant: pt }, content: loading });
  }
  return shell({
    title: `${tenant.name} · Pools`, description: tenant.tagline || `${tenant.name} football pools and fundraisers`, branding: b, entry: 'tenant',
    bodyClass: 'tenant tenant-home', boot: { page: 'home', base, tenant: pt }, ogImage: ogLogo, content: loading, canonical: tenantUrl(tenant.slug, '/'),
  });
}

export function sandboxPage() {
  return shell({ title: 'Sandbox console · TeamPoolHub', entry: 'sandbox/console', bodyClass: 'sandbox-console', boot: { page: 'sandbox' }, content: loading });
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

const UPDATED = 'November 27, 2026';

/** Plain-language privacy policy and terms, served on the main site and every team site. */
export function legalPage(kind, { branding = PLATFORM_BRANDING, teamName = null } = {}) {
  const email = esc(config.legalEmail);
  const privacy = `
<h1>Privacy Policy</h1><p class="muted">Last updated ${UPDATED}</p>
<p>TeamPoolHub hosts football squares and pick'em pools that youth teams and other organizations run as fundraisers${teamName ? `, including ${esc(teamName)}` : ''}. This policy explains what we collect, why, and the choices you have.</p>
<h2>Information we collect</h2>
<ul>
<li><b>When you enter a pool:</b> your name, phone number, email address (if provided), the player or participant you are supporting, the squares or picks you choose, and how you plan to pay (for example Venmo or cash). We do not process card payments and never receive your bank or Venmo login.</li>
<li><b>Organizer accounts:</b> name, email address, a securely hashed password, team branding and pool settings.</li>
<li><b>Automatically:</b> your IP address, browser type and a random device identifier stored in a cookie, used to remember your entries on this device, keep the site secure, prevent abuse and keep an activity log of changes.</li>
<li><b>Notifications:</b> if you turn on alerts, your browser's push subscription and your alert preferences.</li>
</ul>
<h2>How we use it</h2>
<ul>
<li>To run the pool: reserve your squares, show your first name and last initial (and, if the organizer enables it, the player you support) on the public board, record payments and determine winners.</li>
<li>To contact you about your entry, payment and results, including confirmation emails and alerts you choose to receive.</li>
<li>To let the organizing team keep a record of supporters, their contributions and winnings, and <b>contact you about future pools and fundraisers run by that team</b>.</li>
<li>To keep the service secure, investigate problems and comply with law.</li>
</ul>
<h2>Who can see your information</h2>
<ul>
<li><b>The public</b> sees only what appears on the board (for example "Jake S."), never your phone number or email.</li>
<li><b>The team's organizers</b> (administrators of the pool you entered) see the details you provide, your payment status and winnings.</li>
<li><b>Service providers</b> that help us operate (hosting, email delivery through Amazon Web Services, browser push services) process data on our behalf.</li>
<li>We <b>do not sell</b> your personal information and we do not use advertising or cross-site tracking cookies.</li>
</ul>
<h2>Cookies and local storage</h2>
<p>We use a small number of first-party cookies and browser storage that are needed for the site to work: a sign-in session and security token for organizers, a device identifier so your entries are remembered, and local storage for your selected and watched squares and your notice preferences. You can clear these in your browser settings, but the site may not remember your entries afterward.</p>
<h2>Retention</h2>
<p>Pool records, entries and payment history are kept so teams can reconcile fundraisers and run future events. Organizers can remove entries from their pools; you can ask us to delete or correct your information at any time.</p>
<h2>Your choices</h2>
<ul>
<li>Ask the team organizer, or email <a href="mailto:${email}">${email}</a>, to access, correct or delete your information or to stop future contact.</li>
<li>Turn off alerts at any time from the pool's 🔔 Alerts button or your browser settings.</li>
</ul>
<h2>Children</h2>
<p>Pools are entered by adults on behalf of their families. The service is not directed to children under 13 and we do not knowingly collect their personal information beyond a player's first name, last initial and jersey number supplied by an adult.</p>
<h2>Changes</h2>
<p>We may update this policy; the date above shows the latest version. Continued use of the site means you accept the updated policy.</p>
<h2>Contact</h2>
<p>Questions? Email <a href="mailto:${email}">${email}</a>.</p>`;
  const terms = `
<h1>Terms of Use</h1><p class="muted">Last updated ${UPDATED}</p>
<p>By using TeamPoolHub or entering a pool hosted on it${teamName ? ` (including pools run by ${esc(teamName)})` : ''}, you agree to these terms and to our <a href="/privacy">Privacy Policy</a>.</p>
<h2>What we provide</h2>
<p>TeamPoolHub provides software that lets organizers run football squares and pick'em pools for fundraising. Each pool is run by its organizer, not by TeamPoolHub. Organizers set prices, payouts and rules, collect payments directly (for example by Venmo or cash) and pay out prizes.</p>
<h2>Organizer responsibilities</h2>
<ul>
<li>Organizers are responsible for complying with all laws that apply to their pools and fundraisers, including any rules about raffles, gaming and charitable fundraising in their location.</li>
<li>Organizers must keep supporter information confidential, use it only for their team's pools and fundraisers, and honor requests to stop contact.</li>
</ul>
<h2>Entering a pool</h2>
<ul>
<li>You must be at least 18 (or the age of majority where you live) and allowed to participate where you are.</li>
<li>A reservation holds your squares or entry; it is confirmed once the organizer records your payment. Unpaid reservations may be released by the organizer.</li>
<li>Entries close at the pool's entry deadline. Numbers are drawn randomly and are final once published.</li>
<li>By entering you agree that the organizer may contact you about your entry and about their future pools and fundraisers.</li>
</ul>
<h2>Scores and results</h2>
<p>Scores come from public sports data feeds and are double-checked automatically, but data can be delayed or wrong. The organizer's decision on results and payouts is final. TeamPoolHub is not responsible for payments, prizes or disputes between organizers and participants.</p>
<h2>Acceptable use</h2>
<p>Don't misuse the service: no attempts to access other people's accounts or data, interfere with the site, or use it for anything unlawful.</p>
<h2>Disclaimer and limitation of liability</h2>
<p>The service is provided "as is" without warranties of any kind. To the fullest extent permitted by law, TeamPoolHub is not liable for indirect or consequential damages, lost prizes or lost funds arising from use of the service.</p>
<h2>Changes</h2>
<p>We may update these terms; the date above shows the latest version. Continued use means you accept them.</p>
<h2>Contact</h2>
<p>Email <a href="mailto:${email}">${email}</a>.</p>`;
  return shell({
    title: `${kind === 'privacy' ? 'Privacy Policy' : 'Terms of Use'} · ${teamName || 'TeamPoolHub'}`,
    branding, bodyClass: 'legal-page',
    content: `<main id="main" class="legal"><a class="back-link" href="/">← Back</a>${kind === 'privacy' ? privacy : terms}
<p class="small muted" style="margin-top:2rem"><a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Use</a></p></main>`,
  });
}

export function errorPage(status, message, branding) {
  return shell({
    title: `${status} · TeamPoolHub`, branding: branding || PLATFORM_BRANDING, bodyClass: 'error-page',
    content: `<main id="main" class="error-wrap"><div class="error-card"><div class="error-code">${status}</div><h1>${esc(message)}</h1><p><a class="btn btn-primary" href="${esc(apexUrl('/'))}">Go to TeamPoolHub</a></p></div></main>`,
  });
}

export function landingPage() {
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
    <div class="mk-cta"><a class="btn btn-primary btn-lg" href="/signup">Create your team site</a><a class="btn btn-ghost btn-lg" href="#how">See how it works</a></div>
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
    <article><i>🧪</i><h3>Demo mode</h3><p>Create a practice pool in demo mode, fill it with fake fans and simulate a whole game in a minute before you go live.</p></article>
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
<footer class="mk-footer"><span>© ${new Date().getFullYear()} TeamPoolHub · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></span><span>Organizers are responsible for following local fundraising and gaming rules.</span></footer>`;
  return shell({
    title: 'TeamPoolHub — Football squares & pick\'em pools for teams and fundraisers',
    description: 'Branded, mobile-first football squares and pick\'em pools with live scoring, Venmo/cash tracking and automatic winners.',
    entry: null, bodyClass: 'landing', content, canonical: apexUrl('/'),
  });
}
