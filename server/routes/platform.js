// Platform administration (super admins): every team, account, contributor and the shared inbox.
import express from 'express';
import { apexUrl, config, tenantUrl } from '../config.js';
import { requireAuth, requireCsrf } from '../lib/auth.js';
import { audit } from '../lib/contests.js';
import { contributorsFor } from '../lib/contributors.js';
import { sendMail } from '../lib/mailer.js';
import { publicView, save as saveSettings } from '../lib/settings.js';
import { downloadBackup, runBackup, testS3 } from '../lib/backup.js';
import { signSso } from '../lib/sandbox.js';
import { badRequest, conflict, forbidden, notFound, nowIso, v } from '../lib/util.js';
import { issueToken } from './auth.js';

const isPlatformAdminRow = (u) => Boolean(u.is_platform_admin) || config.platformAdmins.includes(u.email.toLowerCase());

export function platformRoutes(db) {
  const r = express.Router();
  r.use(requireAuth, requireCsrf, (req, _res, next) => next(req.user.isPlatformAdmin ? undefined : forbidden()));
  const actor = (req) => `platform:${req.user.email}`;
  const coreOnly = (_req, _res, next) => next(config.sandbox.enabled ? conflict('Not available in the sandbox') : undefined);
  // The sandbox may have its own SES settings (for opted-in real email); S3 backups stay core-only.
  const coreOnlyExceptSes = (req, res, next) => (req.params.section === 'ses' ? next() : coreOnly(req, res, next));

  // ---------- Sandbox hand-off ----------
  r.post('/sandbox/launch', (req, res) => {
    if (config.sandbox.enabled) return res.json({ url: '/sandbox' });
    if (!config.sandbox.url) throw conflict('No sandbox is configured (set SANDBOX_URL and SANDBOX_SSO_SECRET)');
    const token = signSso({ email: req.user.email, name: req.user.name });
    audit(db, { actor: actor(req), action: 'sandbox_launched', ip: req.ip });
    res.json({ url: `${config.sandbox.url}/sandbox/sso?t=${encodeURIComponent(token)}` });
  });

  // ---------- Overview ----------
  r.get('/overview', (_req, res) => {
    const one = (sql, ...a) => db.get(sql, ...a);
    res.json({
      tenants: one("SELECT COUNT(*) n, SUM(status = 'suspended') suspended FROM tenants"),
      users: one('SELECT COUNT(*) n, SUM(disabled_at IS NOT NULL) disabled, SUM(is_platform_admin) admins FROM users'),
      pools: one("SELECT COUNT(*) n, SUM(status = 'open') open, SUM(status = 'final') final FROM contests WHERE is_demo = 0"),
      money: one(`SELECT COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN amount_cents END), 0) paid, COALESCE(SUM(CASE WHEN payment_status = 'unpaid' THEN amount_cents END), 0) unpaid
        FROM (SELECT r.amount_cents, r.payment_status FROM reservations r JOIN contests c ON c.id = r.contest_id WHERE r.released_at IS NULL AND c.is_demo = 0
              UNION ALL SELECT e.amount_cents, e.payment_status FROM pickem_entries e JOIN contests c ON c.id = e.contest_id WHERE e.released_at IS NULL AND c.is_demo = 0)`),
      inbox: one('SELECT COUNT(*) n, SUM(read_at IS NULL) unread FROM inbound_emails WHERE archived_at IS NULL'),
      inboundAddress: config.legalEmail,
      sandbox: config.sandbox.enabled ? 'self' : config.sandbox.url ? 'available' : null,
    });
  });

  // ---------- Teams ----------
  r.get('/tenants', (_req, res) => {
    res.json({
      tenants: db.all(`SELECT t.id, t.slug, t.name, t.tagline, t.status, t.created_at,
        (SELECT COUNT(*) FROM contests c WHERE c.tenant_id = t.id AND c.is_demo = 0) contests,
        (SELECT COUNT(*) FROM contests c WHERE c.tenant_id = t.id AND c.status = 'open' AND c.is_demo = 0) open_contests,
        (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id) members,
        (SELECT GROUP_CONCAT(u.email, ', ') FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id AND m.role = 'owner') owners,
        (SELECT COALESCE(SUM(r.amount_cents), 0) FROM reservations r JOIN contests c ON c.id = r.contest_id WHERE c.tenant_id = t.id AND c.is_demo = 0 AND r.released_at IS NULL AND r.payment_status = 'paid')
          + (SELECT COALESCE(SUM(e.amount_cents), 0) FROM pickem_entries e JOIN contests c ON c.id = e.contest_id WHERE c.tenant_id = t.id AND c.is_demo = 0 AND e.released_at IS NULL AND e.payment_status = 'paid') collected_cents
        FROM tenants t ORDER BY t.created_at DESC`).map((t) => ({ ...t, adminUrl: tenantUrl(t.slug, '/admin'), publicUrl: tenantUrl(t.slug, '/') })),
    });
  });

  r.get('/tenants/:id', (req, res) => {
    const t = db.get('SELECT id, slug, name, tagline, status, created_at FROM tenants WHERE id = ?', Number(req.params.id));
    if (!t) throw notFound('Team not found');
    res.json({
      tenant: { ...t, adminUrl: tenantUrl(t.slug, '/admin'), publicUrl: tenantUrl(t.slug, '/') },
      members: db.all(`SELECT u.id, u.name, u.email, m.role, u.last_login_at, u.disabled_at FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.tenant_id = ? ORDER BY m.role DESC, u.name`, t.id),
      contests: db.all("SELECT id, slug, title, type, status, is_demo, created_at FROM contests WHERE tenant_id = ? ORDER BY created_at DESC", t.id)
        .map((c) => ({ ...c, url: tenantUrl(t.slug, `/${c.slug}`), adminUrl: tenantUrl(t.slug, `/admin/contests/${c.id}`) })),
      contributors: contributorsFor(db, t.id),
      log: db.all('SELECT actor, action, target, created_at FROM audit_log WHERE tenant_id = ? ORDER BY id DESC LIMIT 50', t.id),
    });
  });

  r.patch('/tenants/:id', (req, res) => {
    const t = db.get('SELECT * FROM tenants WHERE id = ?', Number(req.params.id));
    if (!t) throw notFound('Team not found');
    const b = req.body || {};
    const next = {
      name: b.name !== undefined ? v.str(b.name, 'Team name', { min: 2, max: 80, required: true }) : t.name,
      tagline: b.tagline !== undefined ? v.str(b.tagline, 'Tagline', { max: 80 }) : t.tagline,
      status: b.status !== undefined ? v.oneOf(b.status, 'Status', ['active', 'suspended']) : t.status,
    };
    db.run('UPDATE tenants SET name = ?, tagline = ?, status = ?, updated_at = ? WHERE id = ?', next.name, next.tagline, next.status, nowIso(), t.id);
    const changed = Object.fromEntries(Object.entries(next).filter(([k, val]) => val !== t[k]).map(([k, val]) => [k, { from: t[k], to: val }]));
    if (Object.keys(changed).length) audit(db, { tenantId: t.id, actor: actor(req), action: next.status !== t.status ? `tenant_${next.status}` : 'tenant_updated', details: changed, ip: req.ip });
    res.json({ ok: true });
  });

  // ---------- Accounts ----------
  r.get('/users', (_req, res) => {
    res.json({
      users: db.all(`SELECT u.id, u.name, u.email, u.email_verified_at, u.is_platform_admin, u.last_login_at, u.created_at, u.disabled_at,
        (SELECT GROUP_CONCAT(t.slug || ':' || m.role, ', ') FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = u.id) teams
        FROM users u ORDER BY u.created_at DESC`).map((u) => ({ ...u, isPlatformAdmin: isPlatformAdminRow(u), envAdmin: config.platformAdmins.includes(u.email.toLowerCase()) })),
    });
  });

  r.patch('/users/:id', async (req, res) => {
    const u = db.get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
    if (!u) throw notFound('Account not found');
    const b = req.body || {};
    const changes = {};
    if (b.name !== undefined) changes.name = v.str(b.name, 'Name', { min: 1, max: 80, required: true });
    if (b.platformAdmin !== undefined) {
      const on = Boolean(b.platformAdmin);
      if (!on && u.id === req.user.id) throw conflict("You can't remove your own platform admin access");
      if (!on && db.get('SELECT COUNT(*) n FROM users WHERE is_platform_admin = 1 AND disabled_at IS NULL').n <= 1 && u.is_platform_admin) throw conflict('Keep at least one platform admin');
      changes.is_platform_admin = on ? 1 : 0;
    }
    if (b.disabled !== undefined) {
      if (u.id === req.user.id) throw conflict("You can't disable your own account");
      changes.disabled_at = b.disabled ? nowIso() : null;
    }
    if (b.verifyEmail === true) changes.email_verified_at = u.email_verified_at || nowIso();
    const keys = Object.keys(changes);
    if (!keys.length && b.sendReset !== true) throw badRequest('Nothing to change');
    if (keys.length) {
      db.tx(() => {
        db.run(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => changes[k]), u.id);
        if (changes.disabled_at) db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
        audit(db, { actor: actor(req), action: 'user_updated', target: u.email, details: changes, ip: req.ip });
      });
    }
    if (b.sendReset === true) {
      const token = issueToken(db, { purpose: 'reset_password', userId: u.id, hours: 24 });
      await sendMail(db, { to: u.email, subject: 'Set your TeamPoolHub password', text: `Hi ${u.name},\n\nA TeamPoolHub administrator sent you a link to set a new password (expires in 24 hours):\n${apexUrl(`/reset?token=${token}`)}\n\nIf you weren't expecting this, you can ignore it.` });
      audit(db, { actor: actor(req), action: 'password_reset_sent', target: u.email, ip: req.ip });
    }
    res.json({ ok: true });
  });

  // ---------- Contributors (all teams) ----------
  r.get('/contributors', (req, res) => {
    const names = new Map(db.all('SELECT id, slug, name FROM tenants').map((t) => [t.id, t]));
    const tid = req.query.tenant ? Number(req.query.tenant) : null;
    const list = contributorsFor(db, tid).map((p) => ({ ...p, team: names.get(p.tenantId)?.name || '', teamSlug: names.get(p.tenantId)?.slug || '' }));
    audit(db, { tenantId: tid, actor: actor(req), action: 'contributors_viewed', ip: req.ip });
    res.json({ contributors: list });
  });

  // ---------- Inbox (SES inbound) ----------
  r.get('/inbox', (req, res) => {
    const archived = req.query.archived === '1';
    res.json({
      address: config.legalEmail,
      messages: db.all(`SELECT id, from_addr, from_name, to_addr, subject, substr(body_text, 1, 180) preview, spam, virus, received_at, read_at, replied_at, archived_at
        FROM inbound_emails WHERE archived_at IS ${archived ? 'NOT ' : ''}NULL ORDER BY received_at DESC LIMIT 200`),
    });
  });

  r.get('/inbox/:id', (req, res) => {
    const m = db.get('SELECT * FROM inbound_emails WHERE id = ?', Number(req.params.id));
    if (!m) throw notFound('Message not found');
    if (!m.read_at) db.run('UPDATE inbound_emails SET read_at = ? WHERE id = ?', nowIso(), m.id);
    const replies = db.all('SELECT to_email, subject, body_text, status, sent_by, created_at FROM email_outbox WHERE inbound_id = ? ORDER BY id', m.id);
    // HTML bodies are shown as text only; raw HTML from strangers is never rendered.
    const { body_html: _html, ...rest } = m;
    res.json({ message: { ...rest, hasHtml: Boolean(m.body_html) }, replies });
  });

  r.patch('/inbox/:id', (req, res) => {
    const m = db.get('SELECT id FROM inbound_emails WHERE id = ?', Number(req.params.id));
    if (!m) throw notFound('Message not found');
    const b = req.body || {};
    if (b.read !== undefined) db.run('UPDATE inbound_emails SET read_at = ? WHERE id = ?', b.read ? nowIso() : null, m.id);
    if (b.archived !== undefined) db.run('UPDATE inbound_emails SET archived_at = ? WHERE id = ?', b.archived ? nowIso() : null, m.id);
    res.json({ ok: true });
  });

  // Send (new message or reply) from the platform address via SES.
  r.post('/mail', async (req, res) => {
    const b = req.body || {};
    const to = v.email(b.to, 'To');
    const subject = v.str(b.subject, 'Subject', { min: 1, max: 200, required: true });
    const text = v.text(b.text, 'Message', 20000);
    if (!text.trim()) throw badRequest('Write a message');
    const inbound = b.inboundId ? db.get('SELECT id FROM inbound_emails WHERE id = ?', Number(b.inboundId)) : null;
    const from = `TeamPoolHub <${config.legalEmail}>`;
    const out = await sendMail(db, { to, subject, text, from, replyTo: config.legalEmail, inboundId: inbound?.id ?? null, sentBy: req.user.email, heading: 'TeamPoolHub' });
    if (inbound) db.run('UPDATE inbound_emails SET replied_at = ? WHERE id = ?', nowIso(), inbound.id);
    audit(db, { actor: actor(req), action: inbound ? 'inbox_replied' : 'mail_sent', target: to, details: { subject }, ip: req.ip });
    if (out.error) throw badRequest(`Email failed: ${out.error}`);
    res.json({ ok: true, sent: out.sent });
  });

  r.get('/sent', (_req, res) => {
    res.json({ messages: db.all('SELECT id, to_email, subject, status, sent_by, created_at, inbound_id FROM email_outbox WHERE sent_by IS NOT NULL ORDER BY id DESC LIMIT 100') });
  });

  // ---------- Platform settings (AWS) ----------
  const settingsView = () => ({
    ses: { ...publicView(db, 'ses'), enabled: config.ses.enabled, inboundUrl: apexUrl('/api/inbound/ses') },
    s3: { ...publicView(db, 's3'), enabled: Boolean(config.s3?.enabled) },
    keyFile: 'settings.key',
  });
  r.get('/settings', (_req, res) => res.json(settingsView()));

  r.put('/settings/:section', coreOnlyExceptSes, (req, res) => {
    const changed = saveSettings(db, String(req.params.section), req.body || {}, req.user.email);
    audit(db, { actor: actor(req), action: 'platform_settings_updated', target: req.params.section, details: { fields: changed }, ip: req.ip });
    res.json(settingsView());
  });

  r.post('/settings/ses/test', async (req, res) => {
    if (!config.ses.enabled) throw conflict('Email sending is off — set a region and From address first.');
    const out = await sendMail(db, { to: req.user.email, subject: 'TeamPoolHub test email', text: `This is a test email from TeamPoolHub platform settings.\n\nSent via Amazon SES (${config.ses.region}) from ${config.ses.from}.`, sentBy: req.user.email });
    if (out.error) throw badRequest(`SES rejected the test: ${out.error}`);
    if (out.captured) throw conflict('Captured, not sent — turn on real email for your account in Sandbox tools first.');
    res.json({ ok: true, to: req.user.email });
  });

  r.post('/settings/s3/test', coreOnly, async (req, res) => {
    try { res.json({ ok: true, ...(await testS3()) }); } catch (err) {
      if (err.status) throw err;
      throw badRequest(`S3 check failed: ${err.name || ''} ${err.message}`.trim());
    }
  });

  // ---------- Backups ----------
  r.get('/backups', (_req, res) => {
    res.json({ backups: db.all('SELECT id, trigger, status, started_at, finished_at, s3_key, bytes, sha256, error, actor FROM backups ORDER BY id DESC LIMIT 60') });
  });

  r.post('/backups', coreOnly, async (req, res) => {
    const b = await runBackup(db, { trigger: 'manual', actor: req.user.email });
    audit(db, { actor: actor(req), action: 'backup_created', target: b.s3_key, ip: req.ip });
    res.status(201).json({ backup: b });
  });

  r.get('/backups/:id/download', coreOnly, async (req, res) => {
    const out = await downloadBackup(db, Number(req.params.id));
    if (!out) throw notFound('Backup not found');
    audit(db, { actor: actor(req), action: 'backup_downloaded', target: out.backup.s3_key, ip: req.ip });
    res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${out.backup.s3_key.split('/').pop()}"`, 'Cache-Control': 'no-store' });
    out.stream.pipe(res);
  });

  return r;
}
