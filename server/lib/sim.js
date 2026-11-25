import crypto from 'node:crypto';
import { afterGameChange, updateGame } from './games.js';
import { audit, bumpRevision, contestGames, getContestById, notifyContest, saveSettings } from './contests.js';
import { makeReference, nowIso, privacyName, secureShuffle, badRequest } from './util.js';

const SPEEDS = { fast: 1000, normal: 3000, slow: 8000 };
const rand = () => crypto.randomInt(1_000_000) / 1_000_000;

function blank() {
  return { state: 'pre', period: 0, clock: '15:00', detail: 'Scheduled', home_score: 0, away_score: 0, home_lines: '[]', away_lines: '[]' };
}

/** Advances one simulated game minute. Returns new game fields. */
function advance(game) {
  const sim = game.sim || {};
  const minute = (sim.minute || 0) + 1;
  const homeLines = [...game.homeLines];
  const awayLines = [...game.awayLines];
  let { homeScore, awayScore } = game;
  const scorePeriod = minute <= 60 ? Math.floor((minute - 1) / 15) + 1 : 5;
  const ot = minute > 60;

  for (const side of ['home', 'away']) {
    const r = rand();
    let pts = 0;
    if (r < 0.042) pts = rand() < 0.06 ? 6 : rand() < 0.05 ? 8 : 7;
    else if (r < 0.07) pts = 3;
    else if (r < 0.0715) pts = 2;
    if (!pts) continue;
    const lines = side === 'home' ? homeLines : awayLines;
    while (lines.length < scorePeriod) lines.push(0);
    lines[scorePeriod - 1] += pts;
    if (side === 'home') homeScore += pts; else awayScore += pts;
    if (ot) break; // sudden death: first score wins
  }

  let state = 'in';
  let period;
  let clock;
  if (minute >= 70 || (minute >= 60 && homeScore !== awayScore)) {
    state = 'post';
    period = minute > 60 ? 5 : 4;
    clock = '0:00';
  } else if (minute === 30) {
    state = 'half';
    period = 2;
    clock = '0:00';
  } else if (minute >= 60) {
    period = 5;
    clock = `${String(10 - (minute - 60)).padStart(2, '0')}:00`;
  } else {
    period = Math.floor(minute / 15) + 1;
    clock = `${String(15 - (minute % 15)).padStart(2, '0')}:00`;
  }
  while (homeLines.length < Math.min(period, scorePeriod)) homeLines.push(0);
  while (awayLines.length < Math.min(period, scorePeriod)) awayLines.push(0);
  const pName = period > 4 ? 'OT' : ['1st', '2nd', '3rd', '4th'][period - 1];
  const detail = state === 'post' ? (period > 4 ? 'Final/OT' : 'Final') : state === 'half' ? 'Halftime' : `${clock} - ${pName}`;
  return {
    fields: {
      state, period, clock, detail,
      home_score: homeScore, away_score: awayScore,
      home_lines: JSON.stringify(homeLines), away_lines: JSON.stringify(awayLines),
    },
    sim: { ...sim, minute, running: state !== 'post' && Boolean(sim.running), nextAt: Date.now() + (SPEEDS[sim.speed] || SPEEDS.fast) },
  };
}

function writeSim(db, game, fields, sim) {
  updateGame(db, game.id, { ...fields, sim: JSON.stringify(sim) });
}

function assertDemo(contest) {
  if (!contest.is_demo) throw badRequest('Simulation is only available in demo contests. Create a demo copy first.');
}

