// Bridge to the root-run cert-sync job: the app queues a request file per team subdomain,
// and cert-sync drops a "ready" marker once HTTPS for that host is live.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const dir = (name) => path.join(config.dataDir, name);
const valid = (slug) => /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug);

export function siteReady(slug) {
  return !config.certAutomation || fs.existsSync(path.join(dir('cert-ready'), slug));
}

export function requestCert(slug) {
  if (!config.certAutomation || !valid(slug) || siteReady(slug)) return;
  try {
    fs.mkdirSync(dir('cert-requests'), { recursive: true });
    fs.writeFileSync(path.join(dir('cert-requests'), slug), new Date().toISOString());
  } catch (err) {
    console.error('[certs] could not queue request for', slug, err.message);
  }
}

export function requestAllCerts(db) {
  for (const { slug } of db.all("SELECT slug FROM tenants WHERE status = 'active'")) requestCert(slug);
}
