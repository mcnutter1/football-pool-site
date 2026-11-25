// Independent verification of recorded winners against a second score source (ESPN core API),
// with a fresh re-pull of the primary feed on disagreement. Mismatches are never auto-paid.
import { audit, contestGames, getContestById } from './contests.js';
import { coreSnapshot, freshEvent } from './espn.js';
import { sendMail } from './mailer.js';
import { afterGameChange, toRow, updateGame } from './games.js';
import { parseJson, nowIso } from './util.js';

const PERIOD_N = { q1: 1, q2: 2, q3: 3, final: 4 };
const MAX_ATTEMPTS = 4;

/** Cumulative score at the end of a period from a snapshot, or null if that period isn't over in that source. */
export function scoreAt(snap, periodKey) {
  const p = PERIOD_N[periodKey];
  const done = snap.state === 'post' || (periodKey !== 'final' && (snap.period > p || (p === 2 && snap.state === 'half')));
  if (!done) return null;
  if (periodKey === 'final') return { home: snap.homeScore, away: snap.awayScore };
  const sum = (a) => a.slice(0, p).reduce((x, y) => x + (Number(y) || 0), 0);
  return { home: sum(snap.homeLines || []), away: sum(snap.awayLines || []) };
}

/** Internal consistency checks on a final game snapshot. */
export function consistencyIssues(snap) {
  const issues = [];
  if (snap.state === 'post') {
    const hs = (snap.homeLines || []).reduce((a, b) => a + b, 0);
    const as = (snap.awayLines || []).reduce((a, b) => a + b, 0);
    if (hs !== snap.homeScore) issues.push(`home line scores add to ${hs}, total says ${snap.homeScore}`);
    if (as !== snap.awayScore) issues.push(`away line scores add to ${as}, total says ${snap.awayScore}`);
  }
  if ([...(snap.homeLines || []), ...(snap.awayLines || [])].some((x) => x < 0)) issues.push('negative period score');
  return issues;
}

async function notifyMismatch(db, contest, label, detail) {
  const tenant = db.get('SELECT name FROM tenants WHERE id = ?', contest.tenant_id);
  const owners = db.all("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ? AND m.role = 'owner'", contest.tenant_id);
  const to = new Set([contest.settings.notify_admin_email, ...owners.map((o) => o.email)].filter(Boolean));
  for (const email of to) {
    await sendMail(db, {
      to: email,
      subject: `Action needed: score mismatch in ${contest.title} (${label})`,
      text: `Two score sources disagree for ${label} in ${tenant.name}'s ${contest.title}.\n\n${detail}\n\nThe winner is on hold. Open the pool's "Scoring audit" tab to review and approve once you've confirmed the official score.`,
      heading: tenant.name,
    }).catch(() => {});
  }
}

/**
 * Verify pending results for one contest. Returns { verified, mismatched, waiting }.
 */
