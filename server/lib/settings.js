// Platform settings (AWS SES email + S3 backups) stored in the DB; server env values act as defaults.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { badRequest } from './util.js';

const env = process.env;
const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

// type: text | secret | bool | int | list
export const SCHEMA = {
  ses: {
    region: { type: 'text', env: () => env.AWS_REGION, label: 'AWS region' },
    access_key_id: { type: 'text', env: () => env.AWS_ACCESS_KEY_ID, label: 'Access key ID' },
    secret_access_key: { type: 'secret', env: () => env.AWS_SECRET_ACCESS_KEY, label: 'Secret access key' },
    from_email: { type: 'text', env: () => env.SES_FROM_EMAIL, label: 'From address' },
    legal_email: { type: 'text', env: () => env.LEGAL_EMAIL || `privacy@${config.baseDomain}`, label: 'Inbox address' },
    inbound_topic_arns: { type: 'list', env: () => env.SES_INBOUND_TOPIC_ARNS, label: 'Inbound SNS topic ARNs' },
    configuration_set: { type: 'text', env: () => env.SES_CONFIGURATION_SET, label: 'Configuration set (delivery events)' },
  },
  s3: {
    region: { type: 'text', env: () => env.S3_REGION || env.AWS_REGION, label: 'AWS region' },
    bucket: { type: 'text', env: () => env.S3_BUCKET, label: 'Bucket' },
    prefix: { type: 'text', env: () => env.S3_PREFIX || 'teampoolhub/', label: 'Key prefix' },
    access_key_id: { type: 'text', env: () => env.S3_ACCESS_KEY_ID, label: 'Access key ID' },
    secret_access_key: { type: 'secret', env: () => env.S3_SECRET_ACCESS_KEY, label: 'Secret access key' },
    schedule_enabled: { type: 'bool', env: () => env.S3_BACKUP_DAILY || '0', label: 'Daily backup' },
    schedule_hour: { type: 'int', env: () => env.S3_BACKUP_HOUR_UTC || '7', label: 'Backup hour (UTC)', min: 0, max: 23 },
  },
};

