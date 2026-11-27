import { SQUARE_PERIODS, contestGames } from './contests.js';
import { nowIso, privacyName, secureShuffle } from './util.js';

export const cellCount = (s) => s.grid * s.grid;

/** A fresh secure draw; per-game numbers when the pool asks for them. */
export function drawDigits(settings, games) {
  const ten = () => secureShuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const digits = { top: ten(), left: ten(), published_at: nowIso() };
  if ((settings.digits_mode || 'same') === 'per_game' && games.length > 1) {
    digits.games = Object.fromEntries(games.map((g, i) => [g.id, i === 0 ? { top: digits.top, left: digits.left } : { top: ten(), left: ten() }]));
  }
  return digits;
}

export function activeReservations(db, contestId) {
  return db.all(`SELECT r.id, r.square_idx, r.payment_status, r.order_id, o.display_name, o.reference, o.email, o.player_name, o.player_number, o.player_id
    FROM reservations r JOIN orders o ON o.id = r.order_id
    WHERE r.contest_id = ? AND r.released_at IS NULL`, contestId);
}

/** Public player label: "#12 Jake S." — never a full surname. */
function playerTag(r) {
  const name = privacyName(r.player_name);
  return `${r.player_number ? `#${r.player_number} ` : ''}${name === 'Reserved' ? '' : name}`.trim();
}

export function deviceOrderIds(db, contestId, deviceId) {
  if (!deviceId) return new Set();
  return new Set(db.all(`SELECT od.order_id FROM order_devices od JOIN orders o ON o.id = od.order_id
    WHERE o.contest_id = ? AND od.device_id = ?`, contestId, deviceId).map((r) => r.order_id));
}

/** Digits shown on each axis cell, e.g. 10x10 -> [[7],[2],...], 5x5 -> [[7,2],[0,9],...] */
export function axisCells(perm, grid) {
  if (!perm) return null;
  const per = 10 / grid;
  return Array.from({ length: grid }, (_, i) => perm.slice(i * per, i * per + per));
}

/** Numbers for a game: per-game draws when the board uses new numbers each game, else the shared draw. */
export function digitsFor(d, gameId) {
  if (d?.games) return d.games[gameId] || null;
  return d?.top && d?.left ? { top: d.top, left: d.left } : null;
}

export function cellForDigit(perm, grid, digit) {
  return Math.floor(perm.indexOf(digit) / (10 / grid));
}

const sumN = (arr, n) => arr.slice(0, n).reduce((a, b) => a + (Number(b) || 0), 0);

/** Score snapshot at the end of each paying period, and whether that period is complete. */
export function periodScores(game) {
  if (!game) return [];
  const post = game.state === 'post';
  const per = game.period || 0;
  const done = {
    q1: post || per >= 2 || game.state === 'half',
    q2: post || per >= 3 || game.state === 'half',
    q3: post || per >= 4,
    final: post,
  };
  return SQUARE_PERIODS.map((P) => {
    const home = P.key === 'final' ? game.homeScore : sumN(game.homeLines, P.p);
    const away = P.key === 'final' ? game.awayScore : sumN(game.awayLines, P.p);
    return { ...P, complete: done[P.key], home, away };
  });
}

export function potInfo(settings, soldCount, gameCount = 1) {
  const po = settings.payouts;
  const price = settings.price_cents;
  const full = cellCount(settings) * price;
  const gross = soldCount * price;
  const basis = po.basis === 'full' ? full : gross;
  const active = SQUARE_PERIODS.filter((p) => Number(po.periods[p.key]) > 0);
  const n = Math.max(1, gameCount);
  // Multi-game boards split the prize pool evenly across games, then by period within each game.
  const splitGame = (pool) => {
    const per = Math.floor(pool / n);
    return Array.from({ length: n }, (_, i) => (i === n - 1 ? pool - per * (n - 1) : per));
  };
  const byPeriod = (pool) => {
    const out = {};
    let used = 0;
    active.forEach((p, i) => {
      const amt = i === active.length - 1 ? pool - used : Math.floor((pool * po.periods[p.key]) / 100);
      out[p.key] = amt;
      used += amt;
    });
    return out;
  };
  let prizePool;
  let gameAmounts;
  if (po.mode === 'fixed') {
    const each = Object.fromEntries(active.map((p) => [p.key, Math.round(po.periods[p.key])]));
    gameAmounts = Array.from({ length: n }, () => ({ ...each }));
    prizePool = Object.values(each).reduce((a, b) => a + b, 0) * n;
  } else {
    prizePool = Math.floor((basis * po.pool_percent) / 100);
    gameAmounts = splitGame(prizePool).map(byPeriod);
  }
  const fullPrize = po.mode === 'fixed' ? prizePool : Math.floor((full * po.pool_percent) / 100);
  const fullGameAmounts = po.mode === 'fixed' ? gameAmounts : splitGame(fullPrize).map(byPeriod);
  return {
    price, full, gross, prizePool, fullPrize, raised: Math.max(0, gross - prizePool), teamFull: Math.max(0, full - fullPrize),
    games: n, amounts: gameAmounts[0], gameAmounts, fullGameAmounts, activePeriods: active.map((p) => p.key),
  };
}

