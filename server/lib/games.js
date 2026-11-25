import { config, tenantUrl } from '../config.js';
import { audit, bumpRevision, contestGames, getContestById, notifyContest } from './contests.js';
import { scoreboard, eventById, easternDate } from './espn.js';
import { sendMail } from './mailer.js';
import { computePickem, loadEntries, syncPickemResults } from './pickem.js';
import { activeReservations, computeSquares, syncSquaresResults } from './squares.js';
import { money, nowIso } from './util.js';

const FIELDS = ['name', 'start_time', 'venue', 'broadcast', 'home', 'away', 'state', 'period', 'clock', 'detail', 'home_score', 'away_score', 'home_lines', 'away_lines'];

/** Convert normalized provider data into DB columns. */
export function toRow(ev, { keepName = '' } = {}) {
  return {
    name: keepName || ev.notes || ev.name || '',
    start_time: ev.startTime || null,
    venue: ev.venue || '',
    broadcast: ev.broadcast || '',
    home: JSON.stringify(ev.home || {}),
    away: JSON.stringify(ev.away || {}),
    state: ev.state || 'pre',
    period: ev.period || 0,
    clock: ev.clock || '',
    detail: ev.detail || '',
    home_score: ev.homeScore || 0,
    away_score: ev.awayScore || 0,
    home_lines: JSON.stringify(ev.homeLines || []),
    away_lines: JSON.stringify(ev.awayLines || []),
  };
}

/** Writes changed game columns and bumps the contest revision in one transaction. Returns true if changed. */
export function updateGame(db, gameId, fields) {
  return db.tx(() => {
    const row = db.get('SELECT * FROM games WHERE id = ?', gameId);
    if (!row) return false;
    const changes = FIELDS.filter((f) => f in fields && fields[f] !== undefined && String(fields[f] ?? '') !== String(row[f] ?? ''));
    const extra = 'sim' in fields ? ', sim = ?' : '';
    if (!changes.length && !extra) return false;
    const sets = changes.map((f) => `${f} = ?`).join(', ');
    db.run(`UPDATE games SET ${sets ? sets + ', ' : ''}updated_at = ?${extra} WHERE id = ?`,
      ...changes.map((f) => fields[f]), nowIso(), ...(extra ? [fields.sim] : []), gameId);
    if (changes.length) bumpRevision(db, row.contest_id);
    return changes.length > 0;
  });
}

/** Recompute winners, persist results, finalize when the game(s) end, and notify browsers. */
export function afterGameChange(db, contestId, { publishAlways = true } = {}) {
  const contest = getContestById(db, contestId);
  if (!contest) return;
  const games = contestGames(db, contestId);
  let finalize = false;
  let winners = [];
  db.tx(() => {
    let changed = false;
    if (contest.type === 'squares') {
      const computed = computeSquares(contest.settings, games[0] || null, activeReservations(db, contestId));
      changed = syncSquaresResults(db, contest, computed);
      finalize = games[0]?.state === 'post' && computed.hasDigits && !contest.finalized_at;
      winners = computed.periods.filter((p) => p.winner).map((p) => ({ label: p.label, amount: p.amount, ...p.winner }));
    } else {
      const computed = computePickem(contest.settings, games, loadEntries(db, contestId));
      changed = syncPickemResults(db, contest, computed);
      finalize = computed.allFinal && !contest.finalized_at;
      winners = computed.rows.filter((r) => r.payout > 0).map((r) => ({ label: `Rank ${r.rank}`, amount: r.payout, name: r.display_name, email: r.email }));
    }
    if (finalize) {
      db.run("UPDATE contests SET status = 'final', finalized_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), contestId);
      audit(db, { tenantId: contest.tenant_id, contestId, actor: 'system', action: 'contest_finalized', details: { winners: winners.map(({ email, ...w }) => w) } });
    }
    if (changed || finalize) bumpRevision(db, contestId);
  });
  const rev = db.get('SELECT revision FROM contests WHERE id = ?', contestId).revision;
  if (publishAlways || finalize) notifyContest(contestId, rev);
  if (finalize && !contest.is_demo) notifyWinners(db, contest, winners).catch(() => {});
}

async function notifyWinners(db, contest, winners) {
  const tenant = db.get('SELECT slug, name, branding FROM tenants WHERE id = ?', contest.tenant_id);
  const url = tenantUrl(tenant.slug, `/${contest.slug}`);
  const seen = new Set();
  for (const w of winners) {
    if (!w.email || seen.has(w.email + w.label)) continue;
    seen.add(w.email + w.label);
    await sendMail(db, {
      to: w.email,
      subject: `You won ${w.label} — ${contest.title}`,
      text: `Congratulations ${w.name}!\n\nYour entry won ${w.label} in ${tenant.name}'s ${contest.title} for ${money(w.amount)}.\nThe organizers will reach out about your payout.\n\nSee the final board: ${url}`,
      heading: tenant.name,
    });
  }
}

// ---------------- Live score poller (ESPN) ----------------

function dueInterval(g, now) {
  if (g.state === 'in' || g.state === 'half') return config.livePollMs;
  if (!g.start_time) return 6 * 3600e3;
  const until = new Date(g.start_time).getTime() - now;
  if (until < 15 * 60e3) return 30e3;
  if (until < 24 * 3600e3) return 15 * 60e3;
  return 6 * 3600e3;
}

let polling = false;
export async function pollOnce(db, { force = false, contestId = null } = {}) {
  if (polling && !force) return 0;
  polling = true;
  let updated = 0;
  try {
    const now = Date.now();
    const rows = db.all(`SELECT g.id, g.contest_id, g.league, g.event_id, g.start_time, g.state, g.last_synced_at, g.name
      FROM games g JOIN contests c ON c.id = g.contest_id
      WHERE g.provider = 'espn' AND g.event_id IS NOT NULL AND c.status IN ('draft','open','closed')
        AND (g.state NOT IN ('post','canceled') OR ? = 1) ${contestId ? 'AND c.id = ?' : ''}`, force ? 1 : 0, ...(contestId ? [contestId] : []));
    const due = rows.filter((g) => force || !g.last_synced_at || now - new Date(g.last_synced_at).getTime() >= dueInterval(g, now));
    if (!due.length) return 0;

    const groups = new Map();
    for (const g of due) {
      const key = g.start_time ? `${g.league}|${easternDate(g.start_time)}` : `${g.league}|event`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(g);
    }
    const touched = new Set();
    for (const [key, list] of groups) {
      const [league, date] = key.split('|');
      let byId = new Map();
      if (date !== 'event') {
        try {
          const sb = await scoreboard(league, { dates: date }, Math.max(5000, config.livePollMs - 2000));
          byId = new Map(sb.events.map((e) => [e.eventId, e]));
        } catch (err) { console.warn('[poll]', err.message); }
      }
      for (const g of list) {
        let ev = byId.get(String(g.event_id));
        if (!ev) {
          try { ev = await eventById(league, g.event_id); } catch (err) { console.warn('[poll]', err.message); }
        }
        db.run('UPDATE games SET last_synced_at = ? WHERE id = ?', nowIso(), g.id);
        if (!ev) continue;
        if (updateGame(db, g.id, toRow(ev, { keepName: g.name }))) { updated++; touched.add(g.contest_id); }
      }
    }
    for (const cid of touched) afterGameChange(db, cid);
  } finally {
    polling = false;
  }
  return updated;
}

export function startPoller(db) {
  const t = setInterval(() => pollOnce(db).catch((e) => console.error('[poll]', e)), 5000);
  t.unref();
  return t;
}
