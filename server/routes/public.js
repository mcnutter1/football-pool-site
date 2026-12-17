import express from 'express';
import rateLimit from 'express-rate-limit';
import QRCode from 'qrcode';
import { config, tenantUrl } from '../config.js';
import {
  audit, bumpRevision, contestGames, entryDeadline, getContest, getContestById, isAcceptingEntries, notifyContest, pickemLocked,
} from '../lib/contests.js';
import { isBusy, isUniqueViolation } from '../db.js';
import { subscribe } from '../lib/events.js';
import { sendMail } from '../lib/mailer.js';
import { buildReceipt } from '../lib/notices.js';
import { pickemBoard } from '../lib/pickem.js';
import { publicPayout, submitChoice } from '../lib/payouts.js';
import { squaresBoard } from '../lib/squares.js';
import { publicTenant } from '../lib/tenants.js';
import { poolLeaderboard, publicRoster, resolvePlayer } from '../lib/players.js';
import { DEFAULT_PREFS, normalizeSubscription, saveSubscription, sendTest, vapidKeys } from '../lib/push.js';
import { conflict, badRequest, notFound, makeReference, money, privacyName, v, HttpError, nowIso } from '../lib/util.js';

export function loadPublic(db, req, { allowDraft = true } = {}) {
  const tenant = db.get("SELECT * FROM tenants WHERE slug = ? AND status = 'active'", String(req.params.t || '').toLowerCase());
  if (!tenant) throw notFound('Organization not found');
  let contest = null;
  let isAdmin = false;
  if (req.user) isAdmin = req.user.isPlatformAdmin || Boolean(db.get('SELECT 1 FROM memberships WHERE user_id=? AND tenant_id=?', req.user.id, tenant.id));
  if (req.params.c) {
    contest = getContest(db, tenant.id, String(req.params.c).toLowerCase());
    if (!contest || contest.status === 'archived' || (contest.status === 'draft' && !(allowDraft && isAdmin))) throw notFound('Pool not found');
  }
  return { tenant, contest, isAdmin };
}

export function publicContest(contest, tenant) {
  const s = contest.settings;
  const base = {
    id: contest.id,
    slug: contest.slug,
    title: contest.title,
    type: contest.type,
    status: contest.status,
    isDemo: contest.is_demo,
    subtitle: s.subtitle,
    description: s.description,
    rules: s.rules,
    priceCents: s.price_cents,
    deadline: s.deadline,
    showNames: s.show_names,
    showPaid: s.show_paid,
    showPlayer: s.show_player,
    showLeaderboard: s.show_leaderboard,
    collect: s.collect,
    privacyNotice: s.privacy_notice,
    payment: {
      methods: s.payment.methods,
      venmoHandle: s.payment.venmo_handle,
      venmoLast4: s.payment.venmo_last4 || '',
      venmoQr: s.payment.venmo_qr,
      cashInstructions: s.payment.cash_instructions,
      otherLabel: s.payment.other_label,
      otherInstructions: s.payment.other_instructions,
    },
    url: tenantUrl(tenant.slug, `/${contest.slug}`),
    payouts: s.payouts,
  };
  if (contest.type === 'squares') {
    Object.assign(base, { grid: s.grid, maxPerOrder: s.max_per_order, topLabel: s.top_label, leftLabel: s.left_label, topSide: s.top_side });
  } else {
    Object.assign(base, { scoring: s.scoring, tiebreaker: s.tiebreaker });
  }
  return base;
}

export function buildBoard(db, tenant, contest, { deviceId, admin = false } = {}) {
  const games = contestGames(db, contest.id);
  const acc = isAcceptingEntries(contest, games);
  const data = contest.type === 'squares' ? squaresBoard(db, contest, { deviceId, admin }) : pickemBoard(db, contest, { deviceId, admin });
  if (data.game?.sim) delete data.game.sim;
  return {
    revision: contest.revision,
    tenant: publicTenant(tenant),
    contest: publicContest(contest, tenant),
    accepting: acc.ok,
    entryDeadline: entryDeadline(contest, games)?.toISOString() || null,
    acceptingReason: acc.ok ? null : acc.reason,
    roster: contest.settings.collect.player && acc.ok ? publicRoster(db, tenant.id) : [],
    serverTime: nowIso(),
    ...data,
  };
}