export async function verifyContest(db, contestId, { force = false } = {}) {
  const contest = getContestById(db, contestId);
  const out = { verified: 0, mismatched: 0, waiting: 0 };
  if (!contest) return out;
  const pending = db.all(`SELECT * FROM results WHERE contest_id = ? AND verify_status ${force ? "IN ('pending','mismatch')" : "= 'pending'"}`, contestId);
  if (!pending.length) return out;
  const games = contestGames(db, contestId);
  const snaps = new Map();
  const snapFor = async (g) => {
    if (!snaps.has(g.id)) snaps.set(g.id, await coreSnapshot(g.league, g.event_id).catch((err) => ({ error: err.message })));
    return snaps.get(g.id);
  };
  const topSide = contest.settings.top_side;
  let needsRecompute = false;

  for (const r of pending) {
    let checks = [];
    if (contest.type === 'squares') {
      const [gid, pk] = r.period_key.includes(':') ? [Number(r.period_key.split(':')[0]), r.period_key.split(':')[1]] : [games[0]?.id, r.period_key];
      const g = games.find((x) => x.id === gid);
      if (!g || g.provider !== 'espn') { db.run("UPDATE results SET verify_status = 'manual', verified_at = ? WHERE id = ?", nowIso(), r.id); continue; }
      const data = parseJson(r.data);
      checks.push({ g, pk, primary: { top: data.top, left: data.left } });
    } else {
      // Pick'em standings depend on every game's final result.
      checks = games.filter((g) => g.provider === 'espn' && g.state === 'post').map((g) => ({ g, pk: 'final', primary: { top: g.awayScore, left: g.homeScore }, pickem: true }));
    }

    let ok = true;
    let wait = false;
    const detail = [];
    for (const c of checks) {
      const snap = await snapFor(c.g);
      if (snap.error) { wait = true; detail.push(`${c.g.name}: verification source unavailable (${snap.error})`); continue; }
      const at = scoreAt(snap, c.pk);
      if (!at) { wait = true; detail.push(`${c.g.name}: period not complete in verification source yet`); continue; }
      const second = c.pickem ? { top: at.away, left: at.home } : { top: topSide === 'home' ? at.home : at.away, left: topSide === 'home' ? at.away : at.home };
      const issues = consistencyIssues(snap);
      const match = second.top === c.primary.top && second.left === c.primary.left;
      detail.push({ game: c.g.name, period: c.pk, primary: c.primary, verification: second, issues });
      if (!match || issues.length) ok = false;
    }

    if (wait && ok) {
      db.run('UPDATE results SET verify_attempts = verify_attempts + 1, verify_detail = ? WHERE id = ?', JSON.stringify(detail), r.id);
      out.waiting++;
      continue;
    }
    if (ok) {
      db.run("UPDATE results SET verify_status = 'verified', verified_at = ?, verify_detail = ? WHERE id = ?", nowIso(), JSON.stringify({ source: 'espn-core', checks: detail }), r.id);
      audit(db, { tenantId: contest.tenant_id, contestId, actor: 'verifier', action: 'result_verified', target: r.period_key, details: detail });
      out.verified++;
      continue;
    }

    // Disagreement: re-pull the primary feed fresh. If it now agrees with the second source, adopt it and recompute.
    for (const c of checks) {
      const fresh = await freshEvent(c.g.league, c.g.event_id).catch(() => null);
      if (fresh && updateGame(db, c.g.id, toRow(fresh, { keepName: c.g.name }))) needsRecompute = true;
    }
    const attempts = r.verify_attempts + 1;
    if (attempts >= MAX_ATTEMPTS && !needsRecompute) {
      db.run("UPDATE results SET verify_status = 'mismatch', verify_attempts = ?, verify_detail = ? WHERE id = ?", attempts, JSON.stringify(detail), r.id);
      audit(db, { tenantId: contest.tenant_id, contestId, actor: 'verifier', action: 'result_mismatch', target: r.period_key, details: detail });
      notifyMismatch(db, contest, r.label, JSON.stringify(detail, null, 2));
      out.mismatched++;
    } else {
      db.run('UPDATE results SET verify_attempts = ?, verify_detail = ? WHERE id = ?', attempts, JSON.stringify(detail), r.id);
      out.waiting++;
    }
  }
  if (needsRecompute || out.verified) afterGameChange(db, contestId);
  return out;
}

let running = false;
export async function verifyAll(db) {
  if (running) return;
  running = true;
  try {
    const rows = db.all("SELECT DISTINCT contest_id FROM results WHERE verify_status = 'pending'");
    for (const { contest_id: id } of rows) await verifyContest(db, id).catch((e) => console.error('[verify]', e.message));
  } finally {
    running = false;
  }
}

export function startVerifier(db) {
  const t = setInterval(() => verifyAll(db), 30_000);
  t.unref();
  return t;
}

/** Full audit trail for every result: scores, numbers used, square, owner and verification. */
export function scoringAudit(db, contest) {
  const games = contestGames(db, contest.id);
  const d = contest.settings.digits || {};
  return db.all('SELECT r.*, o.full_name, o.reference FROM results r LEFT JOIN orders o ON o.id = r.winner_order_id WHERE r.contest_id = ? ORDER BY r.id', contest.id).map((r) => {
    const data = parseJson(r.data);
    const gid = r.period_key.includes(':') ? Number(r.period_key.split(':')[0]) : games[0]?.id;
    const g = games.find((x) => x.id === gid);
    const dg = d.games ? d.games[gid] : d;
    const grid = contest.settings.grid;
    const square = data.square;
    return {
      key: r.period_key, label: r.label, game: g ? { name: g.name, eventId: g.event_id, provider: g.provider } : null,
      scores: data.top != null ? { top: data.top, left: data.left, topDigit: data.top % 10, leftDigit: data.left % 10 } : null,
      position: square != null && grid ? { row: Math.floor(square / grid) + 1, col: (square % grid) + 1, square: square + 1 } : null,
      numbers: dg?.top ? { top: dg.top, left: dg.left } : null,
      winner: r.winner_name ? { name: r.full_name || r.winner_name, reference: r.reference } : null,
      rolled: Boolean(data.rolled), house: Boolean(data.house), amountCents: r.amount_cents,
      verify: { status: r.verify_status, at: r.verified_at, attempts: r.verify_attempts, detail: parseJson(r.verify_detail, null) },
      paidOutAt: r.paid_out_at,
    };
  });
}
