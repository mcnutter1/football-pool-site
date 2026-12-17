// Sandbox-only API (mounted only when SANDBOX_MODE=1). Platform admins drive the sandbox; any signed-in tester can leave feedback.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { requireAuth, requireCsrf } from '../lib/auth.js';
import { getContestById } from '../lib/contests.js';
import {
  contestAction, createFeedback, createScenario, feedbackMarkdown, getEmail, listEmails, listFeedback, resetSandbox, sandboxStatus, seedSandbox, updateFeedback,
} from '../lib/sandbox.js';
import { badRequest, forbidden, notFound, safeEqual } from '../lib/util.js';

/** scripts/feedback.js authenticates with a bearer token instead of a cookie (so no CSRF applies). */
function hasFeedbackToken(req) {
  const token = config.sandbox.feedbackToken;
  const h = String(req.get('authorization') || '');
  return token.length >= 24 && h.startsWith('Bearer ') && safeEqual(h.slice(7), token);
}

export function sandboxRoutes(db) {
  const r = express.Router();
  const platformAdmin = (req, _res, next) => next(req.user?.isPlatformAdmin ? undefined : forbidden('Sandbox controls are for platform admins'));
  const admin = [requireAuth, requireCsrf, platformAdmin];
  const adminOrToken = (req, res, next) => {
    if (hasFeedbackToken(req)) return next();
    requireAuth(req, res, (e1) => (e1 ? next(e1) : requireCsrf(req, res, (e2) => (e2 ? next(e2) : platformAdmin(req, res, next)))));
  };
  const feedbackLimiter = rateLimit({
    windowMs: 10 * 60_000, limit: 40, skip: () => config.isTest, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'That is a lot of feedback — please wait a few minutes.' },
  });

  // ---------- Feedback ----------
  r.post('/feedback', requireAuth, requireCsrf, feedbackLimiter, (req, res) => {
    res.status(201).json({ id: createFeedback(db, req.user, req.body || {}) });
  });
  r.get('/feedback', adminOrToken, (req, res) => {
    res.json({ feedback: listFeedback(db, { status: String(req.query.status || 'open'), limit: req.query.limit }) });
  });
  r.get('/feedback.md', adminOrToken, (req, res) => {
    const status = String(req.query.status || 'open');
    res.set({ 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' }).send(feedbackMarkdown(listFeedback(db, { status }), { status }));
  });
  r.patch('/feedback/:id', adminOrToken, (req, res) => {
    res.json({ feedback: updateFeedback(db, Number(req.params.id), req.body || {}) });
  });

  // ---------- Console ----------
  // Team owners/admins can test their own team; platform admins can do everything.
  const signedIn = [requireAuth, requireCsrf];
  const memberOf = (req, tenantId) => req.user.isPlatformAdmin || Boolean(db.get('SELECT 1 FROM memberships WHERE user_id = ? AND tenant_id = ?', req.user.id, tenantId));
  const teamScope = (req) => {
    const slug = String(req.query.tenant || req.body?.tenant || '').toLowerCase() || null;
    if (req.user.isPlatformAdmin) return slug;
    const t = slug && db.get('SELECT id FROM tenants WHERE slug = ?', slug);
    if (!t || !memberOf(req, t.id)) throw forbidden('Sandbox tools are limited to your own team');
    return slug;
  };

  r.get('/status', ...signedIn, (req, res) => res.json(sandboxStatus(db, { tenant: teamScope(req) })));

  r.post('/reset', ...admin, (req, res) => {
    if (req.body?.confirm !== true) throw badRequest('Confirm the reset');
    const out = resetSandbox(db);
    if (req.body?.reseed !== false) seedSandbox(db, req.user);
    res.json({ ok: true, ...out, ...sandboxStatus(db) });
  });

  r.post('/seed', ...signedIn, (req, res) => {
    const tenant = teamScope(req);
    seedSandbox(db, req.user, tenant);
    res.status(201).json(sandboxStatus(db, { tenant }));
  });

  r.post('/scenario', ...signedIn, (req, res) => {
    const tenant = teamScope(req);
    const c = createScenario(db, req.user, { ...(req.body || {}), tenant });
    res.status(201).json({ id: c.id, ...sandboxStatus(db, { tenant }) });
  });

  r.post('/contests/:id', ...signedIn, (req, res) => {
    const c = getContestById(db, Number(req.params.id));
    if (!c || !memberOf(req, c.tenant_id)) throw notFound('Pool not found');
    contestAction(db, c, req.body || {}, req.user.email);
    const tenant = req.user.isPlatformAdmin ? null : db.get('SELECT slug FROM tenants WHERE id = ?', c.tenant_id).slug;
    res.json(sandboxStatus(db, { tenant }));
  });

  // ---------- Real email delivery (opt-in per account) ----------
  r.get('/mail', ...admin, (_req, res) => {
    res.json({
      sesEnabled: config.ses.enabled, from: config.ses.from || '',
      users: db.all('SELECT id, name, email, sandbox_mail FROM users WHERE disabled_at IS NULL ORDER BY sandbox_mail DESC, email').map((u) => ({ id: u.id, name: u.name, email: u.email, on: Boolean(u.sandbox_mail) })),
    });
  });
  r.patch('/mail/:uid', ...admin, (req, res) => {
    const u = db.get('SELECT id, email FROM users WHERE id = ?', Number(req.params.uid));
    if (!u) throw notFound('Account not found');
    db.run('UPDATE users SET sandbox_mail = ? WHERE id = ?', req.body?.on ? 1 : 0, u.id);
    res.json({ ok: true });
  });

  // ---------- Captured email ----------
  r.get('/emails', ...signedIn, (req, res) => {
    const slug = teamScope(req);
    res.json({ emails: listEmails(db, slug ? db.get('SELECT id FROM tenants WHERE slug = ?', slug)?.id ?? -1 : null) });
  });
  r.get('/emails/:id', ...signedIn, (req, res) => {
    const m = getEmail(db, Number(req.params.id));
    if (!req.user.isPlatformAdmin && !(m.tenant_id && memberOf(req, m.tenant_id))) throw notFound('Email not found');
    res.json({ email: m });
  });

  return r;
}