/** Retries a synchronous DB transaction on SQLITE_BUSY, then gives a retryable 503. */
function withBusyRetry(fn, attempts = 3) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (err) {
      if (isBusy(err) && i < attempts - 1) continue;
      if (isBusy(err)) throw new HttpError(503, 'The board is busy — please try again in a moment.');
      throw err;
    }
  }
}

function participant(db, contest, b) {
  const s = contest.settings;
  if (b.confirm !== true) throw badRequest('Please confirm your entry details');
  const fullName = v.str(b.fullName, 'Full name', { min: 2, max: 80, required: true });
  if (!/\s/.test(fullName)) throw badRequest('Please enter your first and last name', { field: 'Full name' });
  const phone = s.collect.phone ? v.phone(b.phone, 'Phone number', true) : '';
  let player = { player_id: null, player_name: '', player_number: '' };
  if (s.collect.player) {
    if (b.playerId) player = resolvePlayer(db, contest.tenant_id, b.playerId);
    else player.player_name = v.str(b.playerName, s.collect.player_label, { max: 60, required: true });
  }
  const email = s.collect.email === 'off' ? '' : v.email(b.email, 'Email', s.collect.email === 'required');
  const paymentMethod = String(b.paymentMethod || '');
  if (!s.payment.methods.includes(paymentMethod)) throw badRequest('Choose a payment method');
  const idem = typeof b.idempotencyKey === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(b.idempotencyKey) ? b.idempotencyKey : null;
  return { fullName, phone, ...player, email, paymentMethod, idem, displayName: privacyName(fullName) };
}

function orderPayload(db, contest, order) {
  const s = contest.settings;
  const squares = db.all('SELECT square_idx, payment_status FROM reservations WHERE order_id = ? AND released_at IS NULL ORDER BY square_idx', order.id);
  const entries = db.all('SELECT id, entry_name, payment_status FROM pickem_entries WHERE order_id = ? AND released_at IS NULL', order.id);
  return {
    reference: order.reference,
    displayName: order.display_name,
    amountCents: order.amount_cents,
    paymentMethod: order.payment_method,
    createdAt: order.created_at,
    squares: squares.map((r) => ({ idx: r.square_idx, number: r.square_idx + 1, paid: r.payment_status === 'paid' })),
    entries: entries.map((e) => ({ id: e.id, name: e.entry_name, paid: e.payment_status === 'paid' })),
    memo: `${contest.title} ${order.reference}`.slice(0, 60),
    venmoHandle: s.payment.venmo_handle,
  };
}

async function sendReceipt(db, tenant, contest, order) {
  const s = contest.settings;
  const p = orderPayload(db, contest, order);
  const what = contest.type === 'squares'
    ? `Square${p.squares.length > 1 ? 's' : ''}: ${p.squares.map((x) => `#${x.number}`).join(', ')}`
    : `Entry: ${p.entries.map((e) => e.name).join(', ')}`;
  // Only people who are still admins of this team receive entry alerts.
  const ids = (s.notify_user_ids || []).map(Number).filter(Number.isInteger);
  const recipients = new Set(ids.length ? db.all(`SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id
    WHERE m.tenant_id = ? AND u.id IN (${ids.map(() => '?').join(',')})`, tenant.id, ...ids).map((r) => r.email.toLowerCase()) : []);
  if (s.notify_admin_email) recipients.add(s.notify_admin_email.toLowerCase());
  // Buyers' replies go to the pool's alert recipients, or the team owners if none are set.
  const replyTo = recipients.size ? [...recipients] : db.all(`SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id
    WHERE m.tenant_id = ? AND m.role = 'owner' AND u.disabled_at IS NULL ORDER BY u.id`, tenant.id).map((r) => r.email.toLowerCase());
  if (order.email) {
    const items = db.all(`SELECT * FROM ${contest.type === 'squares' ? 'reservations' : 'pickem_entries'} WHERE order_id = ? AND released_at IS NULL ORDER BY id`, order.id);
    const mail = buildReceipt({ tenant, contest, order, items });
    await sendMail(db, {
      to: order.email, subject: mail.subject, text: mail.text, html: mail.html, replyTo: replyTo.slice(0, 5),
      tenantId: tenant.id, contestId: contest.id, orderId: order.id, kind: 'receipt', track: true,
    });
  }
  for (const to of recipients) {
    await sendMail(db, {
      to,
      subject: `New ${contest.title} reservation ${order.reference}`,
      text: `${order.full_name} (${order.phone}) reserved ${what} — ${money(order.amount_cents)} via ${order.payment_method}.\nPlayer: ${order.player_number ? `#${order.player_number} ` : ''}${order.player_name}`,
      heading: tenant.name, replyTo: order.email || null,
      tenantId: tenant.id, contestId: contest.id, kind: 'admin_alert',
    });
  }
}

