import { v, badRequest, parseJson, nowIso } from './util.js';
import { publish } from './events.js';

export const PAYMENT_METHODS = ['venmo', 'cash', 'other'];
export const SQUARE_PERIODS = [
  { key: 'q1', label: '1st Quarter', short: 'Q1', p: 1 },
  { key: 'q2', label: 'Halftime', short: 'Half', p: 2 },
  { key: 'q3', label: '3rd Quarter', short: 'Q3', p: 3 },
  { key: 'final', label: 'Final Score', short: 'Final', p: 4 },
];

export const DEFAULT_PRIVACY =
  'Your name, phone number and player name are only visible to team organizers and are used to confirm payment and contact winners. The public board shows only your first name and last initial. Records are deleted 90 days after the game.';

const common = () => ({
  subtitle: '',
  description: '',
  rules: '',
  price_cents: 0,
  deadline: null,
  show_names: true,
  show_paid: false,
  show_player: false,
  show_leaderboard: false,
  notify_buyers: true,
  payment: { methods: ['venmo', 'cash'], venmo_handle: '', venmo_last4: '', venmo_qr: null, cash_instructions: '', other_label: '', other_instructions: '' },
  collect: { phone: true, player: true, player_label: "Player's last name", email: 'optional' },
  privacy_notice: DEFAULT_PRIVACY,
  notify_admin_email: '',
  notify_user_ids: [],
});