export function simAction(db, contest, body, actor) {
  assertDemo(contest);
  const games = contestGames(db, contest.id);
  const target = body.gameId ? games.filter((g) => g.id === Number(body.gameId)) : games;
  if (!target.length) throw badRequest('No games to simulate');
  for (const g of target) if (g.provider !== 'sim') throw badRequest('This game is not a simulated game');
  const action = body.action;

  for (const g of target) {
    const sim = g.sim || {};
    if (action === 'start') {
      writeSim(db, g, g.state === 'pre' ? { state: 'in', period: 1, clock: '15:00', detail: '15:00 - 1st', home_lines: '[0]', away_lines: '[0]' } : {},
        { ...sim, running: true, speed: SPEEDS[body.speed] ? body.speed : sim.speed || 'fast', nextAt: Date.now() + 500 });
    } else if (action === 'pause') {
      writeSim(db, g, {}, { ...sim, running: false });
    } else if (action === 'step') {
      if (g.state === 'post') continue;
      const n = Math.min(60, Math.max(1, Number(body.minutes) || 1));
      let cur = g.state === 'pre' ? { ...g, state: 'in', period: 1, homeLines: [0], awayLines: [0] } : g;
      let out;
      for (let i = 0; i < n; i++) {
        out = advance(cur);
        cur = { ...cur, state: out.fields.state, period: out.fields.period, homeScore: out.fields.home_score, awayScore: out.fields.away_score, homeLines: JSON.parse(out.fields.home_lines), awayLines: JSON.parse(out.fields.away_lines), sim: out.sim };
        if (out.fields.state === 'post') break;
      }
      writeSim(db, g, out.fields, { ...out.sim, running: sim.running && out.fields.state !== 'post' });
    } else if (action === 'quarter') {
      if (g.state === 'post') continue;
      const minute = sim.minute || 0;
      const target = Math.min(60, (Math.floor(minute / 15) + 1) * 15);
      return simAction(db, contest, { action: 'step', minutes: target - minute, gameId: g.id }, actor);
    } else if (action === 'finish') {
      return simAction(db, contest, { action: 'step', minutes: 80, gameId: g.id }, actor);
    } else if (action === 'score') {
      const side = body.side === 'home' ? 'home' : 'away';
      const pts = [1, 2, 3, 6, 7, 8].includes(Number(body.points)) ? Number(body.points) : 7;
      if (g.state === 'post') throw badRequest('Game is final — reset to score again');
      const period = Math.max(1, g.period || 1);
      const lines = [...(side === 'home' ? g.homeLines : g.awayLines)];
      while (lines.length < period) lines.push(0);
      lines[period - 1] += pts;
      const other = [...(side === 'home' ? g.awayLines : g.homeLines)];
      while (other.length < period) other.push(0);
      writeSim(db, g, {
        state: g.state === 'pre' ? 'in' : g.state, period,
        [`${side}_score`]: (side === 'home' ? g.homeScore : g.awayScore) + pts,
        [`${side}_lines`]: JSON.stringify(lines),
        [`${side === 'home' ? 'away' : 'home'}_lines`]: JSON.stringify(other),
      }, sim);
    } else if (action === 'reset') {
      writeSim(db, g, blank(), { minute: 0, running: false, speed: sim.speed || 'fast' });
    } else {
      throw badRequest('Unknown simulator action');
    }
  }
  if (action === 'reset') {
    db.tx(() => {
      db.run('DELETE FROM results WHERE contest_id = ?', contest.id);
      if (contest.status === 'final') db.run("UPDATE contests SET status = 'closed', finalized_at = NULL WHERE id = ?", contest.id);
      bumpRevision(db, contest.id);
    });
  }
  if (actor !== 'autoloop') audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor, action: `sim_${action}`, details: { gameId: body.gameId || null } });
  afterGameChange(db, contest.id);
}

/** Background ticker for running simulations. */
export function startSimTicker(db) {
  const t = setInterval(() => {
    const now = Date.now();
    const rows = db.all("SELECT id, contest_id FROM games WHERE provider = 'sim' AND sim LIKE '%\"running\":true%'");
    const touched = new Set();
    for (const r of rows) {
      const g = contestGames(db, r.contest_id).find((x) => x.id === r.id);
      if (!g?.sim?.running || (g.sim.nextAt && g.sim.nextAt > now)) continue;
      if (g.state === 'post') { writeSim(db, g, {}, { ...g.sim, running: false }); continue; }
      const base = g.state === 'pre' ? { ...g, state: 'in', period: 1, homeLines: [0], awayLines: [0] } : g;
      const out = advance(base);
      writeSim(db, g, out.fields, out.sim);
      touched.add(r.contest_id);
    }
    for (const cid of touched) afterGameChange(db, cid);
    autoLoop(db, now);
  }, 1000);
  t.unref();
  return t;
}

/** Contests flagged settings.sim_autoloop restart automatically (used for the public demo). */
function autoLoop(db, now) {
  const rows = db.all("SELECT id FROM contests WHERE is_demo = 1 AND settings LIKE '%\"sim_autoloop\":true%'");
  for (const { id } of rows) {
    const contest = getContestById(db, id);
    const games = contestGames(db, id);
    const g = games[0];
    if (!g || g.provider !== 'sim') continue;
    if (g.state === 'post' && !g.sim?.running) {
      if (!g.sim?.loopAt) { writeSim(db, g, {}, { ...g.sim, loopAt: now + 45000 }); continue; }
      if (g.sim.loopAt <= now) {
        simAction(db, contest, { action: 'reset' }, 'autoloop');
        if (contest.type === 'squares') {
          clearDemo(db, getContestById(db, id), 'autoloop');
          const fresh = getContestById(db, id);
          saveSettings(db, id, { ...fresh.settings, digits: { top: secureShuffle([...Array(10).keys()]), left: secureShuffle([...Array(10).keys()]), published_at: nowIso() } });
          fillDemo(db, getContestById(db, id), 'autoloop', 85);
        }
        simAction(db, getContestById(db, id), { action: 'start', speed: 'normal' }, 'autoloop');
      }
    } else if (!g.sim?.running) {
      simAction(db, contest, { action: 'start', speed: 'normal' }, 'autoloop');
    }
  }
}

