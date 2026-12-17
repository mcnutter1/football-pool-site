import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { config } from '../config.js';
import { randomToken, sha256, safeEqual, unauthorized, forbidden, notFound, nowIso } from './util.js';

const SESSION_COOKIE = `${config.cookiePrefix}_sid`;
const DEVICE_COOKIE = `${config.cookiePrefix}_dev`;
const ARGON_OPTS = { algorithm: 2 /* Argon2id */, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export const hashPassword = (pw) => argonHash(pw, ARGON_OPTS);
export async function verifyPassword(hashStr, pw) {
  try { return await argonVerify(hashStr, pw); } catch { return false; }
}

function cookieOpts(maxAgeMs) {
  return {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs,
    ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
  };
}

export function createSession(db, res, user, req) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expires = new Date(Date.now() + config.sessionDays * 864e5).toISOString();
  db.run('INSERT INTO sessions(id, user_id, csrf_token, ip, user_agent, expires_at) VALUES (?,?,?,?,?,?)',
    sha256(token), user.id, csrf, req.ip || '', String(req.get('user-agent') || '').slice(0, 200), expires);
  db.run('UPDATE users SET last_login_at = ?, failed_logins = 0, locked_until = NULL WHERE id = ?', nowIso(), user.id);
  res.cookie(SESSION_COOKIE, token, cookieOpts(config.sessionDays * 864e5));
  return csrf;
}

export function destroySession(db, req, res) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) db.run('DELETE FROM sessions WHERE id = ?', sha256(token));
  res.clearCookie(SESSION_COOKIE, { ...cookieOpts(0), maxAge: undefined });
}

/** Attaches req.user / req.session when a valid session cookie is present. */
export function sessionMiddleware(db) {
  return (req, res, next) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token && token.length < 100) {
      const row = db.get(`SELECT s.id sid, s.csrf_token, s.expires_at, u.id, u.email, u.name, u.is_platform_admin, u.email_verified_at, u.disabled_at
        FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, sha256(token));
      if (row && row.expires_at > nowIso() && !row.disabled_at) {
        req.session = { id: row.sid, csrf: row.csrf_token };
        req.user = {
          id: row.id, email: row.email, name: row.name, emailVerified: Boolean(row.email_verified_at),
          isPlatformAdmin: Boolean(row.is_platform_admin) || config.platformAdmins.includes(row.email.toLowerCase()),
        };
        // Rolling renewal once the session is half-way through its life.
        const halfLife = Date.now() + (config.sessionDays * 864e5) / 2;
        if (new Date(row.expires_at).getTime() < halfLife) {
          db.run('UPDATE sessions SET expires_at = ? WHERE id = ?', new Date(Date.now() + config.sessionDays * 864e5).toISOString(), row.sid);
          res.cookie(SESSION_COOKIE, token, cookieOpts(config.sessionDays * 864e5));
        }
      } else if (row) {
        db.run('DELETE FROM sessions WHERE id = ?', row.sid);
      }
    }
    next();
  };
}

/** Anonymous long-lived device id so a browser can recognise "my squares". */
export function deviceMiddleware(req, res, next) {
  let id = req.cookies?.[DEVICE_COOKIE];
  if (!id || !/^[A-Za-z0-9_-]{20,64}$/.test(id)) {
    id = randomToken(18);
    res.cookie(DEVICE_COOKIE, id, { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/', maxAge: 2 * 365 * 864e5 });
  }
  req.deviceId = id;
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(unauthorized());
  next();
}

/** CSRF: authenticated mutations must echo the per-session token in a header. */
export function requireCsrf(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.session) return next(unauthorized());
  if (!safeEqual(req.get('x-csrf-token'), req.session.csrf)) return next(forbidden('Security token expired — refresh the page and try again'));
  next();
}

/** Loads tenant by :t param and checks the signed-in user is a member. */
export function requireTenantMember(db, { ownerOnly = false } = {}) {
  return (req, _res, next) => {
    const tenant = db.get('SELECT * FROM tenants WHERE slug = ?', String(req.params.t || '').toLowerCase());
    if (!tenant) return next(notFound('Organization not found'));
    const m = db.get('SELECT role FROM memberships WHERE user_id = ? AND tenant_id = ?', req.user.id, tenant.id);
    if (!m && !req.user.isPlatformAdmin) return next(forbidden('You are not an admin of this organization'));
    if (ownerOnly && m?.role !== 'owner' && !req.user.isPlatformAdmin) return next(forbidden('Only the organization owner can do that'));
    req.tenant = tenant;
    req.role = m?.role || 'platform';
    next();
  };
}
