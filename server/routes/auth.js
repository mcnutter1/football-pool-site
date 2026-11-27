import express from 'express';
import rateLimit from 'express-rate-limit';
import { apexUrl, config, tenantUrl } from '../config.js';
import { createSession, destroySession, hashPassword, requireAuth, requireCsrf, verifyPassword } from '../lib/auth.js';
import { sendMail } from '../lib/mailer.js';
import { DEFAULT_BRANDING } from '../lib/tenants.js';
import { requestCert, siteReady } from '../lib/certs.js';
import { badRequest, conflict, nowIso, randomToken, RESERVED_SLUGS, sha256, unauthorized, v, HttpError } from '../lib/util.js';

let dummyHash = null;

export function userTenants(db, user) {
  const rows = user.isPlatformAdmin
    ? db.all(`SELECT t.slug, t.name, COALESCE(m.role, 'platform') role FROM tenants t LEFT JOIN memberships m ON m.tenant_id = t.id AND m.user_id = ? ORDER BY m.role IS NULL, t.name`, user.id)
    : db.all('SELECT t.slug, t.name, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name', user.id);
  return rows.map((t) => ({ ...t, adminUrl: tenantUrl(t.slug, '/admin'), publicUrl: tenantUrl(t.slug, '/') }));
}

export function issueToken(db, { purpose, userId = null, tenantId = null, email = null, role = null, hours = 24 }) {
  const token = randomToken(32);
  db.run('INSERT INTO auth_tokens(token_hash, purpose, user_id, tenant_id, email, role, expires_at) VALUES (?,?,?,?,?,?,?)',
    sha256(token), purpose, userId, tenantId, email, role, new Date(Date.now() + hours * 3600e3).toISOString());
  return token;
}

export function consumeToken(db, token, purpose) {
  const row = db.get('SELECT * FROM auth_tokens WHERE token_hash = ? AND purpose = ?', sha256(String(token || '')), purpose);
  if (!row || row.used_at || row.expires_at < nowIso()) throw badRequest('This link is invalid or has expired');
  db.run('UPDATE auth_tokens SET used_at = ? WHERE id = ?', nowIso(), row.id);
  return row;
}

export async function sendVerification(db, user) {
  const token = issueToken(db, { purpose: 'verify_email', userId: user.id, hours: 72 });
  await sendMail(db, {
    to: user.email,
    subject: 'Confirm your TeamPoolHub email',
    text: `Hi ${user.name},\n\nConfirm your email to finish setting up TeamPoolHub:\n${apexUrl(`/verify?token=${token}`)}\n\nThis link expires in 3 days.`,
  });
}

export async function sendInvite(db, { email, tenant, role, inviter }) {
  const token = issueToken(db, { purpose: 'invite', tenantId: tenant.id, email, role, hours: 24 * 7 });
  await sendMail(db, {
    to: email,
    subject: `${inviter} invited you to manage ${tenant.name} on TeamPoolHub`,
    text: `${inviter} added you as an admin for ${tenant.name}.\n\nAccept the invite and set your password:\n${apexUrl(`/invite?token=${token}`)}\n\nThis link expires in 7 days.`,
  });
  return token;
}

export function createTenant(db, { slug, name, tagline = '', ownerId, branding = {} }) {
  slug = v.slug(slug, 'Site address');
  if (RESERVED_SLUGS.has(slug)) throw badRequest('That site address is reserved — try another');
  if (db.get('SELECT 1 FROM tenants WHERE slug = ?', slug)) throw conflict('That site address is taken — try another');
  const t = db.run('INSERT INTO tenants(slug, name, tagline, branding) VALUES (?,?,?,?)', slug, name, tagline, JSON.stringify({ ...DEFAULT_BRANDING, ...branding }));
  if (ownerId) db.run("INSERT INTO memberships(user_id, tenant_id, role) VALUES (?,?,'owner')", ownerId, t.id);
  requestCert(slug);
  return db.get('SELECT * FROM tenants WHERE id = ?', t.id);
}

