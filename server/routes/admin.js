import express from 'express';
import { apexUrl, config, tenantUrl } from '../config.js';
import { requireAuth, requireCsrf, requireTenantMember } from '../lib/auth.js';
import {
  audit, bumpRevision, contestGames, defaultDeadline, defaultSettings, entryDeadline, getContestById, hydrateContest, normalizeSettings, notifyContest, saveSettings, SQUARE_PERIODS,
} from '../lib/contests.js';
import { LEAGUES, eventById, scoreboard } from '../lib/espn.js';
import { afterGameChange, autoLinkOnce, pollOnce, toRow, updateGame } from '../lib/games.js';
import { clearDemo, fillDemo, simAction } from '../lib/sim.js';
import { BODY_FONTS, brandingOf, HEADING_FONTS, normalizeBranding, PRESETS } from '../lib/tenants.js';
import { imageUpload, saveImage } from '../lib/uploads.js';
import {
  badRequest, conflict, csvCell, forbidden, makeReference, notFound, nowIso, privacyName, slugify, v, RESERVED_SLUGS,
} from '../lib/util.js';
import { isUniqueViolation } from '../db.js';
import { getPlayer, listPlayers, normalizePlayer, propagatePlayer, resolvePlayer } from '../lib/players.js';
import { scoringAudit, verifyContest } from '../lib/verify.js';
import { drawDigits } from '../lib/squares.js';
import { feedHealth } from '../lib/espn.js';
import { buildBoard } from './public.js';
import { sendInvite } from './auth.js';
import { sendMail } from '../lib/mailer.js';

const actorOf = (req) => req.user.email;
const upload = (req, res) => new Promise((resolve, reject) => imageUpload(req, res, (err) => (err ? reject(badRequest(err.code === 'LIMIT_FILE_SIZE' ? 'Image must be under 3 MB' : 'Upload failed')) : resolve())));

function uniqueSlug(db, tenantId, base) {
  let slug = slugify(base) || 'pool';
  if (slug.length < 2) slug = `${slug}-pool`;
  let n = 1;
  let candidate = slug;
  while (db.get('SELECT 1 FROM contests WHERE tenant_id = ? AND slug = ?', tenantId, candidate) || RESERVED_SLUGS.has(candidate)) candidate = `${slug}-${++n}`;
  return candidate;
}

async function resolveGames(type, list) {
  if (!Array.isArray(list)) throw badRequest('Games must be a list');
  if (type === 'squares' && (list.length < 1 || list.length > 8)) throw badRequest('A squares pool needs 1–8 games');
  if (type === 'pickem' && (list.length < 1 || list.length > 30)) throw badRequest("A pick'em needs 1–30 games");
  const out = [];
  for (const [i, g] of list.entries()) {
    if (g.provider === 'espn') {
      if (!LEAGUES[g.league]) throw badRequest('Unknown league');
      let ev;
      try { ev = await eventById(g.league, g.eventId); } catch { ev = null; }
      if (!ev) throw badRequest(`Could not find game ${g.eventId} on the live score feed`);
      out.push({ provider: 'espn', league: g.league, event_id: ev.eventId, sort_order: i, ...toRow(ev, { keepName: v.str(g.name, 'Game name', { max: 80 }) }) });
    } else if (g.provider === 'manual' || g.provider === 'sim') {
      const home = v.str(g.home?.name, 'Home/side team', { max: 40, required: true });
      const away = v.str(g.away?.name, 'Away/top team', { max: 40, required: true });
      const al = g.autolink;
      const autolink = g.provider === 'manual' && al && LEAGUES[al.league] && /^[1-4]$/.test(String(al.seasontype)) && /^\d{1,2}$/.test(String(al.week))
        ? JSON.stringify({ league: al.league, seasontype: Number(al.seasontype), week: Number(al.week) }) : null;
      out.push({
        provider: g.provider, league: null, event_id: null, sort_order: i, autolink,
        name: v.str(g.name, 'Game name', { max: 80 }) || `${away} vs ${home}`,
        start_time: v.date(g.startTime, 'Kickoff time'), venue: '', broadcast: '',
        home: JSON.stringify({ name: home, short: home, abbr: home.slice(0, 4).toUpperCase(), logo: g.home?.logo || null, color: g.home?.color || null }),
        away: JSON.stringify({ name: away, short: away, abbr: away.slice(0, 4).toUpperCase(), logo: g.away?.logo || null, color: g.away?.color || null }),
        state: 'pre', period: 0, clock: '', detail: '', home_score: 0, away_score: 0, home_lines: '[]', away_lines: '[]',
      });
    } else throw badRequest('Unknown game source');
  }
  return out;
}

