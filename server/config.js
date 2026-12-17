import path from 'node:path';

const env = process.env;
export const ROOT = path.resolve(import.meta.dirname, '..');

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
// Sandbox = an isolated demo/test instance: its own process, port, data dir, DB and cookies.
const SANDBOX = bool(env.SANDBOX_MODE, false);

export const config = {
  env: env.NODE_ENV || 'development',
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT || (SANDBOX ? 3711 : 3710)),
  host: env.HOST || '127.0.0.1',
  baseDomain: (env.BASE_DOMAIN || 'localhost').toLowerCase(),
  scheme: env.PUBLIC_SCHEME || (env.NODE_ENV === 'production' ? 'https' : 'http'),
  // Local sandbox links need the port; deployed sandboxes sit behind Apache on 443.
  publicPort: env.PUBLIC_PORT || (SANDBOX && env.NODE_ENV !== 'production' ? String(env.PORT || 3711) : ''),
  // Deployed sandboxes mirror prod (<team>.sandbox.<domain>); local sandboxes default to path URLs.
  wildcard: bool(env.WILDCARD_SUBDOMAINS, !SANDBOX),
  // A sandbox may only scope cookies to its own domain, never the core's parent domain.
  cookieDomain: !SANDBOX || (env.COOKIE_DOMAIN || '').endsWith(`.${(env.BASE_DOMAIN || '').toLowerCase()}`) ? env.COOKIE_DOMAIN || '' : '',
  cookiePrefix: SANDBOX ? 'tphsb' : 'tph',
  dataDir: path.resolve(ROOT, env.DATA_DIR || (SANDBOX ? 'data-sandbox' : 'data')),
  sessionDays: 30,
  platformAdmins: (env.PLATFORM_ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  requireEmailVerification: bool(env.REQUIRE_EMAIL_VERIFICATION, false),
  certAutomation: bool(env.CERT_AUTOMATION, false),
  ses: {
    region: env.AWS_REGION || '',
    from: env.SES_FROM_EMAIL || '',
    get enabled() { return Boolean(this.region && this.from); },
  },
  livePollMs: Math.max(10, Number(env.LIVE_POLL_SECONDS || 20)) * 1000,
  enablePoller: !bool(env.DISABLE_POLLER, false) && env.NODE_ENV !== 'test',
  version: env.APP_VERSION || String(Date.now()),
  inboundTopicArns: (env.SES_INBOUND_TOPIC_ARNS || '').split(',').map((s) => s.trim()).filter(Boolean),
  legalEmail: env.LEGAL_EMAIL || `privacy@${(env.BASE_DOMAIN || 'localhost').toLowerCase()}`,
  sandbox: {
    enabled: SANDBOX,
    // Core: where the sandbox lives (enables the "Open sandbox" button). Both sides share ssoSecret.
    url: (env.SANDBOX_URL || '').replace(/\/+$/, ''),
    ssoSecret: env.SANDBOX_SSO_SECRET || '',
    // Bearer token for scripts/feedback.js to pull tester feedback over HTTPS.
    feedbackToken: env.SANDBOX_FEEDBACK_TOKEN || '',
  },
};

const portSuffix = () => (config.publicPort && !['80', '443'].includes(String(config.publicPort)) ? `:${config.publicPort}` : '');

export function apexUrl(p = '/') {
  return `${config.scheme}://${config.baseDomain}${portSuffix()}${p}`;
}

/** Public URL for a tenant page. Uses subdomains when wildcard DNS/TLS is enabled, else /<slug> paths. */
export function tenantUrl(slug, p = '/') {
  if (config.wildcard) return `${config.scheme}://${slug}.${config.baseDomain}${portSuffix()}${p}`;
  return `${config.scheme}://${config.baseDomain}${portSuffix()}/${slug}${p === '/' ? '' : p}`;
}