export function publicRoutes(db) {
  const r = express.Router();
  const skip = () => config.isTest;
  const writeLimiter = rateLimit({ windowMs: 60_000, limit: 20, skip, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts — please wait a minute.' } });
  const claimLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, skip, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many lookups — try again later.' } });

  // Winner's private prize link (token in the path; see lib/payouts.js).
  r.get('/payout/:token', claimLimiter, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(publicPayout(db, req.params.token));
  });
  r.post('/payout/:token', writeLimiter, async (req, res) => {
    res.json(await submitChoice(db, req.params.token, req.body || {}));
  });

  r.get('/t/:t', (req, res) => {
    const { tenant, isAdmin } = loadPublic(db, req);
    const rows = db.all(`SELECT * FROM contests WHERE tenant_id = ? AND status IN (${isAdmin ? "'draft'," : ''}'open','closed','final') ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'closed' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, created_at DESC`, tenant.id);
    const contests = rows.map((row) => {
      const c = getContestById(db, row.id);
      const games = contestGames(db, c.id);
      const g = games[0] || null;
      const sold = c.type === 'squares'
        ? db.get('SELECT COUNT(*) n FROM reservations WHERE contest_id = ? AND released_at IS NULL', c.id).n
        : db.get('SELECT COUNT(*) n FROM pickem_entries WHERE contest_id = ? AND released_at IS NULL', c.id).n;
      return {
        slug: c.slug, title: c.title, type: c.type, status: c.status, isDemo: c.is_demo, subtitle: c.settings.subtitle,
        priceCents: c.settings.price_cents, sold, total: c.type === 'squares' ? c.settings.grid ** 2 : null,
        gameCount: games.length, game: g ? { name: g.name, startTime: g.startTime, state: g.state, home: g.home, away: g.away, homeScore: g.homeScore, awayScore: g.awayScore, detail: g.detail } : null,
        url: tenantUrl(tenant.slug, `/${c.slug}`),
      };
    });
    res.json({ tenant: publicTenant(tenant), contests, isAdmin });
  });

  r.get('/t/:t/c/:c', (req, res) => {
    const { tenant, contest, isAdmin } = loadPublic(db, req);
    res.set('Cache-Control', 'no-store');
    res.json({ ...buildBoard(db, tenant, contest, { deviceId: req.deviceId }), viewerIsAdmin: isAdmin });
  });

  r.get('/t/:t/c/:c/leaderboard', (req, res) => {
    const { contest } = loadPublic(db, req);
    if (!contest.settings.show_leaderboard) throw notFound('The leaderboard is turned off for this pool');
    res.set('Cache-Control', 'no-store');
    res.json({ players: poolLeaderboard(db, contest) });
  });

  r.get('/t/:t/c/:c/events', (req, res) => {
    const { contest } = loadPublic(db, req);
    subscribe(`c:${contest.id}`, req, res, { revision: contest.revision });
  });

  // Venmo "pay" QR built from the pool's own handle; only amount and note come from the query.
  r.get('/t/:t/c/:c/venmo-qr.svg', async (req, res) => {
    const { contest } = loadPublic(db, req);
    const handle = contest.settings.payment.venmo_handle;
    if (!handle) throw notFound('No Venmo handle');
    const q = new URLSearchParams({ txn: 'pay' });
    const cents = Number(req.query.amount);
    if (Number.isInteger(cents) && cents > 0 && cents <= 10_000_00) q.set('amount', (cents / 100).toFixed(2));
    const note = String(req.query.note || '').slice(0, 60);
    if (note) q.set('note', note);
    const svg = await QRCode.toString(`https://venmo.com/${encodeURIComponent(handle)}?${q}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0074DE', light: '#FFFFFF' } });
    res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=600' }).send(svg);
  });

  r.get('/t/:t/c/:c/qr.svg', async (req, res) => {
    const { tenant, contest } = loadPublic(db, req);
    const svg = await QRCode.toString(tenantUrl(tenant.slug, `/${contest.slug}`), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' }).send(svg);
  });

  // ---------- Push notifications ----------
  r.get('/push/key', (_req, res) => res.json({ publicKey: vapidKeys().publicKey }));

  r.get('/t/:t/c/:c/push', (req, res) => {
    const { contest } = loadPublic(db, req);
    const endpoint = String(req.query.endpoint || '');
    const row = endpoint && db.get('SELECT prefs, watch FROM push_subscriptions WHERE contest_id = ? AND endpoint = ?', contest.id, endpoint);
    res.json({ subscribed: Boolean(row), prefs: row ? { ...DEFAULT_PREFS, ...JSON.parse(row.prefs) } : DEFAULT_PREFS });
  });

  r.post('/t/:t/c/:c/push', writeLimiter, (req, res) => {
    const { contest } = loadPublic(db, req, { allowDraft: false });
    const sub = normalizeSubscription(req.body);
    if (db.get('SELECT COUNT(*) n FROM push_subscriptions WHERE contest_id = ?', contest.id).n >= 5000) throw conflict('This pool has reached its alert limit');
    saveSubscription(db, contest.id, req.deviceId, sub);
    res.json({ ok: true, prefs: sub.prefs });
  });

  r.post('/t/:t/c/:c/push/unsubscribe', (req, res) => {
    const { contest } = loadPublic(db, req);
    db.run('DELETE FROM push_subscriptions WHERE contest_id = ? AND endpoint = ?', contest.id, String(req.body?.endpoint || ''));
    res.json({ ok: true });
  });

  r.post('/t/:t/c/:c/push/test', writeLimiter, async (req, res) => {
    const { contest } = loadPublic(db, req);
    const row = db.get('SELECT * FROM push_subscriptions WHERE contest_id = ? AND endpoint = ? AND device_id = ?', contest.id, String(req.body?.endpoint || ''), req.deviceId);
    if (!row) throw notFound('Turn on alerts first');
    res.json({ ok: await sendTest(db, row, contest) });
  });

  r.get('/t/:t/c/:c/mine', (req, res) => {
    const { contest } = loadPublic(db, req);
    const orders = db.all(`SELECT o.* FROM orders o JOIN order_devices d ON d.order_id = o.id
      WHERE o.contest_id = ? AND d.device_id = ? ORDER BY o.id DESC`, contest.id, req.deviceId);
    res.json({ orders: orders.map((o) => orderPayload(db, contest, o)).filter((o) => o.squares.length || o.entries.length) });
  });

  r.post('/t/:t/c/:c/reservations', writeLimiter, (req, res) => {
    const { tenant, contest } = loadPublic(db, req, { allowDraft: false });
    if (contest.type !== 'squares') throw badRequest('This pool does not use squares');
    const b = req.body || {};
    const s = contest.settings;
    const total = s.grid * s.grid;
    const raw = Array.isArray(b.squares) ? b.squares : [b.square];
    const squares = [...new Set(raw.map(Number))];
    if (!squares.length || squares.some((i) => !Number.isInteger(i) || i < 0 || i >= total)) throw badRequest('Select at least one valid square');
    if (squares.length > s.max_per_order) throw badRequest(`You can reserve up to ${s.max_per_order} squares at a time`);
    const p = participant(db, contest, b);

    const out = withBusyRetry(() => db.tx(() => {
      if (p.idem) {
        const existing = db.get('SELECT * FROM orders WHERE contest_id = ? AND idempotency_key = ?', contest.id, p.idem);
        if (existing) return { order: existing, replay: true };
      }
      const fresh = getContestById(db, contest.id);
      const acc = isAcceptingEntries(fresh, contestGames(db, contest.id));
      if (!acc.ok) throw conflict(acc.reason, { closed: true });
      const ph = squares.map(() => '?').join(',');
      const taken = db.all(`SELECT square_idx FROM reservations WHERE contest_id = ? AND released_at IS NULL AND square_idx IN (${ph})`, contest.id, ...squares).map((x) => x.square_idx);
      if (taken.length) throw conflict(`Square${taken.length > 1 ? 's' : ''} ${taken.map((i) => `#${i + 1}`).join(', ')} ${taken.length > 1 ? 'were' : 'was'} just reserved by someone else. Please pick another.`, { taken });
      const price = fresh.settings.price_cents;
      const ord = db.run(`INSERT INTO orders(contest_id, reference, full_name, phone, email, player_name, player_id, player_number, display_name, payment_method, amount_cents, idempotency_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, contest.id, makeReference(), p.fullName, p.phone, p.email, p.player_name, p.player_id, p.player_number, p.displayName, p.paymentMethod, price * squares.length, p.idem);
      db.run('INSERT OR IGNORE INTO order_devices(order_id, device_id) VALUES (?,?)', ord.id, req.deviceId);
      try {
        for (const idx of squares) db.run('INSERT INTO reservations(contest_id, order_id, square_idx, amount_cents) VALUES (?,?,?,?)', contest.id, ord.id, idx, price);
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('One of those squares was just reserved by someone else. Please pick another.', { taken: [] });
        throw err;
      }
      audit(db, { tenantId: tenant.id, contestId: contest.id, actor: 'public', action: 'reservation_created', target: `order:${ord.id}`,
        details: { squares, method: p.paymentMethod, name: p.fullName, reference: db.get('SELECT reference FROM orders WHERE id = ?', ord.id).reference, amountCents: price * squares.length, player: p.player_name || null }, ip: req.ip });
      const revision = bumpRevision(db, contest.id);
      return { order: db.get('SELECT * FROM orders WHERE id = ?', ord.id), revision };
    }));
    if (out.replay) {
      db.run('INSERT OR IGNORE INTO order_devices(order_id, device_id) VALUES (?,?)', out.order.id, req.deviceId);
      return res.status(200).json({ order: orderPayload(db, contest, out.order) });
    }
    notifyContest(contest.id, out.revision);
    sendReceipt(db, tenant, contest, out.order).catch(() => {});
    res.status(201).json({ order: orderPayload(db, contest, out.order) });
  });

  r.post('/t/:t/c/:c/entries', writeLimiter, (req, res) => {
    const { tenant, contest } = loadPublic(db, req, { allowDraft: false });
    if (contest.type !== 'pickem') throw badRequest("This pool is not a pick'em");
    const b = req.body || {};
    const s = contest.settings;
    const games = contestGames(db, contest.id).filter((g) => g.state !== 'canceled');
    const p = participant(db, contest, b);
    const picks = b.picks && typeof b.picks === 'object' ? b.picks : {};
    const conf = b.confidence && typeof b.confidence === 'object' ? b.confidence : {};
    for (const g of games) {
      if (!['home', 'away'].includes(picks[g.id])) throw badRequest('Make a pick for every game');
    }
    if (s.scoring === 'confidence') {
      const vals = games.map((g) => Number(conf[g.id])).sort((a, b2) => a - b2);
      if (vals.some((x, i) => x !== i + 1)) throw badRequest(`Assign each confidence value 1–${games.length} exactly once`);
    }
    const tiebreaker = s.tiebreaker ? v.int(b.tiebreaker, 'Tiebreaker (total points)', { min: 0, max: 250 }) : null;
    const entryName = v.str(b.entryName, 'Entry name', { max: 40 }) || `${p.fullName.split(/\s+/)[0]}'s Picks`;

    const out = withBusyRetry(() => db.tx(() => {
      if (p.idem) {
        const existing = db.get('SELECT * FROM orders WHERE contest_id = ? AND idempotency_key = ?', contest.id, p.idem);
        if (existing) return { order: existing, replay: true };
      }
      const fresh = getContestById(db, contest.id);
      const freshGames = contestGames(db, contest.id);
      if (pickemLocked(fresh, freshGames)) throw conflict('Picks are locked — the first game has started.', { closed: true });
      const acc = isAcceptingEntries(fresh, freshGames);
      if (!acc.ok) throw conflict(acc.reason, { closed: true });
      const ord = db.run(`INSERT INTO orders(contest_id, reference, full_name, phone, email, player_name, player_id, player_number, display_name, payment_method, amount_cents, idempotency_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, contest.id, makeReference(), p.fullName, p.phone, p.email, p.player_name, p.player_id, p.player_number, p.displayName, p.paymentMethod, fresh.settings.price_cents, p.idem);
      db.run('INSERT OR IGNORE INTO order_devices(order_id, device_id) VALUES (?,?)', ord.id, req.deviceId);
      const e = db.run('INSERT INTO pickem_entries(contest_id, order_id, entry_name, tiebreaker, amount_cents) VALUES (?,?,?,?,?)',
        contest.id, ord.id, entryName, tiebreaker, fresh.settings.price_cents);
      for (const g of games) {
        db.run('INSERT INTO pickem_picks(entry_id, game_id, pick, confidence) VALUES (?,?,?,?)', e.id, g.id, picks[g.id], s.scoring === 'confidence' ? Number(conf[g.id]) : null);
      }
      audit(db, { tenantId: tenant.id, contestId: contest.id, actor: 'public', action: 'entry_created', target: `order:${ord.id}`,
        details: { entryName, tiebreaker, method: p.paymentMethod, name: p.fullName, reference: db.get('SELECT reference FROM orders WHERE id = ?', ord.id).reference, amountCents: fresh.settings.price_cents, player: p.player_name || null }, ip: req.ip });
      const revision = bumpRevision(db, contest.id);
      return { order: db.get('SELECT * FROM orders WHERE id = ?', ord.id), revision };
    }));
    if (out.replay) return res.status(200).json({ order: orderPayload(db, contest, out.order) });
    notifyContest(contest.id, out.revision);
    sendReceipt(db, tenant, contest, out.order).catch(() => {});
    res.status(201).json({ order: orderPayload(db, contest, out.order) });
  });

  r.post('/t/:t/c/:c/claim', claimLimiter, (req, res) => {
    const { contest } = loadPublic(db, req);
    const ref = String(req.body?.reference || '').trim().toUpperCase();
    const last4 = String(req.body?.phoneLast4 || '').replace(/\D/g, '');
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(ref) || last4.length !== 4) throw badRequest('Enter your reference (like ABCD-EFGH) and the last 4 digits of your phone');
    const order = db.get('SELECT * FROM orders WHERE contest_id = ? AND reference = ?', contest.id, ref);
    if (!order || order.phone.replace(/\D/g, '').slice(-4) !== last4) throw notFound('No matching reservation found');
    const fresh = db.run('INSERT OR IGNORE INTO order_devices(order_id, device_id) VALUES (?,?)', order.id, req.deviceId).changes;
    if (fresh) audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor: 'public', action: 'order_claimed', target: `order:${order.id}`, details: { name: order.full_name, reference: order.reference }, ip: req.ip });
    res.json({ ok: true, order: orderPayload(db, contest, order) });
  });

  return r;
}
