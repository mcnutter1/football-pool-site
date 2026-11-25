import { contestGames, pickemLocked, pickemLockAt } from './contests.js';
import { deviceOrderIds } from './squares.js';
import { nowIso } from './util.js';

export function gameWinner(g) {
  if (g.state !== 'post') return null;
  if (g.homeScore === g.awayScore) return 'tie';
  return g.homeScore > g.awayScore ? 'home' : 'away';
}

export function loadEntries(db, contestId) {
  const entries = db.all(`SELECT e.id, e.entry_name, e.tiebreaker, e.payment_status, e.amount_cents, e.order_id, e.created_at,
      o.display_name, o.email, o.reference
    FROM pickem_entries e JOIN orders o ON o.id = e.order_id
    WHERE e.contest_id = ? AND e.released_at IS NULL ORDER BY e.id`, contestId);
  const picks = db.all(`SELECT p.entry_id, p.game_id, p.pick, p.confidence FROM pickem_picks p
    JOIN pickem_entries e ON e.id = p.entry_id WHERE e.contest_id = ? AND e.released_at IS NULL`, contestId);
  const byEntry = new Map(entries.map((e) => [e.id, { ...e, picks: {} }]));
  for (const p of picks) byEntry.get(p.entry_id).picks[p.game_id] = { pick: p.pick, confidence: p.confidence };
  return [...byEntry.values()];
}

/** Pure standings computation. */
export function computePickem(settings, games, entries) {
  const confidence = settings.scoring === 'confidence';
  const tbGame = [...games].sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')) || a.id - b.id).at(-1) || null;
  const allFinal = games.length > 0 && games.every((g) => g.state === 'post' || g.state === 'canceled');
  const winners = new Map(games.map((g) => [g.id, gameWinner(g)]));
  const tbActual = tbGame && tbGame.state === 'post' ? tbGame.homeScore + tbGame.awayScore : null;

  const rows = entries.map((e) => {
    let score = 0;
    let correct = 0;
    let possible = 0;
    for (const g of games) {
      const p = e.picks[g.id];
      if (!p) continue;
      const pts = confidence ? Number(p.confidence || 0) : 1;
      const w = winners.get(g.id);
      if (w === null) possible += pts;
      else if (w === p.pick) { score += pts; correct++; possible += pts; }
    }
    const tbDiff = settings.tiebreaker && tbActual != null && e.tiebreaker != null ? Math.abs(e.tiebreaker - tbActual) : null;
    return { ...e, score, correct, maxPossible: possible, tbDiff };
  });
  rows.sort((a, b) => b.score - a.score || (a.tbDiff ?? 1e9) - (b.tbDiff ?? 1e9) || a.id - b.id);
  let rank = 0;
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (!prev || prev.score !== r.score || (prev.tbDiff ?? -1) !== (r.tbDiff ?? -1)) rank = i + 1;
    r.rank = rank;
  });

  const gross = entries.length * settings.price_cents;
  const prizePool = Math.floor((gross * settings.payouts.pool_percent) / 100);
  const placeAmounts = settings.payouts.places.map((pct) => Math.floor((prizePool * pct) / 100));
  if (placeAmounts.length) placeAmounts[0] += prizePool - placeAmounts.reduce((a, b) => a + b, 0);
  // Ties share the combined amounts of the places they occupy.
  const payouts = new Map();
  if (rows.length) {
    let i = 0;
    while (i < rows.length && i < placeAmounts.length) {
      const group = rows.filter((r) => r.rank === rows[i].rank);
      const span = placeAmounts.slice(i, i + group.length).reduce((a, b) => a + b, 0);
      for (const r of group) payouts.set(r.id, Math.floor(span / group.length));
      i += group.length;
    }
  }
  for (const r of rows) r.payout = payouts.get(r.id) || 0;
  return { rows, allFinal, tbGameId: tbGame?.id ?? null, tbActual, pot: { gross, prizePool, placeAmounts, raised: Math.max(0, gross - prizePool), price: settings.price_cents } };
}

export function syncPickemResults(db, contest, computed, games = []) {
  const vstatus = !contest.is_demo && games.some((g) => g.provider === 'espn') ? 'pending' : 'manual';
  if (!computed.allFinal || (contest.status === 'final' && contest.finalized_at)) return false;
  let changed = false;
  computed.rows.filter((r) => r.payout > 0).forEach((r, i) => {
    const key = `place${i + 1}`;
    const data = JSON.stringify({ rank: r.rank, score: r.score, entryId: r.id, tbDiff: r.tbDiff });
    const existing = db.get('SELECT data FROM results WHERE contest_id=? AND period_key=?', contest.id, key);
    if (existing?.data === data) return;
    db.run(`INSERT INTO results(contest_id, period_key, label, data, amount_cents, winner_order_id, winner_name, updated_at, verify_status, verified_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(contest_id, period_key) DO UPDATE SET data=excluded.data, amount_cents=excluded.amount_cents,
      winner_order_id=excluded.winner_order_id, winner_name=excluded.winner_name, updated_at=excluded.updated_at,
      verify_status=excluded.verify_status, verified_at=excluded.verified_at, verify_attempts=0`,
    contest.id, key, `Rank ${r.rank}`, data, r.payout, r.order_id, `${r.display_name} — ${r.entry_name}`, nowIso(), vstatus, vstatus === 'manual' ? nowIso() : null);
    changed = true;
  });
  return changed;
}

export function pickemBoard(db, contest, { deviceId = null, admin = false } = {}) {
  const games = contestGames(db, contest.id);
  const entries = loadEntries(db, contest.id);
  const computed = computePickem(contest.settings, games, entries);
  const locked = pickemLocked(contest, games);
  const mine = deviceOrderIds(db, contest.id, deviceId);
  const reveal = locked || admin;
  return {
    games: games.map((g) => ({ ...g, winner: gameWinner(g), sim: undefined })),
    locked,
    lockAt: pickemLockAt(contest, games),
    tbGameId: computed.tbGameId,
    tbActual: computed.tbActual,
    allFinal: computed.allFinal,
    pot: computed.pot,
    entries: computed.rows.map((r) => {
      const isMine = mine.has(r.order_id);
      return {
        id: r.id,
        name: contest.settings.show_names || admin ? r.display_name : 'Entry',
        entryName: r.entry_name,
        paid: r.payment_status === 'paid',
        score: r.score,
        correct: r.correct,
        maxPossible: r.maxPossible,
        rank: r.rank,
        payout: r.payout,
        mine: isMine || undefined,
        picks: reveal || isMine ? Object.fromEntries(Object.entries(r.picks).map(([gid, p]) => [gid, contest.settings.scoring === 'confidence' ? p : { pick: p.pick }])) : null,
        tiebreaker: reveal || isMine ? r.tiebreaker : null,
        ...(admin ? { orderId: r.order_id, reference: r.reference } : {}),
      };
    }),
    counts: { entries: entries.length, paid: entries.filter((e) => e.payment_status === 'paid').length },
  };
}