export function authRoutes(db) {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, skip: () => config.isTest, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts — please wait a few minutes.' } });

  const meBody = (req, csrf) => ({
    user: req.user ? { id: req.user.id, email: req.user.email, name: req.user.name, emailVerified: req.user.emailVerified, isPlatformAdmin: req.user.isPlatformAdmin } : null,
    csrf: csrf || req.session?.csrf || null,
    tenants: req.user ? userTenants(db, req.user) : [],
    emailEnabled: config.ses.enabled,
  });

  r.get('/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(meBody(req));
  });

  r.get('/slug-available', (req, res) => {
    const s = String(req.query.slug || '').toLowerCase();
    let ok = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/.test(s) && !RESERVED_SLUGS.has(s);
    if (ok) ok = !db.get('SELECT 1 FROM tenants WHERE slug = ?', s);
    res.json({ slug: s, available: ok });
  });

  r.get('/site-ready', (req, res) => {
    const s = String(req.query.slug || '').toLowerCase();
    if (!db.get('SELECT 1 FROM tenants WHERE slug = ?', s)) return res.json({ ready: false });
    requestCert(s);
    res.set('Cache-Control', 'no-store').json({ ready: siteReady(s), url: tenantUrl(s, '/') });
  });

  r.post('/signup', limiter, async (req, res) => {
    const b = req.body || {};
    const name = v.str(b.name, 'Your name', { min: 2, max: 80, required: true });
    const email = v.email(b.email);
    const password = v.password(b.password);
    const orgName = v.str(b.orgName, 'Team or organization name', { min: 2, max: 80, required: true });
    const tagline = v.str(b.tagline, 'Tagline', { max: 80 });
    if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw conflict('An account with this email already exists — sign in instead');
    const hash = await hashPassword(password);
    const { user, tenant } = db.tx(() => {
      const u = db.run('INSERT INTO users(email, name, password_hash) VALUES (?,?,?)', email, name, hash);
      const t = createTenant(db, { slug: b.slug, name: orgName, tagline, ownerId: u.id });
      db.run("INSERT INTO audit_log(tenant_id, actor, action) VALUES (?, ?, 'tenant_created')", t.id, email);
      return { user: db.get('SELECT * FROM users WHERE id = ?', u.id), tenant: t };
    });
    if (config.requireEmailVerification) {
      await sendVerification(db, user);
      return res.status(201).json({ verify: true, email: user.email, slug: tenant.slug });
    }
    sendVerification(db, user).catch(() => {});
    const csrf = createSession(db, res, user, req);
    req.user = { ...user, isPlatformAdmin: config.platformAdmins.includes(email) };
    res.status(201).json({ ...meBody(req, csrf), slug: tenant.slug, redirect: tenantUrl(tenant.slug, '/admin?welcome=1') });
  });

  r.post('/login', limiter, async (req, res) => {
    const email = v.email(req.body?.email);
    const password = String(req.body?.password || '');
    const user = db.get('SELECT * FROM users WHERE email = ?', email);
    if (user?.locked_until && user.locked_until > nowIso()) throw new HttpError(429, 'Too many failed sign-ins. Try again in 15 minutes or reset your password.');
    dummyHash ??= await hashPassword(randomToken(12));
    const ok = await verifyPassword(user ? user.password_hash : dummyHash, password);
    if (!user || !ok) {
      if (user) {
        const fails = user.failed_logins + 1;
        db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', fails, fails >= 10 ? new Date(Date.now() + 15 * 60e3).toISOString() : null, user.id);
      }
      throw unauthorized('Email or password is incorrect');
    }
    if (user.disabled_at) throw new HttpError(403, 'This account has been disabled. Contact support if you think this is a mistake.');
    if (config.requireEmailVerification && !user.email_verified_at) {
      sendVerification(db, user).catch(() => {});
      throw new HttpError(403, 'Please confirm your email first — we just sent you a new confirmation link.', { unverified: true });
    }
    const csrf = createSession(db, res, user, req);
    req.user = { id: user.id, email: user.email, name: user.name, emailVerified: Boolean(user.email_verified_at), isPlatformAdmin: Boolean(user.is_platform_admin) || config.platformAdmins.includes(user.email.toLowerCase()) };
    res.json(meBody(req, csrf));
  });

  r.post('/logout', (req, res) => {
    destroySession(db, req, res);
    res.json({ ok: true });
  });

  r.post('/forgot', limiter, async (req, res) => {
    const email = v.email(req.body?.email);
    const user = db.get('SELECT * FROM users WHERE email = ?', email);
    if (user) {
      const token = issueToken(db, { purpose: 'reset_password', userId: user.id, hours: 1 });
      await sendMail(db, {
        to: user.email,
        subject: 'Reset your TeamPoolHub password',
        text: `Hi ${user.name},\n\nReset your password here (expires in 1 hour):\n${apexUrl(`/reset?token=${token}`)}\n\nIf you didn't ask for this, you can ignore this email.`,
      });
    }
    res.json({ ok: true, message: 'If that email has an account, a reset link is on its way.' });
  });

  r.post('/reset', limiter, async (req, res) => {
    const password = v.password(req.body?.password);
    const hash = await hashPassword(password);
    const row = db.tx(() => {
      const t = consumeToken(db, req.body?.token, 'reset_password');
      db.run('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', hash, nowIso(), t.user_id);
      db.run('DELETE FROM sessions WHERE user_id = ?', t.user_id);
      return t;
    });
    const user = db.get('SELECT * FROM users WHERE id = ?', row.user_id);
    const csrf = createSession(db, res, user, req);
    req.user = { ...user, isPlatformAdmin: Boolean(user.is_platform_admin) };
    res.json(meBody(req, csrf));
  });

  r.post('/verify', limiter, (req, res) => {
    const userId = db.tx(() => {
      const t = consumeToken(db, req.body?.token, 'verify_email');
      db.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', nowIso(), t.user_id);
      return t.user_id;
    });
    // Confirming the email proves ownership, so sign the user straight in.
    const user = db.get('SELECT * FROM users WHERE id = ?', userId);
    const csrf = createSession(db, res, user, req);
    req.user = { id: user.id, email: user.email, name: user.name, emailVerified: true, isPlatformAdmin: Boolean(user.is_platform_admin) || config.platformAdmins.includes(user.email.toLowerCase()) };
    const first = db.get('SELECT t.slug FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY m.created_at LIMIT 1', user.id);
    res.json({ ...meBody(req, csrf), slug: first?.slug || null, redirect: first ? tenantUrl(first.slug, '/admin?welcome=1') : null });
  });

  r.post('/resend-confirmation', limiter, async (req, res) => {
    const email = v.email(req.body?.email);
    const user = db.get('SELECT * FROM users WHERE email = ?', email);
    if (user && !user.email_verified_at) await sendVerification(db, user);
    res.json({ ok: true, message: 'If that account still needs confirming, a new link is on its way.' });
  });

  r.get('/invite', (req, res) => {
    const row = db.get(`SELECT a.email, a.role, a.expires_at, a.used_at, t.name tenant_name, t.slug FROM auth_tokens a JOIN tenants t ON t.id = a.tenant_id
      WHERE a.token_hash = ? AND a.purpose = 'invite'`, sha256(String(req.query.token || '')));
    if (!row || row.used_at || row.expires_at < nowIso()) throw badRequest('This invite is invalid or has expired');
    const exists = Boolean(db.get('SELECT 1 FROM users WHERE email = ?', row.email));
    res.json({ email: row.email, tenantName: row.tenant_name, slug: row.slug, hasAccount: exists });
  });

  r.post('/invite/accept', limiter, async (req, res) => {
    const b = req.body || {};
    const peek = db.get("SELECT * FROM auth_tokens WHERE token_hash = ? AND purpose = 'invite'", sha256(String(b.token || '')));
    if (!peek) throw badRequest('This invite is invalid or has expired');
    let user = db.get('SELECT * FROM users WHERE email = ?', peek.email);
    let hash = null;
    if (!user) {
      v.str(b.name, 'Your name', { min: 2, max: 80, required: true });
      hash = await hashPassword(v.password(b.password));
    } else if (!(await verifyPassword(user.password_hash, String(b.password || '')))) {
      throw unauthorized('Enter your existing TeamPoolHub password to accept');
    }
    const tenant = db.tx(() => {
      const t = consumeToken(db, b.token, 'invite');
      if (!user) {
        const u = db.run('INSERT INTO users(email, name, password_hash, email_verified_at) VALUES (?,?,?,?)', t.email, v.str(b.name, 'Your name', { max: 80 }), hash, nowIso());
        user = db.get('SELECT * FROM users WHERE id = ?', u.id);
      }
      db.run('INSERT OR IGNORE INTO memberships(user_id, tenant_id, role) VALUES (?,?,?)', user.id, t.tenant_id, t.role || 'admin');
      db.run("INSERT INTO audit_log(tenant_id, actor, action) VALUES (?, ?, 'invite_accepted')", t.tenant_id, user.email);
      return db.get('SELECT slug FROM tenants WHERE id = ?', t.tenant_id);
    });
    const csrf = createSession(db, res, user, req);
    req.user = { ...user, isPlatformAdmin: Boolean(user.is_platform_admin) };
    res.json({ ...meBody(req, csrf), redirect: tenantUrl(tenant.slug, '/admin') });
  });

  r.use(requireAuth, requireCsrf);

  r.post('/resend-verification', async (req, res) => {
    const user = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!user.email_verified_at) await sendVerification(db, user);
    res.json({ ok: true });
  });

  r.post('/password', async (req, res) => {
    const user = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!(await verifyPassword(user.password_hash, String(req.body?.current || '')))) throw badRequest('Current password is incorrect');
    const hash = await hashPassword(v.password(req.body?.next));
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, user.id);
    db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', user.id, req.session.id);
    res.json({ ok: true });
  });

  r.patch('/profile', (req, res) => {
    const name = v.str(req.body?.name, 'Name', { min: 2, max: 80, required: true });
    const email = v.email(req.body?.email);
    const other = db.get('SELECT id FROM users WHERE email = ? AND id != ?', email, req.user.id);
    if (other) throw conflict('That email is used by another account');
    const changedEmail = email.toLowerCase() !== req.user.email.toLowerCase();
    db.run(`UPDATE users SET name = ?, email = ?${changedEmail ? ', email_verified_at = NULL' : ''} WHERE id = ?`, name, email, req.user.id);
    if (changedEmail) sendVerification(db, db.get('SELECT * FROM users WHERE id = ?', req.user.id)).catch(() => {});
    res.json({ ok: true });
  });

  r.post('/tenants', (req, res) => {
    const name = v.str(req.body?.name, 'Organization name', { min: 2, max: 80, required: true });
    const t = db.tx(() => createTenant(db, { slug: req.body?.slug, name, tagline: v.str(req.body?.tagline, 'Tagline', { max: 80 }), ownerId: req.user.id }));
    res.status(201).json({ slug: t.slug, adminUrl: tenantUrl(t.slug, '/admin') });
  });

  return r;
}