export function defaultSettings(type) {
  if (type === 'pickem') {
    return {
      ...common(),
      scoring: 'straight',
      tiebreaker: true,
      lock_at: null,
      payouts: { mode: 'percent', basis: 'sold', pool_percent: 50, places: [60, 30, 10] },
    };
  }
  return {
    ...common(),
    grid: 10,
    max_per_order: 10,
    top_label: 'AWAY',
    left_label: 'HOME',
    top_side: 'away',
    payouts: { mode: 'percent', basis: 'full', pool_percent: 50, periods: { q1: 25, q2: 25, q3: 25, final: 25 }, unsold: 'rollover' },
    digits_mode: 'same',
    digits: { top: null, left: null, published_at: null },
  };
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch === undefined ? base : patch;
  const out = { ...(base || {}) };
  for (const [k, val] of Object.entries(patch)) {
    out[k] = val && typeof val === 'object' && !Array.isArray(val) && base?.[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
      ? deepMerge(base[k], val) : val;
  }
  return out;
}

/** Validates and merges an admin settings patch. Digits are never writable through this path. */
export function normalizeSettings(type, patch = {}, current = defaultSettings(type)) {
  const { digits: _ignored, ...safePatch } = patch || {};
  const s = deepMerge(current, safePatch);
  const out = { ...s };
  out.subtitle = v.str(s.subtitle, 'Subtitle', { max: 120 });
  out.description = v.text(s.description, 'Description', 4000);
  out.rules = v.text(s.rules, 'Rules', 6000);
  out.price_cents = v.cents(s.price_cents, 'Price');
  out.deadline = v.date(s.deadline, 'Deadline');
  out.show_names = Boolean(s.show_names);
  out.show_paid = Boolean(s.show_paid);
  out.show_player = Boolean(s.show_player);
  out.show_leaderboard = Boolean(s.show_leaderboard);
  out.notify_buyers = s.notify_buyers !== false;
  out.privacy_notice = v.text(s.privacy_notice, 'Privacy notice', 1500) || DEFAULT_PRIVACY;
  out.notify_admin_email = s.notify_admin_email ? v.email(s.notify_admin_email, 'Notification email', false) : '';
  out.notify_user_ids = [...new Set((Array.isArray(s.notify_user_ids) ? s.notify_user_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);

  const p = s.payment || {};
  const methods = Array.isArray(p.methods) ? [...new Set(p.methods)].filter((m) => PAYMENT_METHODS.includes(m)) : ['cash'];
  if (!methods.length) throw badRequest('Choose at least one payment method');
  out.payment = {
    methods,
    venmo_handle: v.str(p.venmo_handle, 'Venmo handle', { max: 40 }).replace(/^@/, ''),
    venmo_last4: String(p.venmo_last4 ?? '').replace(/\D/g, ''),
    venmo_qr: typeof p.venmo_qr === 'string' && /^\/media\/t\d+\/[A-Za-z0-9_-]+\.(png|jpg|gif|webp)$/.test(p.venmo_qr) ? p.venmo_qr : null,
    cash_instructions: v.text(p.cash_instructions, 'Cash instructions', 1000),
    other_label: v.str(p.other_label, 'Other payment label', { max: 40 }),
    other_instructions: v.text(p.other_instructions, 'Other payment instructions', 1000),
  };
  if (out.payment.venmo_handle && !/^[A-Za-z0-9_-]{2,40}$/.test(out.payment.venmo_handle)) throw badRequest('Venmo handle may only contain letters, numbers, - and _');
  if (out.payment.venmo_last4 && !/^\d{4}$/.test(out.payment.venmo_last4)) throw badRequest('Venmo phone digits must be exactly the last 4 digits');

  const c = s.collect || {};
  out.collect = {
    phone: c.phone !== false,
    player: c.player !== false,
    player_label: v.str(c.player_label, 'Player field label', { max: 40 }) || "Player's last name",
    email: ['off', 'optional', 'required'].includes(c.email) ? c.email : 'optional',
  };

  if (type === 'squares') {
    out.grid = v.oneOf(Number(s.grid), 'Grid size', [10, 5]);
    out.max_per_order = v.int(s.max_per_order, 'Max squares per checkout', { min: 1, max: 100 });
    out.top_label = v.str(s.top_label, 'Top axis label', { max: 32, required: true }).toUpperCase();
    out.left_label = v.str(s.left_label, 'Side axis label', { max: 32, required: true }).toUpperCase();
    out.top_side = v.oneOf(s.top_side, 'Top axis team', ['home', 'away']);
    const po = s.payouts || {};
    const periods = {};
    for (const { key } of SQUARE_PERIODS) periods[key] = po.mode === 'fixed' ? v.cents(po.periods?.[key] ?? 0, `${key} payout`) : v.num(po.periods?.[key] ?? 0, `${key} payout %`, { min: 0, max: 100 });
    out.payouts = {
      mode: v.oneOf(po.mode || 'percent', 'Payout mode', ['percent', 'fixed']),
      basis: v.oneOf(po.basis || 'sold', 'Payout basis', ['sold', 'full']),
      pool_percent: v.num(po.pool_percent ?? 50, 'Prize pool %', { min: 0, max: 100 }),
      periods,
      unsold: v.oneOf(po.unsold || 'rollover', 'Unsold square rule', ['rollover', 'house']),
    };
    if (out.payouts.mode === 'percent') {
      const sum = Object.values(periods).reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 100) > 0.01) throw badRequest(`Quarter payout percentages must add up to 100 (currently ${sum})`);
    }
    out.digits = current.digits || { top: null, left: null, published_at: null };
    out.digits_mode = v.oneOf(s.digits_mode || 'same', 'Numbers mode', ['same', 'per_game']);
    if (out.digits?.published_at && out.digits_mode !== (current.digits_mode || 'same')) throw badRequest('Numbers are already drawn — the numbers mode can no longer change');
  } else {
    out.scoring = v.oneOf(s.scoring, 'Scoring', ['straight', 'confidence']);
    out.tiebreaker = Boolean(s.tiebreaker);
    out.lock_at = v.date(s.lock_at, 'Lock time');
    const po = s.payouts || {};
    const places = (Array.isArray(po.places) ? po.places : [100]).slice(0, 5).map((x, i) => v.num(x, `Place ${i + 1} %`, { min: 0, max: 100 }));
    const sum = places.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 100) > 0.01) throw badRequest(`Place payouts must add up to 100% (currently ${sum})`);
    out.payouts = {
      mode: 'percent',
      basis: v.oneOf(po.basis || 'sold', 'Payout basis', ['sold']),
      pool_percent: v.num(po.pool_percent ?? 50, 'Prize pool %', { min: 0, max: 100 }),
      places,
    };
  }
  return out;
}

