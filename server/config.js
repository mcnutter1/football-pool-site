import path from 'node:path';

const env = process.env;
export const ROOT = path.resolve(import.meta.dirname, '..');

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));

export const config = {
  env: env.NODE_ENV || 'development',
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT || 3710),
  host: env.HOST || '127.0.0.1',
  baseDomain: (env.BASE_DOMAIN || 'localhost').toLowerCase(),
  scheme: env.PUBLIC_SCHEME || (env.NODE_ENV === 'production' ? 'https' : 'http'),
  publicPort: env.PUBLIC_PORT || '',
  wildcard: bool(env.WILDCARD_SUBDOMAINS, true),
  cookieDomain: env.COOKIE_DOMAIN || '',
  dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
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