// AES-256-GCM key kept outside the DB, so DB backups never contain usable secrets.
let keyCache = null;
function secretKey() {
  if (keyCache) return keyCache;
  const file = path.join(config.dataDir, 'settings.key');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  }
  keyCache = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  return keyCache;
}
const encrypt = (plain) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `enc:v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')}`;
};
const decrypt = (stored) => {
  if (!stored?.startsWith('enc:v1:')) return stored;
  try {
    const buf = Buffer.from(stored.slice(7), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  } catch {
    console.error('[settings] could not decrypt a stored secret (settings.key changed?)');
    return '';
  }
};

const parse = (f, raw) => {
  if (f.type === 'bool') return /^(1|true|yes|on)$/i.test(String(raw ?? ''));
  if (f.type === 'int') return Number.parseInt(raw, 10) || 0;
  if (f.type === 'list') return list(raw);
  return String(raw ?? '').trim();
};

/** Effective values (DB overrides env) with where each came from. */
export function effective(db, section) {
  const rows = new Map(db.all('SELECT key, value, updated_at, updated_by FROM platform_settings WHERE key LIKE ?', `${section}.%`).map((r) => [r.key.slice(section.length + 1), r]));
  const out = {};
  const source = {};
  for (const [k, f] of Object.entries(SCHEMA[section])) {
    const row = rows.get(k);
    const raw = row ? (f.type === 'secret' ? decrypt(row.value) : row.value) : f.env?.();
    out[k] = parse(f, raw);
    source[k] = row ? 'saved' : raw ? 'env' : 'unset';
  }
  return { values: out, source, updatedAt: [...rows.values()].map((r) => r.updated_at).sort().pop() || null };
}

const mask = (v) => (v ? `••••${v.slice(-4)}` : '');

/** Safe-to-display view: secrets are masked, access key IDs partly masked. */
export function publicView(db, section) {
  const { values, source, updatedAt } = effective(db, section);
  const fields = {};
  for (const [k, f] of Object.entries(SCHEMA[section])) {
    const v = values[k];
    fields[k] = { label: f.label, type: f.type, source: source[k], value: f.type === 'secret' ? '' : k === 'access_key_id' ? (v ? `${v.slice(0, 4)}…${v.slice(-4)}` : '') : v, isSet: Boolean(f.type === 'list' ? v.length : v), hint: f.type === 'secret' ? mask(v) : undefined };
  }
  return { fields, updatedAt };
}

/** Saves submitted fields. Blank secrets/access keys keep the current value unless clear: [field] is sent. */
export function save(db, section, body, actor) {
  const schema = SCHEMA[section];
  if (!schema) throw badRequest('Unknown settings section');
  const clear = new Set(Array.isArray(body.clear) ? body.clear : []);
  const now = new Date().toISOString();
  const changed = [];
  db.tx(() => {
    for (const [k, f] of Object.entries(schema)) {
      const key = `${section}.${k}`;
      if (clear.has(k)) { db.run('DELETE FROM platform_settings WHERE key = ?', key); changed.push(k); continue; }
      if (!(k in body)) continue;
      let v = body[k];
      if ((f.type === 'secret' || k === 'access_key_id') && (v == null || String(v).trim() === '' || String(v).includes('…'))) continue;
      if (f.type === 'bool') v = v ? '1' : '0';
      else if (f.type === 'int') {
        const n = Number.parseInt(v, 10);
        if (!Number.isFinite(n) || n < (f.min ?? -Infinity) || n > (f.max ?? Infinity)) throw badRequest(`${f.label} must be ${f.min}–${f.max}`);
        v = String(n);
      } else if (f.type === 'list') v = list(Array.isArray(v) ? v.join(',') : v).join(',');
      else v = String(v ?? '').trim().slice(0, 500);
      if (k === 'region' && v && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(v)) throw badRequest('Region looks wrong — e.g. us-east-1');
      if (k === 'access_key_id' && !/^[A-Z0-9]{16,128}$/.test(v)) throw badRequest('Access key ID looks wrong — it starts with AKIA…');
      if (k === 'bucket' && v && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(v)) throw badRequest('Bucket name looks wrong');
      if (k === 'prefix' && v && !/^[\w\-./]*$/.test(v)) throw badRequest('Prefix may only contain letters, numbers, - _ . /');
      if (k === 'configuration_set' && v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw badRequest('Configuration set name may only contain letters, numbers, - and _');
      // A pasted subscription ARN (topic ARN + ":<uuid>") is reduced to its topic ARN.
      if (k === 'inbound_topic_arns') v = [...new Set(list(v).map((a) => a.replace(/:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '')))].join(',');
      if (k === 'inbound_topic_arns' && list(v).some((a) => !/^arn:aws:sns:[a-z0-9-]+:\d{12}:[\w-]+$/.test(a))) throw badRequest('Topic ARN looks wrong — use the topic ARN, e.g. arn:aws:sns:us-east-1:123456789012:my-topic');
      db.run(`INSERT INTO platform_settings(key, value, updated_at, updated_by) VALUES (?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`, key, f.type === 'secret' ? encrypt(v) : v, now, actor);
      changed.push(k);
    }
  });
  applySettings(db);
  return changed;
}

const listeners = new Set();
export const onSettingsChange = (fn) => listeners.add(fn);

/** Pushes effective settings into the runtime config used by the mailer, inbox and backups. */
export function applySettings(db) {
  const ses = effective(db, 'ses').values;
  config.ses.region = ses.region;
  config.ses.from = ses.from_email;
  config.ses.configurationSet = ses.configuration_set || '';
  config.ses.credentials = ses.access_key_id && ses.secret_access_key ? { accessKeyId: ses.access_key_id, secretAccessKey: ses.secret_access_key } : undefined;
  config.legalEmail = ses.legal_email || `privacy@${config.baseDomain}`;
  config.inboundTopicArns = ses.inbound_topic_arns;
  const s3 = effective(db, 's3').values;
  config.s3 = {
    ...s3,
    credentials: s3.access_key_id && s3.secret_access_key ? { accessKeyId: s3.access_key_id, secretAccessKey: s3.secret_access_key } : undefined,
    enabled: Boolean(s3.region && s3.bucket),
  };
  for (const fn of listeners) fn();
}
