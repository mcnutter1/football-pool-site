import crypto from 'node:crypto';

export const nowIso = () => new Date().toISOString();
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars => unbiased from bytes
export function makeReference(prefix = '') {
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (const b of bytes) s += REF_ALPHABET[b % 32];
  return `${prefix}${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Cryptographically secure Fisher–Yates shuffle. */
export function secureShuffle(input) {
  const a = [...input];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function slugify(s, max = 40) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

export function parseJson(s, fallback = {}) {
  if (s == null || s === '') return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

/** "Robert McNutt" -> "Robert M." */
export function privacyName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Reserved';
  const first = parts[0].slice(0, 16);
  const last = parts.length > 1 ? `${parts[parts.length - 1][0].toUpperCase()}.` : '';
  return `${first[0].toUpperCase()}${first.slice(1)}${last ? ' ' + last : ''}`;
}

export function money(cents) {
  return `$${(Number(cents || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
}

/** CSV cell with spreadsheet formula-injection protection. */
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const badRequest = (msg, extra) => new HttpError(400, msg, extra);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const conflict = (msg, extra) => new HttpError(409, msg, extra);
export const forbidden = (msg = 'Forbidden') => new HttpError(403, msg);
export const unauthorized = (msg = 'Please sign in') => new HttpError(401, msg);

export const RESERVED_SLUGS = new Set([
  'www', 'api', 'admin', 'app', 'login', 'logout', 'signup', 'register', 'forgot', 'reset', 'verify', 'invite',
  'static', 'media', 'assets', 'mail', 'email', 'smtp', 'ftp', 'help', 'support', 'status', 'docs', 'blog',
  'demo-admin', 'platform', 'account', 'billing', 'about', 'terms', 'privacy', 'contact', 'pricing', 'dashboard',
  'teampoolhub', 'robots.txt', 'favicon.ico', 'health', 'ns1', 'ns2', 'dev', 'staging', 'test', 'sandbox', 'payout',
]);

// ---- Validation helpers (throw 400 with a field-specific message) ----
export const v = {
  str(val, label, { min = 0, max = 200, required = false } = {}) {
    const s = val == null ? '' : String(val).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
    if (required && !s) throw badRequest(`${label} is required`, { field: label });
    if (s && s.length < min) throw badRequest(`${label} must be at least ${min} characters`, { field: label });
    if (s.length > max) throw badRequest(`${label} must be ${max} characters or fewer`, { field: label });
    return s;
  },
  text(val, label, max = 5000) {
    const s = val == null ? '' : String(val).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    if (s.length > max) throw badRequest(`${label} must be ${max} characters or fewer`);
    return s;
  },
  email(val, label = 'Email', required = true) {
    const s = v.str(val, label, { max: 254, required }).toLowerCase();
    if (s && !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(s)) throw badRequest(`${label} looks invalid`, { field: label });
    return s;
  },
  phone(val, label = 'Phone number', required = true) {
    const s = v.str(val, label, { max: 32, required });
    if (!s) return '';
    let d = s.replace(/[^\d+]/g, '');
    const digits = d.replace(/\D/g, '');
    if (digits.length === 10 && !d.startsWith('+')) {
      if (/^[01]/.test(digits) || /^\d{3}[01]/.test(digits)) throw badRequest(`${label} looks invalid`, { field: label });
      return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    }
    if (digits.length === 11 && digits.startsWith('1')) return v.phone(digits.slice(1), label, required);
    if (d.startsWith('+') && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
    throw badRequest(`${label} looks invalid — use a 10-digit number`, { field: label });
  },
  int(val, label, { min = -Infinity, max = Infinity, required = true } = {}) {
    if ((val === undefined || val === null || val === '') && !required) return null;
    const n = Number(val);
    if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${label} must be a whole number${Number.isFinite(min) ? ` from ${min}` : ''}${Number.isFinite(max) ? ` to ${max}` : ''}`);
    return n;
  },
  num(val, label, { min = -Infinity, max = Infinity } = {}) {
    const n = Number(val);
    if (!Number.isFinite(n) || n < min || n > max) throw badRequest(`${label} must be between ${min} and ${max}`);
    return n;
  },
  oneOf(val, label, options) {
    if (!options.includes(val)) throw badRequest(`${label} must be one of: ${options.join(', ')}`);
    return val;
  },
  color(val, label, fallback) {
    if (val == null || val === '') return fallback;
    const s = String(val).trim();
    if (!/^#[0-9a-f]{6}$/i.test(s)) throw badRequest(`${label} must be a hex color like #FF001B`);
    return s.toUpperCase();
  },
  slug(val, label = 'URL name') {
    const s = String(val || '').trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(s)) throw badRequest(`${label} may use lowercase letters, numbers and dashes (2–40 chars)`);
    if (s.length < 2) throw badRequest(`${label} must be at least 2 characters`);
    return s;
  },
  date(val, label, required = false) {
    if (val == null || val === '') {
      if (required) throw badRequest(`${label} is required`);
      return null;
    }
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) throw badRequest(`${label} is not a valid date`);
    return d.toISOString();
  },
  cents(val, label) {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n) || n < 0 || n > 10_000_00) throw badRequest(`${label} must be between $0 and $10,000`);
    return n;
  },
  password(val) {
    const s = String(val || '');
    if (s.length < 8) throw badRequest('Password must be at least 8 characters');
    if (s.length > 200) throw badRequest('Password is too long');
    return s;
  },
};