const gameTag = (g) => `${g?.away?.abbr || 'AWY'} @ ${g?.home?.abbr || 'HOM'}`;

/** Pure winner computation for a squares contest across one or more games (same board + numbers for every game). */
export function computeSquares(settings, gamesIn, reservations) {
  const games = (Array.isArray(gamesIn) ? gamesIn : [gamesIn]).filter(Boolean);
  const multi = games.length > 1;
  const grid = settings.grid;
  const byIdx = new Map(reservations.map((r) => [r.square_idx, r]));
  const pot = potInfo(settings, reservations.length, games.length);
  const d = settings.digits || {};
  const hasDigits = Boolean(d.published_at && ((d.top && d.left) || d.games));
  const topSide = settings.top_side;
  const leftSide = topSide === 'home' ? 'away' : 'home';
  const locate = (top, left, game) => {
    if (!hasDigits) return null;
    const dg = digitsFor(d, game?.id);
    if (!dg) return null;
    const col = cellForDigit(dg.top, grid, top % 10);
    const row = cellForDigit(dg.left, grid, left % 10);
    return row * grid + col;
  };

  const periods = [];
  const active = pot.activePeriods;
  (games.length ? games : [null]).forEach((game, gi) => {
    let carry = 0;
    const amounts = pot.gameAmounts[gi] || pot.amounts;
    const scores = game ? periodScores(game) : SQUARE_PERIODS.map((P) => ({ ...P, complete: false }));
    for (const ps of scores) {
      if (!active.includes(ps.key)) continue;
      const base = amounts[ps.key] || 0;
      const fullBase = (pot.fullGameAmounts[gi] || pot.fullGameAmounts[0])[ps.key] || 0;
      const entry = {
        key: multi ? `${game.id}:${ps.key}` : ps.key,
        label: multi ? `${gameTag(game)} · ${ps.label}` : ps.label,
        short: multi ? `G${gi + 1} ${ps.short}` : ps.short,
        periodKey: ps.key, periodLabel: ps.label, gameIndex: gi, gameId: game?.id ?? null, gameTag: game ? gameTag(game) : null,
        complete: Boolean(game && ps.complete), amount: base + carry, base, fullBase, source: game?.provider || null,
      };
      if (!entry.complete) { periods.push(entry); continue; }
      entry.top = ps[topSide];
      entry.left = ps[leftSide];
      entry.square = locate(entry.top, entry.left, game);
      if (entry.square == null) { entry.pending = 'digits'; periods.push(entry); continue; }
      const r = byIdx.get(entry.square);
      const isLast = ps.key === active[active.length - 1];
      if (r) {
        entry.winner = { name: r.display_name, orderId: r.order_id, reservationId: r.id, paid: r.payment_status === 'paid', email: r.email };
        carry = 0;
      } else if (settings.payouts.unsold === 'rollover' && !isLast) {
        entry.rolled = true;
        carry = entry.amount;
      } else {
        entry.house = true;
        carry = 0;
      }
      periods.push(entry);
    }
  });

  const lives = games.filter((g) => g.state === 'in' || g.state === 'half').map((game) => {
    const top = topSide === 'home' ? game.homeScore : game.awayScore;
    const left = topSide === 'home' ? game.awayScore : game.homeScore;
    const sq = locate(top, left, game);
    const r = sq == null ? null : byIdx.get(sq);
    return { gameId: game.id, gameTag: gameTag(game), top, left, square: sq, name: r ? r.display_name : null };
  });
  const live = lives[0] || null;
  return { pot, periods, live, lives, hasDigits };
}