function insertGames(db, contestId, rows) {
  for (const g of rows) {
    db.run(`INSERT INTO games(contest_id, sort_order, provider, league, event_id, name, start_time, venue, broadcast, home, away, state, period, clock, detail,
      home_score, away_score, home_lines, away_lines, sim, last_synced_at, autolink) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    contestId, g.sort_order, g.provider, g.league, g.event_id, g.name, g.start_time, g.venue, g.broadcast, g.home, g.away, g.state, g.period, g.clock, g.detail,
    g.home_score, g.away_score, g.home_lines, g.away_lines, g.provider === 'sim' ? JSON.stringify({ minute: 0, running: false, speed: 'fast' }) : null,
    g.provider === 'espn' ? nowIso() : null, g.autolink || null);
  }
}

function contestStats(db, c) {
  if (c.type === 'squares') {
    const r = db.get(`SELECT COUNT(*) n, SUM(payment_status='paid') paid, COALESCE(SUM(amount_cents),0) amt,
      COALESCE(SUM(CASE WHEN payment_status='paid' THEN amount_cents END),0) collected FROM reservations WHERE contest_id = ? AND released_at IS NULL`, c.id);
    return { total: c.settings.grid ** 2, sold: r.n, paid: r.paid || 0, unpaid: r.n - (r.paid || 0), amountCents: r.amt, collectedCents: r.collected, outstandingCents: r.amt - r.collected };
  }
  const r = db.get(`SELECT COUNT(*) n, SUM(payment_status='paid') paid, COALESCE(SUM(amount_cents),0) amt,
    COALESCE(SUM(CASE WHEN payment_status='paid' THEN amount_cents END),0) collected FROM pickem_entries WHERE contest_id = ? AND released_at IS NULL`, c.id);
  return { total: null, sold: r.n, paid: r.paid || 0, unpaid: r.n - (r.paid || 0), amountCents: r.amt, collectedCents: r.collected, outstandingCents: r.amt - r.collected };
}

function adminContest(db, tenant, c) {
  return {
    id: c.id, slug: c.slug, title: c.title, type: c.type, status: c.status, isDemo: c.is_demo, settings: c.settings,
    revision: c.revision, finalizedAt: c.finalized_at, createdAt: c.created_at, updatedAt: c.updated_at,
    url: tenantUrl(tenant.slug, `/${c.slug}`), stats: contestStats(db, c),
  };
}

/** Human-readable "who / which squares / how much" for an activity-log target. */
function describeTarget(db, contest, target) {
  if (!target) return null;
  const [kind, rest = ''] = String(target).split(':');
  const ids = rest.split(',').map(Number).filter(Number.isInteger);
  if (!ids.length) return null;
  let orderIds = [];
  if (kind === 'order') orderIds = ids;
  else if (kind === 'reservations' || kind === 'pickem_entries') {
    orderIds = db.all(`SELECT DISTINCT order_id FROM ${kind} WHERE contest_id = ? AND id IN (${ids.map(() => '?').join(',')})`, contest.id, ...ids).map((r) => r.order_id);
  } else return null;
  const parts = orderIds.slice(0, 10).map((oid) => {
    const o = db.get('SELECT id, full_name, reference, payment_method, phone FROM orders WHERE id = ? AND contest_id = ?', oid, contest.id);
    if (!o) return null;
    const sq = kind === 'reservations'
      ? db.all(`SELECT square_idx, amount_cents FROM reservations WHERE order_id = ? AND id IN (${ids.map(() => '?').join(',')})`, oid, ...ids)
      : db.all('SELECT square_idx, amount_cents FROM reservations WHERE order_id = ?', oid);
    const entries = contest.type === 'pickem' ? db.all('SELECT entry_name, amount_cents FROM pickem_entries WHERE order_id = ?', oid) : [];
    const cents = (contest.type === 'squares' ? sq : entries).reduce((a, x) => a + x.amount_cents, 0);
    return {
      name: o.full_name, reference: o.reference, method: o.payment_method, phone: o.phone,
      squares: sq.map((x) => x.square_idx + 1).sort((a, b) => a - b), entries: entries.map((e) => e.entry_name), amountCents: cents,
    };
  }).filter(Boolean);
  return parts.length ? parts : null;
}

function setPayment(db, table, ids, status) {
  const paidAt = status === 'paid' ? nowIso() : null;
  let n = 0;
  for (const id of ids) {
    n += db.run(`UPDATE ${table} SET payment_status = ?, paid_at = CASE WHEN ? = 'paid' THEN COALESCE(paid_at, ?) ELSE NULL END
      WHERE id = ? AND released_at IS NULL AND payment_status != ?`, status, status, paidAt, id, status).changes;
  }
  return n;
}

export function adminRoutes(db) {
  const r = express.Router();
  r.use(requireAuth, requireCsrf);

  // ---------- Schedule browser (free ESPN feed) ----------
  r.get('/schedule', async (req, res) => {
    const league = LEAGUES[req.query.league] ? req.query.league : 'nfl';
    const opts = {};
    if (/^\d{8}(-\d{8})?$/.test(req.query.dates || '')) opts.dates = req.query.dates;
    if (/^[1-4]$/.test(req.query.seasontype || '')) opts.seasontype = req.query.seasontype;
    if (/^\d{1,2}$/.test(req.query.week || '')) opts.week = req.query.week;
    if (/^\d{4}$/.test(req.query.year || '')) opts.year = req.query.year;
    try {
      res.json(await scoreboard(league, opts, 120_000));
    } catch (err) {
      res.status(502).json({ error: 'The live schedule feed is unavailable right now. You can still add a custom game.', detail: err.message });
    }
  });

  // ---------- Tenant ----------
  const member = requireTenantMember(db);
  const owner = requireTenantMember(db, { ownerOnly: true });

  r.get('/t/:t', member, (req, res) => {
    const t = req.tenant;
    res.json({
      tenant: { id: t.id, slug: t.slug, name: t.name, tagline: t.tagline, branding: brandingOf(t), status: t.status, publicUrl: tenantUrl(t.slug, '/') },
      role: req.role, presets: PRESETS, headingFonts: HEADING_FONTS, bodyFonts: BODY_FONTS, emailEnabled: config.ses.enabled,
    });
  });

  r.patch('/t/:t', member, (req, res) => {
    const t = req.tenant;
    const b = req.body || {};
    const name = b.name !== undefined ? v.str(b.name, 'Team name', { min: 2, max: 80, required: true }) : t.name;
    const tagline = b.tagline !== undefined ? v.str(b.tagline, 'Tagline', { max: 80 }) : t.tagline;
    const branding = b.branding ? normalizeBranding(b.branding, brandingOf(t)) : brandingOf(t);
    db.tx(() => {
      db.run('UPDATE tenants SET name = ?, tagline = ?, branding = ?, updated_at = ? WHERE id = ?', name, tagline, JSON.stringify(branding), nowIso(), t.id);
      audit(db, { tenantId: t.id, actor: actorOf(req), action: 'tenant_updated', ip: req.ip });
    });
    res.json({ ok: true, branding });
  });

  r.post('/t/:t/logo', member, async (req, res) => {
    await upload(req, res);
    const path = saveImage(req.tenant.id, req.file);
    const branding = { ...brandingOf(req.tenant), logo: path };
    db.run('UPDATE tenants SET branding = ?, updated_at = ? WHERE id = ?', JSON.stringify(branding), nowIso(), req.tenant.id);
    audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'logo_uploaded', details: { path }, ip: req.ip });
    res.json({ ok: true, logo: path });
  });

  r.delete('/t/:t/logo', member, (req, res) => {
    const branding = { ...brandingOf(req.tenant), logo: null };
    db.run('UPDATE tenants SET branding = ? WHERE id = ?', JSON.stringify(branding), req.tenant.id);
    res.json({ ok: true });
  });

  // ---------- Team members ----------
  r.get('/t/:t/members', member, (req, res) => {
    const members = db.all(`SELECT u.id, u.name, u.email, m.role, u.last_login_at FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = ? ORDER BY m.role DESC, u.name`, req.tenant.id);
    const invites = db.all(`SELECT id, email, role, expires_at FROM auth_tokens WHERE tenant_id = ? AND purpose = 'invite' AND used_at IS NULL AND expires_at > ?`, req.tenant.id, nowIso());
    res.json({ members, invites, me: req.user.id });
  });

  r.post('/t/:t/members', owner, async (req, res) => {
    const email = v.email(req.body?.email);
    const role = v.oneOf(req.body?.role || 'admin', 'Role', ['owner', 'admin']);
    const existing = db.get('SELECT * FROM users WHERE email = ?', email);
    if (existing && db.get('SELECT 1 FROM memberships WHERE user_id = ? AND tenant_id = ?', existing.id, req.tenant.id)) throw conflict('That person is already an admin');
    if (existing) {
      db.run('INSERT INTO memberships(user_id, tenant_id, role) VALUES (?,?,?)', existing.id, req.tenant.id, role);
      audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'member_added', target: email, ip: req.ip });
      sendMail(db, { to: email, subject: `You're now an admin of ${req.tenant.name}`, text: `${req.user.name} added you as an admin of ${req.tenant.name}.\n\nManage it here: ${tenantUrl(req.tenant.slug, '/admin')}` }).catch(() => {});
      return res.status(201).json({ added: true });
    }
    const token = await sendInvite(db, { email, tenant: req.tenant, role, inviter: req.user.name });
    audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'member_invited', target: email, ip: req.ip });
    // Without SES the owner can copy the link and share it directly.
    res.status(201).json({ invited: true, link: config.ses.enabled ? null : apexUrl(`/invite?token=${token}`) });
  });

  // Owners can rename anyone and change roles; admins can only rename themselves. Emails are never editable here (they are login IDs).
  r.patch('/t/:t/members/:uid', member, (req, res) => {
    const uid = Number(req.params.uid);
    const m = db.get('SELECT m.role, u.name, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.tenant_id = ?', uid, req.tenant.id);
    if (!m) throw notFound('Member not found');
    const isOwner = req.user.isPlatformAdmin || db.get("SELECT 1 FROM memberships WHERE user_id = ? AND tenant_id = ? AND role = 'owner'", req.user.id, req.tenant.id);
    if (!isOwner && uid !== req.user.id) throw forbidden('Only owners can edit other admins');
    const changes = {};
    if (req.body?.name !== undefined) {
      const name = v.str(req.body.name, 'Name', { min: 1, max: 80, required: true });
      if (name !== m.name) changes.name = name;
    }
    if (req.body?.role !== undefined) {
      const role = v.oneOf(req.body.role, 'Role', ['owner', 'admin']);
      if (role !== m.role) {
        if (!isOwner) throw forbidden('Only owners can change access levels');
        if (m.role === 'owner' && db.get("SELECT COUNT(*) n FROM memberships WHERE tenant_id = ? AND role = 'owner'", req.tenant.id).n < 2) throw conflict('Every team needs at least one owner — promote someone else first');
        changes.role = role;
      }
    }
    db.tx(() => {
      if (changes.name) db.run('UPDATE users SET name = ? WHERE id = ?', changes.name, uid);
      if (changes.role) db.run('UPDATE memberships SET role = ? WHERE user_id = ? AND tenant_id = ?', changes.role, uid, req.tenant.id);
      if (Object.keys(changes).length) audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'member_updated', target: m.email, details: { from: { name: m.name, role: m.role }, to: changes }, ip: req.ip });
    });
    res.json({ ok: true, changed: Object.keys(changes) });
  });

  r.delete('/t/:t/members/:uid', owner, (req, res) => {
    const uid = Number(req.params.uid);
    const m = db.get('SELECT role FROM memberships WHERE user_id = ? AND tenant_id = ?', uid, req.tenant.id);
    if (!m) throw notFound('Member not found');
    if (m.role === 'owner' && db.get("SELECT COUNT(*) n FROM memberships WHERE tenant_id = ? AND role = 'owner'", req.tenant.id).n < 2) throw conflict('You cannot remove the last owner');
    db.run('DELETE FROM memberships WHERE user_id = ? AND tenant_id = ?', uid, req.tenant.id);
    audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'member_removed', target: String(uid), ip: req.ip });
    res.json({ ok: true });
  });

  r.delete('/t/:t/invites/:id', owner, (req, res) => {
    db.run("DELETE FROM auth_tokens WHERE id = ? AND tenant_id = ? AND purpose = 'invite'", Number(req.params.id), req.tenant.id);
    res.json({ ok: true });
  });

  // ---------- Players (roster) ----------
  r.get('/t/:t/players', member, (req, res) => {
    const players = listPlayers(db, req.tenant.id, { includeArchived: req.query.archived === '1' });
    const counts = new Map(db.all(`SELECT player_id, COUNT(*) n FROM orders o JOIN contests c ON c.id = o.contest_id
      WHERE c.tenant_id = ? AND o.player_id IS NOT NULL AND o.source != 'demo' AND c.is_demo = 0 GROUP BY player_id`, req.tenant.id).map((x) => [x.player_id, x.n]));
    // Squares/entries credited to each player, and the money they brought in (paid vs still owed).
    const stats = new Map(db.all(`SELECT o.player_id,
        SUM(CASE WHEN i.kind = 'sq' THEN 1 ELSE 0 END) squares, SUM(CASE WHEN i.kind = 'pk' THEN 1 ELSE 0 END) picks,
        SUM(CASE WHEN i.payment_status = 'paid' THEN i.amount_cents ELSE 0 END) raised, SUM(CASE WHEN i.payment_status = 'unpaid' THEN i.amount_cents ELSE 0 END) pending
      FROM orders o JOIN contests c ON c.id = o.contest_id
      JOIN (SELECT order_id, amount_cents, payment_status, 'sq' kind FROM reservations WHERE released_at IS NULL
            UNION ALL SELECT order_id, amount_cents, payment_status, 'pk' kind FROM pickem_entries WHERE released_at IS NULL) i ON i.order_id = o.id
      WHERE c.tenant_id = ? AND c.is_demo = 0 AND o.player_id IS NOT NULL AND o.source != 'demo' GROUP BY o.player_id`, req.tenant.id).map((x) => [x.player_id, x]));
    res.json({ players: players.map((p) => {
      const st = stats.get(p.id) || {};
      return { ...p, entries: counts.get(p.id) || 0, squares: st.squares || 0, picks: st.picks || 0, raisedCents: st.raised || 0, pendingCents: st.pending || 0 };
    }) });
  });

  r.post('/t/:t/players', member, (req, res) => {
    const list = Array.isArray(req.body?.players) ? req.body.players : [req.body || {}];
    if (list.length > 100) throw badRequest('Add up to 100 players at a time');
    const rows = list.map(normalizePlayer);
    db.tx(() => {
      for (const p of rows) db.run('INSERT INTO players(tenant_id, first_name, last_name, number) VALUES (?,?,?,?)', req.tenant.id, p.first, p.last, p.number);
      audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'players_added', details: rows.map((p) => `${p.number ? `#${p.number} ` : ''}${p.first} ${p.last}`.trim()), ip: req.ip });
    });
    res.status(201).json({ added: rows.length });
  });

  r.patch('/t/:t/players/:pid', member, (req, res) => {
    const before = getPlayer(db, req.tenant.id, req.params.pid);
    const p = normalizePlayer(req.body || {});
    db.tx(() => {
      db.run('UPDATE players SET first_name = ?, last_name = ?, number = ?, updated_at = ? WHERE id = ?', p.first, p.last, p.number, nowIso(), before.id);
      propagatePlayer(db, getPlayer(db, req.tenant.id, before.id));
      audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'player_edited', target: `player:${before.id}`,
        details: { before: `#${before.number} ${before.first_name} ${before.last_name}`, after: `#${p.number} ${p.first} ${p.last}` }, ip: req.ip });
    });
    res.json({ ok: true });
  });

  // Removal archives the player: past entries keep the name/number snapshot.
  r.delete('/t/:t/players/:pid', member, (req, res) => {
    const p = getPlayer(db, req.tenant.id, req.params.pid);
    db.run('UPDATE players SET archived_at = ?, updated_at = ? WHERE id = ?', nowIso(), nowIso(), p.id);
    audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'player_removed', target: `player:${p.id}`, details: { name: `#${p.number} ${p.first_name} ${p.last_name}` }, ip: req.ip });
    res.json({ ok: true });
  });

  r.post('/t/:t/players/:pid/restore', member, (req, res) => {
    const p = getPlayer(db, req.tenant.id, req.params.pid);
    db.run('UPDATE players SET archived_at = NULL, updated_at = ? WHERE id = ?', nowIso(), p.id);
    res.json({ ok: true });
  });

  function pickPlayer(tenantId, b, existing) {
    if (b.playerId) return resolvePlayer(db, tenantId, b.playerId);
    if (b.playerName !== undefined) return { player_id: null, player_name: v.str(b.playerName, 'Player', { max: 60 }), player_number: '' };
    return existing ? { player_id: existing.player_id, player_name: existing.player_name, player_number: existing.player_number } : { player_id: null, player_name: '', player_number: '' };
  }

  // ---------- Contests ----------
  r.get('/t/:t/contests', member, (req, res) => {
    const rows = db.all("SELECT * FROM contests WHERE tenant_id = ? ORDER BY status = 'archived', created_at DESC", req.tenant.id).map(hydrateContest);
    res.json({ contests: rows.map((c) => ({ ...adminContest(db, req.tenant, c), games: contestGames(db, c.id).map(({ sim, ...g }) => g) })) });
  });

  r.post('/t/:t/contests', member, async (req, res) => {
    const b = req.body || {};
    const type = v.oneOf(b.type, 'Pool type', ['squares', 'pickem']);
    const title = v.str(b.title, 'Pool name', { min: 2, max: 80, required: true });
    const slug = b.slug ? v.slug(b.slug, 'Pool URL') : uniqueSlug(db, req.tenant.id, title);
    if (RESERVED_SLUGS.has(slug)) throw badRequest('That pool URL is reserved');
    if (db.get('SELECT 1 FROM contests WHERE tenant_id = ? AND slug = ?', req.tenant.id, slug)) throw conflict('That pool URL is already used');
    const settings = normalizeSettings(type, b.settings || {}, defaultSettings(type));
    const games = await resolveGames(type, b.games || []);
    const isDemo = Boolean(b.isDemo);
    if (!isDemo && !settings.deadline) settings.deadline = defaultDeadline(games);
    if (!isDemo && !settings.deadline) throw badRequest('Set an entry deadline — it’s when entries stop and the numbers are drawn');
    if (isDemo) for (const g of games) { g.provider = 'sim'; g.league = null; g.event_id = null; Object.assign(g, { state: 'pre', period: 0, home_score: 0, away_score: 0, home_lines: '[]', away_lines: '[]', clock: '', detail: '' }); }
    const id = db.tx(() => {
      const c = db.run('INSERT INTO contests(tenant_id, slug, type, title, status, is_demo, settings) VALUES (?,?,?,?,?,?,?)',
        req.tenant.id, slug, type, title, isDemo ? 'open' : 'draft', isDemo ? 1 : 0, JSON.stringify(settings));
      insertGames(db, c.id, games);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'contest_created', details: { type, title, isDemo }, ip: req.ip });
      return c.id;
    });
    res.status(201).json({ contest: adminContest(db, req.tenant, getContestById(db, id)) });
  });

  function loadContest(req) {
    const c = getContestById(db, Number(req.params.id));
    if (!c || c.tenant_id !== req.tenant.id) throw notFound('Pool not found');
    return c;
  }

  r.get('/t/:t/c/:id', member, (req, res) => {
    const c = loadContest(req);
    const results = db.all('SELECT period_key, label, data, amount_cents, winner_name, winner_order_id, paid_out_at FROM results WHERE contest_id = ? ORDER BY id', c.id);
    res.json({
      contest: adminContest(db, req.tenant, c),
      games: contestGames(db, c.id),
      board: buildBoard(db, req.tenant, c, { admin: true }),
      results: results.map((x) => ({ ...x, data: JSON.parse(x.data) })),
      periods: SQUARE_PERIODS,
    });
  });

  r.patch('/t/:t/c/:id', member, (req, res) => {
    const c = loadContest(req);
    const b = req.body || {};
    const title = b.title !== undefined ? v.str(b.title, 'Pool name', { min: 2, max: 80, required: true }) : c.title;
    let slug = c.slug;
    if (b.slug !== undefined && b.slug !== c.slug) {
      slug = v.slug(b.slug, 'Pool URL');
      if (RESERVED_SLUGS.has(slug) || db.get('SELECT 1 FROM contests WHERE tenant_id = ? AND slug = ? AND id != ?', req.tenant.id, slug, c.id)) throw conflict('That pool URL is already used');
    }
    const settings = b.settings ? normalizeSettings(c.type, b.settings, c.settings) : c.settings;
    if (!c.is_demo && b.settings && !settings.deadline) {
      settings.deadline = defaultDeadline(contestGames(db, c.id));
      if (!settings.deadline) throw badRequest('Set an entry deadline — it’s when entries stop and the numbers are drawn');
    }
    if (c.type === 'squares' && settings.grid !== c.settings.grid) {
      const has = db.get('SELECT COUNT(*) n FROM reservations WHERE contest_id = ? AND released_at IS NULL', c.id).n;
      if (has) throw conflict('You cannot change the grid size after squares are reserved');
      if (c.settings.digits?.published_at) throw conflict('You cannot change the grid size after digits are published');
    }
    const rev = db.tx(() => {
      db.run('UPDATE contests SET title = ?, slug = ?, settings = ?, updated_at = ? WHERE id = ?', title, slug, JSON.stringify(settings), nowIso(), c.id);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'settings_updated', details: { fields: Object.keys(b.settings || {}) }, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    afterGameChange(db, c.id, { publishAlways: false });
    res.json({ contest: adminContest(db, req.tenant, getContestById(db, c.id)) });
  });

  r.post('/t/:t/c/:id/status', member, (req, res) => {
    const c = loadContest(req);
    const status = v.oneOf(req.body?.status, 'Status', ['draft', 'open', 'closed', 'final', 'archived']);
    const s = c.settings;
    if (status === 'open') {
      const problems = [];
      if (!s.price_cents && req.body?.confirmFree !== true) problems.push('Set the entry price (or confirm a free pool)');
      if (s.payment.methods.includes('venmo') && !s.payment.venmo_handle) problems.push('Add your Venmo handle');
      if (!contestGames(db, c.id).length) problems.push('Add the game(s) for this pool');
      if (c.status === 'final') problems.push('This pool is final — reset results first');
      const dl = entryDeadline(c, contestGames(db, c.id));
      if (!c.is_demo && !dl) problems.push('Set an entry deadline');
      else if (dl && dl <= new Date()) problems.push('The entry deadline has passed — move it later to reopen');
      if (problems.length) throw badRequest(`Before opening: ${problems.join('; ')}`, { problems });
    }
    const rev = db.tx(() => {
      db.run(`UPDATE contests SET status = ?, finalized_at = CASE WHEN ? = 'final' THEN COALESCE(finalized_at, ?) WHEN ? IN ('open','closed','draft') THEN NULL ELSE finalized_at END, updated_at = ? WHERE id = ?`,
        status, status, nowIso(), status, nowIso(), c.id);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'status_changed', details: { from: c.status, to: status }, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    if (status !== 'final') afterGameChange(db, c.id, { publishAlways: false });
    res.json({ contest: adminContest(db, req.tenant, getContestById(db, c.id)) });
  });

  r.delete('/t/:t/c/:id', member, (req, res) => {
    const c = loadContest(req);
    if (req.body?.confirm !== c.slug) throw badRequest(`Type the pool URL "${c.slug}" to confirm deletion`);
    const orders = db.get("SELECT COUNT(*) n FROM orders WHERE contest_id = ? AND source != 'demo'", c.id).n;
    if (orders && !c.is_demo) throw conflict('This pool has real entries — archive it instead of deleting');
    db.tx(() => {
      db.run('DELETE FROM contests WHERE id = ?', c.id);
      audit(db, { tenantId: req.tenant.id, contestId: null, actor: actorOf(req), action: 'contest_deleted', target: c.slug, ip: req.ip });
    });
    res.json({ ok: true });
  });

  r.post('/t/:t/c/:id/qr', member, async (req, res) => {
    const c = loadContest(req);
    await upload(req, res);
    const path = saveImage(req.tenant.id, req.file);
    const settings = { ...c.settings, payment: { ...c.settings.payment, venmo_qr: path } };
    const rev = db.tx(() => {
      saveSettings(db, c.id, settings);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'qr_uploaded', details: { path }, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    res.json({ ok: true, venmoQr: path });
  });

  // ---------- Orders / reservations ----------
  r.get('/t/:t/c/:id/orders', member, (req, res) => {
    const c = loadContest(req);
    const history = req.query.history === '1';
    const orders = db.all('SELECT * FROM orders WHERE contest_id = ? ORDER BY id DESC', c.id);
    const items = c.type === 'squares'
      ? db.all(`SELECT id, order_id, square_idx, amount_cents, payment_status, paid_at, released_at, release_reason, created_at FROM reservations WHERE contest_id = ? ${history ? '' : 'AND released_at IS NULL'} ORDER BY square_idx`, c.id)
      : db.all(`SELECT id, order_id, entry_name, tiebreaker, amount_cents, payment_status, paid_at, released_at, release_reason, created_at FROM pickem_entries WHERE contest_id = ? ${history ? '' : 'AND released_at IS NULL'} ORDER BY id`, c.id);
    const byOrder = new Map();
    for (const it of items) {
      if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
      byOrder.get(it.order_id).push(it);
    }
    res.json({
      orders: orders.filter((o) => byOrder.has(o.id)).map((o) => ({ ...o, items: byOrder.get(o.id) })),
      stats: contestStats(db, c),
    });
  });

  r.patch('/t/:t/c/:id/orders/:oid', member, (req, res) => {
    const c = loadContest(req);
    const o = db.get('SELECT * FROM orders WHERE id = ? AND contest_id = ?', Number(req.params.oid), c.id);
    if (!o) throw notFound('Entry not found');
    const b = req.body || {};
    const fullName = v.str(b.fullName ?? o.full_name, 'Full name', { min: 2, max: 80, required: true });
    const phone = b.phone !== undefined ? v.phone(b.phone, 'Phone number', c.settings.collect.phone) : o.phone;
    const email = b.email !== undefined ? v.email(b.email, 'Email', false) : o.email;
    const player = pickPlayer(req.tenant.id, b, o);
    const method = b.paymentMethod ? v.oneOf(b.paymentMethod, 'Payment method', ['venmo', 'cash', 'other']) : o.payment_method;
    const notes = v.text(b.notes ?? o.notes, 'Notes', 500);
    const rev = db.tx(() => {
      db.run('UPDATE orders SET full_name=?, phone=?, email=?, player_name=?, player_id=?, player_number=?, payment_method=?, notes=?, display_name=? WHERE id=?',
        fullName, phone, email, player.player_name, player.player_id, player.player_number, method, notes, privacyName(fullName), o.id);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'order_edited', target: `order:${o.id}`,
        details: { before: { full_name: o.full_name, phone: o.phone, player: o.player_name, method: o.payment_method } }, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    res.json({ ok: true });
  });

  const itemTable = (c) => (c.type === 'squares' ? 'reservations' : 'pickem_entries');

  // Dashboard to-do: every order across the team's pools with entries still awaiting payment.
  r.get('/t/:t/unpaid', member, (req, res) => {
    const rows = db.all(`SELECT o.id, o.contest_id, o.reference, o.full_name, o.phone, o.payment_method, o.created_at, c.title, c.slug, c.type,
        COALESCE(r.n, 0) + COALESCE(p.n, 0) AS items, COALESCE(r.cents, 0) + COALESCE(p.cents, 0) AS due_cents, r.squares
      FROM orders o JOIN contests c ON c.id = o.contest_id
      LEFT JOIN (SELECT order_id, COUNT(*) n, SUM(amount_cents) cents, GROUP_CONCAT(square_idx + 1, ', ') squares FROM reservations WHERE payment_status = 'unpaid' AND released_at IS NULL GROUP BY order_id) r ON r.order_id = o.id
      LEFT JOIN (SELECT order_id, COUNT(*) n, SUM(amount_cents) cents FROM pickem_entries WHERE payment_status = 'unpaid' AND released_at IS NULL GROUP BY order_id) p ON p.order_id = o.id
      WHERE c.tenant_id = ? AND c.status != 'archived' AND c.is_demo = 0 AND (r.n > 0 OR p.n > 0)
      ORDER BY o.created_at ASC LIMIT 200`, req.tenant.id);
    res.json({ orders: rows.map((r) => ({ ...r })) });
  });

  r.post('/t/:t/c/:id/payment', member, (req, res) => {
    const c = loadContest(req);
    const status = v.oneOf(req.body?.status, 'Payment status', ['paid', 'unpaid']);
    const table = itemTable(c);
    let ids = Array.isArray(req.body?.itemIds) ? req.body.itemIds.map(Number) : [];
    if (req.body?.orderId) ids = db.all(`SELECT id FROM ${table} WHERE order_id = ? AND contest_id = ? AND released_at IS NULL`, Number(req.body.orderId), c.id).map((x) => x.id);
    const valid = ids.filter((id) => db.get(`SELECT 1 FROM ${table} WHERE id = ? AND contest_id = ? AND released_at IS NULL`, id, c.id));
    if (!valid.length) throw notFound('No active entries to update');
    const { n, rev } = db.tx(() => {
      const changed = setPayment(db, table, valid, status);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: `marked_${status}`, target: `${table}:${valid.join(',')}`, ip: req.ip });
      return { n: changed, rev: bumpRevision(db, c.id) };
    });
    notifyContest(c.id, rev);
    afterGameChange(db, c.id, { publishAlways: false });
    res.json({ ok: true, changed: n });
  });

  r.post('/t/:t/c/:id/release', member, (req, res) => {
    const c = loadContest(req);
    const table = itemTable(c);
    let ids = Array.isArray(req.body?.itemIds) ? req.body.itemIds.map(Number) : [];
    if (req.body?.orderId) ids = db.all(`SELECT id FROM ${table} WHERE order_id = ? AND contest_id = ? AND released_at IS NULL`, Number(req.body.orderId), c.id).map((x) => x.id);
    const rows = ids.map((id) => db.get(`SELECT * FROM ${table} WHERE id = ? AND contest_id = ? AND released_at IS NULL`, id, c.id)).filter(Boolean);
    if (!rows.length) throw notFound('No active entries to release');
    if (req.body?.confirm !== true) throw badRequest('Confirm the release');
    if (rows.some((x) => x.payment_status === 'paid') && req.body?.confirmPaid !== true) throw conflict('Some of these are PAID. Confirm you will handle the refund separately.', { needsPaidConfirm: true });
    const reason = v.str(req.body?.reason, 'Reason', { max: 200 });
    const rev = db.tx(() => {
      for (const x of rows) db.run(`UPDATE ${table} SET released_at = ?, release_reason = ? WHERE id = ? AND released_at IS NULL`, nowIso(), reason || null, x.id);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'released', target: `${table}:${rows.map((x) => x.id).join(',')}`,
        details: { reason, items: rows.map((x) => ({ id: x.id, square: x.square_idx, paid: x.payment_status === 'paid' })) }, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    afterGameChange(db, c.id, { publishAlways: false });
    res.json({ ok: true, released: rows.length });
  });

  r.post('/t/:t/c/:id/manual-reservation', member, (req, res) => {
    const c = loadContest(req);
    if (c.type !== 'squares') throw badRequest('Manual entries are only for squares pools');
    if (c.status === 'final') throw conflict('This pool is final');
    const b = req.body || {};
    const total = c.settings.grid ** 2;
    const squares = [...new Set((b.squares || []).map(Number))];
    if (!squares.length || squares.some((i) => !Number.isInteger(i) || i < 0 || i >= total)) throw badRequest('Select at least one valid square');
    const fullName = v.str(b.fullName, 'Full name', { min: 2, max: 80, required: true });
    const phone = b.phone ? v.phone(b.phone, 'Phone number', false) : '';
    const email = v.email(b.email, 'Email', false);
    const player = pickPlayer(req.tenant.id, b, null);
    const method = v.oneOf(b.paymentMethod || 'cash', 'Payment method', ['venmo', 'cash', 'other']);
    const paid = Boolean(b.paid);
    const price = c.settings.price_cents;
    let order;
    const rev = db.tx(() => {
      const taken = squares.filter((i) => db.get('SELECT 1 FROM reservations WHERE contest_id = ? AND square_idx = ? AND released_at IS NULL', c.id, i));
      if (taken.length) throw conflict(`Already reserved: ${taken.map((i) => `#${i + 1}`).join(', ')}`, { taken });
      const o = db.run(`INSERT INTO orders(contest_id, reference, full_name, phone, email, player_name, player_id, player_number, display_name, payment_method, amount_cents, source)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'admin')`, c.id, makeReference(), fullName, phone, email, player.player_name, player.player_id, player.player_number, privacyName(fullName), method, price * squares.length);
      try {
        for (const i of squares) db.run('INSERT INTO reservations(contest_id, order_id, square_idx, amount_cents, payment_status, paid_at) VALUES (?,?,?,?,?,?)', c.id, o.id, i, price, paid ? 'paid' : 'unpaid', paid ? nowIso() : null);
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('A square was just taken');
        throw err;
      }
      order = db.get('SELECT * FROM orders WHERE id = ?', o.id);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'manual_reservation', target: `order:${o.id}`, details: { squares, paid }, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    afterGameChange(db, c.id, { publishAlways: false });
    res.status(201).json({ ok: true, reference: order.reference });
  });

  // ---------- Digits ----------
  r.post('/t/:t/c/:id/digits', member, (req, res) => {
    const c = loadContest(req);
    if (c.type !== 'squares') throw badRequest('Digits only apply to squares pools');
    if (c.settings.digits?.published_at) throw conflict('Digits are already published and locked');
    if (req.body?.confirm !== true) throw badRequest('Confirm publishing the digits — they cannot be changed afterwards');
    if (c.status === 'open' && req.body?.allowWhileOpen !== true) throw conflict('Close the board to new entries before publishing digits (or confirm an early publish).', { needsOpenConfirm: true });
    const digits = drawDigits(c.settings, contestGames(db, c.id));
    const rev = db.tx(() => {
      const fresh = getContestById(db, c.id);
      if (fresh.settings.digits?.published_at) throw conflict('Digits are already published and locked');
      saveSettings(db, c.id, { ...fresh.settings, digits });
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'digits_published', details: digits, ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    afterGameChange(db, c.id);
    res.json({ ok: true, digits });
  });

  // ---------- Games / scoring ----------
  r.put('/t/:t/c/:id/games', member, async (req, res) => {
    const c = loadContest(req);
    if (c.status === 'final') throw conflict('This pool is final');
    if (c.type === 'pickem' && db.get('SELECT COUNT(*) n FROM pickem_entries WHERE contest_id = ? AND released_at IS NULL', c.id).n) throw conflict('Games cannot be changed after entries are submitted');
    if (c.settings.digits?.games) throw conflict('Each game already has its own drawn numbers, so the games can no longer change');
    const rows = await resolveGames(c.type, req.body?.games || []);
    if (c.is_demo) for (const g of rows) Object.assign(g, { provider: 'sim', league: null, event_id: null, state: 'pre', period: 0, home_score: 0, away_score: 0, home_lines: '[]', away_lines: '[]' });
    const rev = db.tx(() => {
      db.run('DELETE FROM results WHERE contest_id = ?', c.id);
      db.run('DELETE FROM games WHERE contest_id = ?', c.id);
      insertGames(db, c.id, rows);
      audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'games_set', details: rows.map((g) => ({ provider: g.provider, event: g.event_id, name: g.name })), ip: req.ip });
      return bumpRevision(db, c.id);
    });
    notifyContest(c.id, rev);
    afterGameChange(db, c.id);
    res.json({ games: contestGames(db, c.id) });
  });

  r.patch('/t/:t/c/:id/games/:gid', member, (req, res) => {
    const c = loadContest(req);
    const g = contestGames(db, c.id).find((x) => x.id === Number(req.params.gid));
    if (!g) throw notFound('Game not found');
    const b = req.body || {};
    if (g.provider === 'espn' && b.override !== true) throw conflict('This game updates automatically from the live feed. Switch it to manual scoring to override.', { needsOverride: true });
    const lines = (arr, label) => {
      if (!Array.isArray(arr) || arr.length > 6) throw badRequest(`${label} scores must be a list of up to 6 periods`);
      return arr.map((x, i) => v.int(x === '' || x == null ? 0 : x, `${label} period ${i + 1}`, { min: 0, max: 99 }));
    };
    const homeLines = lines(b.homeLines ?? g.homeLines, 'Home');
    const awayLines = lines(b.awayLines ?? g.awayLines, 'Away');
    const state = v.oneOf(b.state || g.state, 'Game state', ['pre', 'in', 'half', 'post', 'canceled']);
    const period = v.int(b.period ?? Math.max(homeLines.length, awayLines.length), 'Period', { min: 0, max: 6 });
    const fields = {
      state, period, clock: v.str(b.clock, 'Clock', { max: 10 }),
      detail: state === 'post' ? 'Final' : state === 'half' ? 'Halftime' : state === 'pre' ? 'Scheduled' : `${['1st', '2nd', '3rd', '4th', 'OT', '2OT'][Math.max(0, period - 1)]} Quarter`,
      home_lines: JSON.stringify(homeLines), away_lines: JSON.stringify(awayLines),
      home_score: homeLines.reduce((a, x) => a + x, 0), away_score: awayLines.reduce((a, x) => a + x, 0),
    };
    if (b.override === true && g.provider === 'espn') db.run("UPDATE games SET provider = 'manual' WHERE id = ?", g.id);
    updateGame(db, g.id, fields);
    audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'score_entered', target: `game:${g.id}`, details: { homeLines, awayLines, state }, ip: req.ip });
    afterGameChange(db, c.id);
    res.json({ game: contestGames(db, c.id).find((x) => x.id === g.id) });
  });

  r.post('/t/:t/c/:id/games/refresh', member, async (req, res) => {
    const c = loadContest(req);
    const n = (await pollOnce(db, { force: true, contestId: c.id })) + (await autoLinkOnce(db, { force: true }));
    afterGameChange(db, c.id);
    res.json({ updated: n, games: contestGames(db, c.id) });
  });

  r.post('/t/:t/c/:id/results/:key/paid-out', member, (req, res) => {
    const c = loadContest(req);
    const paid = Boolean(req.body?.paid);
    const n = db.run('UPDATE results SET paid_out_at = ? WHERE contest_id = ? AND period_key = ?', paid ? nowIso() : null, c.id, String(req.params.key)).changes;
    if (!n) throw notFound('Result not found');
    audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: paid ? 'payout_marked_paid' : 'payout_marked_unpaid', target: req.params.key, ip: req.ip });
    res.json({ ok: true });
  });

  // ---------- Scoring audit / verification ----------
  r.get('/t/:t/c/:id/scoring-audit', member, (req, res) => {
    const c = loadContest(req);
    res.json({ results: scoringAudit(db, c), feed: feedHealth(), games: contestGames(db, c.id).map(({ sim, ...g }) => g) });
  });

  r.post('/t/:t/c/:id/verify', member, async (req, res) => {
    const c = loadContest(req);
    await pollOnce(db, { force: true, contestId: c.id }).catch(() => 0);
    const out = await verifyContest(db, c.id, { force: true });
    audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'verify_requested', details: out, ip: req.ip });
    res.json(out);
  });

  r.post('/t/:t/c/:id/results/:key/approve', member, (req, res) => {
    const c = loadContest(req);
    if (req.body?.confirm !== true) throw badRequest('Confirm you checked the official score');
    const note = v.str(req.body?.note, 'Note', { max: 300 });
    const n = db.run("UPDATE results SET verify_status = 'manual', verified_at = ? WHERE contest_id = ? AND period_key = ? AND verify_status IN ('pending','mismatch')", nowIso(), c.id, String(req.params.key)).changes;
    if (!n) throw notFound('Nothing to approve');
    audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'result_approved_manually', target: req.params.key, details: { note }, ip: req.ip });
    afterGameChange(db, c.id);
    res.json({ ok: true });
  });

  // ---------- Demo / simulation ----------
  r.post('/t/:t/c/:id/demo-copy', member, (req, res) => {
    const c = loadContest(req);
    const slug = uniqueSlug(db, req.tenant.id, `${c.slug}-demo`);
    const games = contestGames(db, c.id);
    const id = db.tx(() => {
      const settings = { ...c.settings, digits: { top: null, left: null, published_at: null }, notify_admin_email: '' };
      const n = db.run("INSERT INTO contests(tenant_id, slug, type, title, status, is_demo, settings) VALUES (?,?,?,?, 'open', 1, ?)",
        req.tenant.id, slug, c.type, `${c.title} (Demo)`.slice(0, 80), JSON.stringify(settings));
      insertGames(db, n.id, games.map((g, i) => ({
        provider: 'sim', league: null, event_id: null, sort_order: i, name: g.name, start_time: g.startTime, venue: g.venue, broadcast: g.broadcast,
        home: JSON.stringify(g.home), away: JSON.stringify(g.away), state: 'pre', period: 0, clock: '', detail: 'Simulated game', home_score: 0, away_score: 0, home_lines: '[]', away_lines: '[]',
      })));
      audit(db, { tenantId: req.tenant.id, contestId: n.id, actor: actorOf(req), action: 'demo_created', details: { from: c.id }, ip: req.ip });
      return n.id;
    });
    res.status(201).json({ contest: adminContest(db, req.tenant, getContestById(db, id)) });
  });

  r.post('/t/:t/c/:id/sim', member, (req, res) => {
    const c = loadContest(req);
    const action = String(req.body?.action || '');
    if (action === 'fill') fillDemo(db, c, actorOf(req), v.int(req.body?.pct ?? 85, 'Fill %', { min: 1, max: 100 }));
    else if (action === 'clear') clearDemo(db, c, actorOf(req));
    else simAction(db, c, req.body || {}, actorOf(req));
    res.json({ ok: true, games: contestGames(db, c.id) });
  });

  // ---------- Export & audit ----------
  r.get('/t/:t/c/:id/export.csv', member, (req, res) => {
    const c = loadContest(req);
    const history = req.query.history === '1';
    const rows = c.type === 'squares'
      ? db.all(`SELECT r.square_idx + 1 item, r.amount_cents, r.payment_status, r.created_at, r.paid_at, r.released_at, r.release_reason,
          o.reference, o.full_name, o.phone, o.email, o.player_name, o.player_number, o.payment_method, o.notes, o.source
          FROM reservations r JOIN orders o ON o.id = r.order_id WHERE r.contest_id = ? ${history ? '' : 'AND r.released_at IS NULL'} ORDER BY r.square_idx`, c.id)
      : db.all(`SELECT e.entry_name item, e.amount_cents, e.payment_status, e.created_at, e.paid_at, e.released_at, e.release_reason,
          o.reference, o.full_name, o.phone, o.email, o.player_name, o.player_number, o.payment_method, o.notes, o.source
          FROM pickem_entries e JOIN orders o ON o.id = e.order_id WHERE e.contest_id = ? ${history ? '' : 'AND e.released_at IS NULL'} ORDER BY e.id`, c.id);
    const head = [c.type === 'squares' ? 'Square' : 'Entry', 'Reference', 'Full name', 'Phone', 'Email', c.settings.collect.player_label, 'Player #', 'Method', 'Amount', 'Status', 'Reserved (UTC)', 'Paid (UTC)', 'Source', 'Notes'];
    if (history) head.push('Released (UTC)', 'Release reason');
    const lines = [head.map(csvCell).join(',')];
    for (const x of rows) {
      const cells = [x.item, x.reference, x.full_name, x.phone, x.email, x.player_name, x.player_number, x.payment_method, (x.amount_cents / 100).toFixed(2), x.payment_status, x.created_at, x.paid_at || '', x.source, x.notes];
      if (history) cells.push(x.released_at || '', x.release_reason || '');
      lines.push(cells.map(csvCell).join(','));
    }
    audit(db, { tenantId: req.tenant.id, contestId: c.id, actor: actorOf(req), action: 'export_csv', details: { history }, ip: req.ip });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${c.slug}${history ? '-history' : ''}.csv"`, 'Cache-Control': 'no-store' });
    res.send(`\uFEFF${lines.join('\r\n')}\r\n`);
  });

  r.get('/t/:t/c/:id/audit', member, (req, res) => {
    const c = loadContest(req);
    const log = db.all('SELECT actor, action, target, details, created_at FROM audit_log WHERE contest_id = ? ORDER BY id DESC LIMIT 300', c.id);
    res.json({ log: log.map((a) => ({ ...a, subject: describeTarget(db, c, a.target) })) });
  });

  // Owners only: everyone who has entered any of this team's pools, for future outreach.
  r.get('/t/:t/contributors', owner, (req, res) => {
    const orders = db.all(`SELECT o.id, o.full_name, o.email, o.phone, o.contest_id, o.created_at,
        (SELECT COALESCE(SUM(amount_cents), 0) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL AND r.payment_status = 'paid')
          + (SELECT COALESCE(SUM(amount_cents), 0) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL AND e.payment_status = 'paid') AS paid_cents,
        (SELECT COALESCE(SUM(amount_cents), 0) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL AND r.payment_status = 'unpaid')
          + (SELECT COALESCE(SUM(amount_cents), 0) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL AND e.payment_status = 'unpaid') AS owed_cents,
        (SELECT COUNT(*) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL)
          + (SELECT COUNT(*) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL) AS items,
        (SELECT COALESCE(SUM(amount_cents), 0) FROM results x WHERE x.winner_order_id = o.id) AS won_cents
      FROM orders o JOIN contests c ON c.id = o.contest_id
      WHERE c.tenant_id = ? AND c.is_demo = 0 AND o.source != 'demo' ORDER BY o.created_at`, req.tenant.id);
    const people = new Map();
    for (const o of orders) {
      const phone = String(o.phone || '').replace(/\D/g, '').slice(-10);
      const key = o.email ? `e:${o.email.toLowerCase()}` : phone ? `p:${phone}` : `n:${o.full_name.toLowerCase()}`;
      const p = people.get(key) || { name: o.full_name, email: '', phone: '', pools: new Set(), items: 0, spentCents: 0, owedCents: 0, wonCents: 0, firstSeen: o.created_at, lastSeen: o.created_at };
      p.name = o.full_name;
      if (o.email) p.email = o.email;
      if (o.phone) p.phone = o.phone;
      p.pools.add(o.contest_id);
      p.items += o.items;
      p.spentCents += o.paid_cents;
      p.owedCents += o.owed_cents;
      p.wonCents += o.won_cents;
      p.lastSeen = o.created_at;
      people.set(key, p);
    }
    const list = [...people.values()].map((p) => ({ ...p, pools: p.pools.size })).sort((a, b) => b.spentCents - a.spentCents || a.name.localeCompare(b.name));
    audit(db, { tenantId: req.tenant.id, actor: actorOf(req), action: 'contributors_viewed', ip: req.ip });
    res.json({ contributors: list });
  });

  return r;
}

export function platformRoutes(db) {
  const r = express.Router();
  r.use(requireAuth, requireCsrf, (req, _res, next) => next(req.user.isPlatformAdmin ? undefined : forbidden()));
  r.get('/tenants', (_req, res) => {
    res.json({
      tenants: db.all(`SELECT t.id, t.slug, t.name, t.status, t.created_at,
        (SELECT COUNT(*) FROM contests c WHERE c.tenant_id = t.id) contests,
        (SELECT GROUP_CONCAT(u.email, ', ') FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id AND m.role = 'owner') owners
        FROM tenants t ORDER BY t.created_at DESC`).map((t) => ({ ...t, adminUrl: tenantUrl(t.slug, '/admin') })),
    });
  });
  r.patch('/tenants/:id', (req, res) => {
    const status = v.oneOf(req.body?.status, 'Status', ['active', 'suspended']);
    db.run('UPDATE tenants SET status = ? WHERE id = ?', status, Number(req.params.id));
    audit(db, { tenantId: Number(req.params.id), actor: req.user.email, action: `tenant_${status}` });
    res.json({ ok: true });
  });
  return r;
}