const FIRST = ['Mike', 'Sarah', 'Chris', 'Jess', 'Dave', 'Amy', 'Tony', 'Lisa', 'Matt', 'Kim', 'Joe', 'Erin', 'Rob', 'Nicole', 'Steve', 'Dana', 'Kevin', 'Megan', 'Brian', 'Laura', 'Pat', 'Gina', 'Nick', 'Tara'];
const LAST = ['Smith', 'Rossi', 'Kowalski', 'Nguyen', 'Garcia', 'Miller', 'Brown', 'Murphy', 'Patel', 'Wilson', 'Lopez', 'Clark', 'Walsh', 'Bauer', 'Reyes', 'Fischer'];
const pick = (a) => a[crypto.randomInt(a.length)];

/** Fill a demo contest with fake participants. */
export function fillDemo(db, contest, actor, pct = 85) {
  assertDemo(contest);
  const s = contest.settings;
  db.tx(() => {
    if (contest.type === 'squares') {
      const total = s.grid * s.grid;
      const taken = new Set(db.all('SELECT square_idx FROM reservations WHERE contest_id = ? AND released_at IS NULL', contest.id).map((r) => r.square_idx));
      const free = secureShuffle([...Array(total).keys()].filter((i) => !taken.has(i)));
      const target = Math.max(0, Math.round((total * pct) / 100) - taken.size);
      let i = 0;
      while (i < Math.min(target, free.length)) {
        const n = Math.min(1 + crypto.randomInt(4), target - i);
        const full = `${pick(FIRST)} ${pick(LAST)}`;
        const method = pick(s.payment.methods);
        const ord = db.run(`INSERT INTO orders(contest_id, reference, full_name, phone, player_name, display_name, payment_method, amount_cents, source)
          VALUES (?,?,?,?,?,?,?,?, 'demo')`, contest.id, makeReference('D'), full, '(555) 555-0100', pick(LAST), privacyName(full), method, s.price_cents * n);
        const paid = rand() < 0.7;
        for (let k = 0; k < n && i < free.length; k++, i++) {
          db.run(`INSERT INTO reservations(contest_id, order_id, square_idx, amount_cents, payment_status, paid_at) VALUES (?,?,?,?,?,?)`,
            contest.id, ord.id, free[i], s.price_cents, paid ? 'paid' : 'unpaid', paid ? nowIso() : null);
        }
      }
    } else {
      const games = contestGames(db, contest.id);
      const count = Math.max(4, Math.round(pct / 5));
      for (let i = 0; i < count; i++) {
        const full = `${pick(FIRST)} ${pick(LAST)}`;
        const ord = db.run(`INSERT INTO orders(contest_id, reference, full_name, phone, player_name, display_name, payment_method, amount_cents, source)
          VALUES (?,?,?,?,?,?,?,?, 'demo')`, contest.id, makeReference('D'), full, '(555) 555-0100', pick(LAST), privacyName(full), pick(s.payment.methods), s.price_cents);
        const paid = rand() < 0.7;
        const e = db.run(`INSERT INTO pickem_entries(contest_id, order_id, entry_name, tiebreaker, amount_cents, payment_status, paid_at) VALUES (?,?,?,?,?,?,?)`,
          contest.id, ord.id, `${full.split(' ')[0]}'s Picks`, 30 + crypto.randomInt(30), s.price_cents, paid ? 'paid' : 'unpaid', paid ? nowIso() : null);
        const conf = secureShuffle(games.map((_, k) => k + 1));
        games.forEach((g, k) => db.run('INSERT INTO pickem_picks(entry_id, game_id, pick, confidence) VALUES (?,?,?,?)',
          e.id, g.id, rand() < 0.5 ? 'home' : 'away', s.scoring === 'confidence' ? conf[k] : null));
      }
    }
    if (actor !== 'autoloop') audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor, action: 'demo_fill', details: { pct } });
    bumpRevision(db, contest.id);
  });
  afterGameChange(db, contest.id);
}

/** Wipe all entries from a demo contest. */
export function clearDemo(db, contest, actor) {
  assertDemo(contest);
  db.tx(() => {
    db.run('DELETE FROM results WHERE contest_id = ?', contest.id);
    db.run('DELETE FROM orders WHERE contest_id = ?', contest.id);
    const s = { ...contest.settings, digits: { top: null, left: null, published_at: null } };
    saveSettings(db, contest.id, s);
    db.run("UPDATE contests SET finalized_at = NULL, status = CASE WHEN status = 'final' THEN 'open' ELSE status END WHERE id = ?", contest.id);
    if (actor !== 'autoloop') audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor, action: 'demo_clear' });
    const rev = bumpRevision(db, contest.id);
    notifyContest(contest.id, rev);
  });
}