/** Persist completed-period winners. Returns true if any stored result changed. */
export function syncSquaresResults(db, contest, computed) {
  if (contest.status === 'final' && contest.finalized_at) return false;
  let changed = false;
  for (const p of computed.periods) {
    if (!p.complete || p.pending) continue;
    const data = JSON.stringify({ top: p.top, left: p.left, square: p.square, rolled: !!p.rolled, house: !!p.house });
    const winnerName = p.winner?.name || null;
    const existing = db.get('SELECT data, amount_cents, winner_order_id FROM results WHERE contest_id = ? AND period_key = ?', contest.id, p.key);
    if (existing && existing.data === data && existing.amount_cents === p.amount && existing.winner_order_id === (p.winner?.orderId ?? null)) continue;
    // Live-feed results must be confirmed by a second source; manual/simulated scores have nothing to cross-check.
    const vstatus = p.source === 'espn' && !contest.is_demo ? 'pending' : 'manual';
    db.run(`INSERT INTO results(contest_id, period_key, label, data, amount_cents, winner_order_id, winner_name, updated_at, verify_status, verify_attempts, verified_at)
      VALUES (?,?,?,?,?,?,?,?,?,0,?)
      ON CONFLICT(contest_id, period_key) DO UPDATE SET data=excluded.data, amount_cents=excluded.amount_cents,
        winner_order_id=excluded.winner_order_id, winner_name=excluded.winner_name, updated_at=excluded.updated_at,
        verify_status = CASE WHEN results.data = excluded.data AND results.verify_status IN ('verified','manual') THEN results.verify_status ELSE excluded.verify_status END,
        verify_attempts = CASE WHEN results.data = excluded.data THEN results.verify_attempts ELSE 0 END,
        verified_at = CASE WHEN results.data = excluded.data THEN results.verified_at ELSE excluded.verified_at END`,
    contest.id, p.key, p.label, data, p.amount, p.winner?.orderId ?? null, winnerName, nowIso(), vstatus, vstatus === 'manual' ? nowIso() : null);
    changed = true;
  }
  return changed;
}

export function squaresBoard(db, contest, { deviceId = null, admin = false } = {}) {
  const s = contest.settings;
  const total = cellCount(s);
  const reservations = activeReservations(db, contest.id);
  const mine = deviceOrderIds(db, contest.id, deviceId);
  const games = contestGames(db, contest.id);
  const game = games[0] || null;
  const computed = computeSquares(s, games, reservations);
  const winners = new Map();
  for (const p of computed.periods) if (p.square != null && p.complete) winners.set(p.square, [...(winners.get(p.square) || []), p.short]);

  const squares = Array.from({ length: total }, (_, i) => ({ i, s: 'a' }));
  let unpaid = 0;
  let paid = 0;
  const showPaid = Boolean(s.show_paid) || admin;
  for (const r of reservations) {
    if (r.square_idx >= total) continue;
    const sq = squares[r.square_idx];
    const own = mine.has(r.order_id);
    // Payment status stays private unless the organizer opts in; buyers always see their own.
    sq.s = showPaid || own ? (r.payment_status === 'paid' ? 'p' : 'u') : 't';
    if (s.show_names || admin) sq.n = r.display_name;
    if ((s.show_player || admin) && r.player_name) {
      sq.p = playerTag(r);
      if (r.player_number) sq.pn = `#${r.player_number}`;
    }
    if (own) sq.m = 1;
    if (admin) { sq.r = r.id; sq.o = r.order_id; }
    r.payment_status === 'paid' ? paid++ : unpaid++;
  }
  for (const [idx, labels] of winners) squares[idx].w = labels;

  const verify = new Map(db.all('SELECT period_key, verify_status FROM results WHERE contest_id = ?', contest.id).map((r) => [r.period_key, r.verify_status]));
  const d = s.digits || {};
  const shared = digitsFor(d, game?.id);
  return {
    squares,
    counts: showPaid ? { total, available: total - unpaid - paid, taken: unpaid + paid, unpaid, paid } : { total, available: total - unpaid - paid, taken: unpaid + paid },
    digits: d.published_at && shared ? { top: axisCells(shared.top, s.grid), left: axisCells(shared.left, s.grid), publishedAt: d.published_at } : null,
    digitsMode: s.digits_mode || 'same',
    digitsByGame: d.published_at && d.games ? games.map((g) => {
      const dg = digitsFor(d, g.id);
      return { gameId: g.id, top: dg ? axisCells(dg.top, s.grid) : null, left: dg ? axisCells(dg.left, s.grid) : null };
    }) : null,
    game,
    games: games.map(({ sim, ...g }) => g),
    pot: computed.pot,
    periods: computed.periods.map(({ winner, ...p }) => ({ ...p, verify: p.complete ? verify.get(p.key) || 'pending' : null, winner: winner ? { name: winner.name, ...(showPaid ? { paid: winner.paid } : {}), mine: mine.has(winner.orderId) } : null })),
    live: computed.live,
    lives: computed.lives,
    mineCount: squares.filter((q) => q.m).length,
  };
}