export function hydrateContest(row) {
  if (!row) return null;
  return { ...row, is_demo: Boolean(row.is_demo), settings: { ...defaultSettings(row.type), ...parseJson(row.settings) } };
}

export function getContest(db, tenantId, slug) {
  return hydrateContest(db.get('SELECT * FROM contests WHERE tenant_id = ? AND slug = ?', tenantId, slug));
}
export function getContestById(db, id) {
  return hydrateContest(db.get('SELECT * FROM contests WHERE id = ?', id));
}

export function saveSettings(db, contestId, settings) {
  db.run('UPDATE contests SET settings = ?, updated_at = ? WHERE id = ?', JSON.stringify(settings), nowIso(), contestId);
}

/** Must be called inside the same transaction as the public-facing change. */
export function bumpRevision(db, contestId) {
  db.run('UPDATE contests SET revision = revision + 1 WHERE id = ?', contestId);
  return db.get('SELECT revision FROM contests WHERE id = ?', contestId).revision;
}

export function notifyContest(contestId, revision) {
  publish(`c:${contestId}`, { revision });
}

export function audit(db, { tenantId, contestId = null, actor, action, target = null, details = null, ip = null }) {
  db.run('INSERT INTO audit_log(tenant_id, contest_id, actor, action, target, details, ip) VALUES (?,?,?,?,?,?,?)',
    tenantId ?? null, contestId, actor, action, target, details == null ? null : JSON.stringify(details), ip);
}

export function hydrateGame(g) {
  if (!g) return null;
  return {
    id: g.id,
    provider: g.provider,
    league: g.league,
    eventId: g.event_id,
    name: g.name,
    startTime: g.start_time,
    venue: g.venue,
    broadcast: g.broadcast,
    home: parseJson(g.home),
    away: parseJson(g.away),
    state: g.state,
    period: g.period,
    clock: g.clock,
    detail: g.detail,
    homeScore: g.home_score,
    awayScore: g.away_score,
    homeLines: parseJson(g.home_lines, []),
    awayLines: parseJson(g.away_lines, []),
    sim: g.sim ? parseJson(g.sim, null) : null,
    autolink: g.autolink ? parseJson(g.autolink, null) : null,
    lastSyncedAt: g.last_synced_at,
  };
}

export function contestGames(db, contestId) {
  return db.all('SELECT * FROM games WHERE contest_id = ? ORDER BY sort_order, start_time, id', contestId).map(hydrateGame);
}

/** Suggested deadline: one hour before the first real kickoff. */
export function defaultDeadline(games = []) {
  const first = games.filter((g) => g.provider !== 'sim').map((g) => g.startTime || g.start_time).filter(Boolean).sort()[0];
  return first ? new Date(new Date(first).getTime() - 3600e3).toISOString() : null;
}

/** The entry cutoff: entries stop and squares numbers are drawn at this time. Demo pools have none. */
export function entryDeadline(contest, games = []) {
  if (contest.is_demo) return null;
  const d = contest.settings.deadline || defaultDeadline(games);
  return d ? new Date(d) : null;
}

export function isAcceptingEntries(contest, games = []) {
  if (contest.status !== 'open') return { ok: false, reason: 'This pool is not accepting entries right now.' };
  const dl = entryDeadline(contest, games);
  if (dl && dl <= new Date()) return { ok: false, reason: 'Entries are closed — the entry deadline has passed.' };
  if (contest.type === 'pickem' && pickemLocked(contest, games)) return { ok: false, reason: 'Picks are locked — the first game has started.' };
  return { ok: true };
}

export function pickemLockAt(contest, games) {
  if (contest.settings.lock_at) return contest.settings.lock_at;
  if (games.length && games.every((g) => g.provider === 'sim')) return null;
  return games.map((g) => g.startTime).filter(Boolean).sort()[0] || null;
}

export function pickemLocked(contest, games) {
  if (games.some((g) => g.state !== 'pre')) return true;
  const at = pickemLockAt(contest, games);
  return Boolean(at && new Date(at) <= new Date());
}
