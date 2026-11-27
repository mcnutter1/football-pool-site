import { config, tenantUrl } from '../config.js';
import { audit, entryDeadline, bumpRevision, contestGames, getContestById, notifyContest, saveSettings } from './contests.js';
import { scoreboard, eventById, easternDate, nflConference } from './espn.js';
import { sendMail } from './mailer.js';
import { computePickem, loadEntries, syncPickemResults } from './pickem.js';
import { activeReservations, computeSquares, drawDigits, syncSquaresResults } from './squares.js';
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
      const computed = computeSquares(contest.settings, games, activeReservations(db, contestId));
      changed = syncSquaresResults(db, contest, computed);
      const done = games.length > 0 && games.every((g) => g.state === 'post' || g.state === 'canceled') && games.some((g) => g.state === 'post');
      finalize = done && computed.hasDigits && !contest.finalized_at;
      winners = computed.periods.filter((p) => p.winner).map((p) => ({ label: p.label, amount: p.amount, ...p.winner }));
    } else {
      const computed = computePickem(contest.settings, games, loadEntries(db, contestId));
      changed = syncPickemResults(db, contest, computed, games);
      finalize = computed.allFinal && !contest.finalized_at;
      winners = computed.rows.filter((r) => r.payout > 0).map((r) => ({ label: `Rank ${r.rank}`, amount: r.payout, name: r.display_name, email: r.email }));
    }
    // Winners are only final once every recorded result has been independently verified (or entered manually).
    const unverified = db.get("SELECT COUNT(*) n FROM results WHERE contest_id = ? AND verify_status IN ('pending','mismatch')", contestId).n;
    if (unverified) finalize = false;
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

/** At the entry deadline: lock open pools and draw squares numbers if the organizer hasn't. Drawn numbers are never redrawn. */
export function enforceDeadlines(db) {
  const changed = [];
  for (const row of db.all("SELECT id FROM contests WHERE status IN ('open','closed') AND is_demo = 0")) {
    const contest = getContestById(db, row.id);
    const games = contestGames(db, contest.id);
    const dl = entryDeadline(contest, games);
    if (!dl || dl > new Date()) continue;
    if (contest.status !== 'open' && (contest.type !== 'squares' || contest.settings.digits?.published_at)) continue;
    const rev = db.tx(() => {
      const fresh = getContestById(db, contest.id);
      const lock = fresh.status === 'open';
      const draw = fresh.type === 'squares' && !fresh.settings.digits?.published_at && ['open', 'closed'].includes(fresh.status);
      if (!lock && !draw) return null;
      if (draw) saveSettings(db, fresh.id, { ...fresh.settings, digits: drawDigits(fresh.settings, games) });
      if (lock) db.run("UPDATE contests SET status = 'closed', updated_at = ? WHERE id = ?", nowIso(), fresh.id);
      const after = getContestById(db, fresh.id);
      audit(db, { tenantId: fresh.tenant_id, contestId: fresh.id, actor: 'system', action: 'deadline_reached', details: { deadline: dl.toISOString(), locked: lock, digitsDrawn: draw } });
      if (draw) audit(db, { tenantId: fresh.tenant_id, contestId: fresh.id, actor: 'system', action: 'digits_published', details: after.settings.digits });
      return bumpRevision(db, fresh.id);
    });
    if (rev == null) continue;
    notifyContest(contest.id, rev);
    afterGameChange(db, contest.id);
    changed.push(contest.id);
  }
  return changed;
}

export function startPoller(db) {
  let ticks = 0;
  const t = setInterval(() => {
    pollOnce(db).catch((e) => console.error('[poll]', e));
    autoLinkOnce(db).catch((e) => console.error('[autolink]', e));
    if (ticks++ % 6 === 0) { try { enforceDeadlines(db); } catch (e) { console.error('[deadlines]', e); } }
  }, 5000);
  t.unref();
  return t;
}

// ---------------- Auto-link TBD games (e.g. Super Bowl before the teams are known) ----------------
const isTbd = (t) => !t?.id || /^(tbd|tba)$/i.test(t.abbr || '');
let linking = false;

export async function autoLinkOnce(db, { force = false } = {}) {
  if (linking) return 0;
  linking = true;
  let linked = 0;
  try {
    const rows = db.all(`SELECT g.id, g.contest_id, g.name, g.autolink, g.last_synced_at FROM games g JOIN contests c ON c.id = g.contest_id
      WHERE g.provider = 'manual' AND g.autolink IS NOT NULL AND c.status IN ('draft','open','closed') AND c.is_demo = 0`);
    for (const g of rows) {
      if (!force && g.last_synced_at && Date.now() - new Date(g.last_synced_at).getTime() < 30 * 60e3) continue;
      db.run('UPDATE games SET last_synced_at = ? WHERE id = ?', nowIso(), g.id);
      let spec;
      try { spec = JSON.parse(g.autolink); } catch { continue; }
      let sb;
      try { sb = await scoreboard(spec.league, { seasontype: spec.seasontype, week: spec.week }, 15 * 60e3); } catch (err) { console.warn('[autolink]', err.message); continue; }
      const ready = sb.events.filter((e) => !isTbd(e.home) && !isTbd(e.away));
      if (ready.length !== 1) continue; // only link when the match-up is unambiguous
      const ev = ready[0];
      const contest = getContestById(db, g.contest_id);
      let topSide = null;
      // Keep conference-labelled axes ("NFC CHAMPIONS" on top) pointing at the right team.
      const conf = contest.type === 'squares' && spec.league === 'nfl' && /\b(AFC|NFC)\b/.exec(contest.settings.top_label || '');
      if (conf) {
        try {
          const awayConf = await nflConference(ev.away.id);
          if (awayConf) topSide = awayConf === conf[1] ? 'away' : 'home';
        } catch { /* keep existing mapping */ }
      }
      db.tx(() => {
        db.run("UPDATE games SET provider = 'espn', league = ?, event_id = ?, autolink = NULL WHERE id = ?", spec.league, ev.eventId, g.id);
        if (topSide && topSide !== contest.settings.top_side) saveSettings(db, contest.id, { ...contest.settings, top_side: topSide });
        audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor: 'system', action: 'game_autolinked', details: { event: ev.eventId, name: ev.name, topSide } });
      });
      updateGame(db, g.id, toRow(ev, { keepName: g.name }));
      afterGameChange(db, contest.id);
      linked++;
    }
  } finally {
    linking = false;
  }
  return linked;
}
