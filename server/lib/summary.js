// Pool P&L: what was sold and collected, what the prizes cost (paid, donated back, still owed) and what the team raised.
import { contestGames } from './contests.js';
import { computePickem, loadEntries } from './pickem.js';
import { payoutStatus } from './payouts.js';
import { activeReservations, computeSquares } from './squares.js';
import { parseJson } from './util.js';

const TOP = 10;

/** Top contributors (same person = same name + email/phone, as on the Contributors page) and sales credited to each player. */
function leaders(db, contest, tbl) {
  const rows = db.all(`SELECT o.id order_id, o.full_name, o.email, o.phone, o.player_id, o.player_name, o.player_number,
      COUNT(i.id) items, SUM(i.amount_cents) cents, COALESCE(SUM(CASE WHEN i.payment_status = 'paid' THEN i.amount_cents END), 0) paid,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM results x WHERE x.winner_order_id = o.id) won
    FROM orders o JOIN ${tbl} i ON i.order_id = o.id AND i.released_at IS NULL WHERE o.contest_id = ? GROUP BY o.id`, contest.id);
  const people = new Map();
  const players = new Map();
  for (const r of rows) {
    const contact = String(r.email || '').toLowerCase() || String(r.phone || '').replace(/\D/g, '').slice(-10);
    const pk = `${String(r.full_name).trim().toLowerCase()}|${contact}`;
    const p = people.get(pk) || { name: r.full_name, orderId: r.order_id, items: 0, cents: 0, paidCents: 0, wonCents: 0 };
    p.items += r.items; p.cents += r.cents; p.paidCents += r.paid; p.wonCents += r.won;
    people.set(pk, p);
    if (!r.player_name) continue;
    const key = r.player_id ? `id:${r.player_id}` : `n:${r.player_name.toLowerCase()}`;
    const pl = players.get(key) || { name: r.player_name, number: r.player_number || '', items: 0, cents: 0, paidCents: 0, supporters: 0 };
    pl.items += r.items; pl.cents += r.cents; pl.paidCents += r.paid; pl.supporters += 1;
    players.set(key, pl);
  }
  const rank = (m) => [...m.values()].sort((a, b) => b.cents - a.cents || b.items - a.items || a.name.localeCompare(b.name));
  const allPeople = rank(people);
  const allPlayers = rank(players);
  return {
    contributors: allPeople.slice(0, TOP), contributorCount: allPeople.length,
    players: allPlayers.slice(0, TOP), playerCount: allPlayers.length,
    unassignedCents: rows.filter((r) => !r.player_name).reduce((a, r) => a + r.cents, 0),
  };
}

export function contestSummary(db, contest) {
  const sq = contest.type === 'squares';
  const tbl = sq ? 'reservations' : 'pickem_entries';
  const sales = db.get(`SELECT COUNT(*) n, COALESCE(SUM(amount_cents), 0) gross,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN amount_cents END), 0) collected, COALESCE(SUM(payment_status = 'paid'), 0) paid_n
    FROM ${tbl} WHERE contest_id = ? AND released_at IS NULL`, contest.id);
  const byMethod = db.all(`SELECT o.payment_method method, COUNT(*) n, COALESCE(SUM(i.amount_cents), 0) gross,
      COALESCE(SUM(CASE WHEN i.payment_status = 'paid' THEN i.amount_cents END), 0) collected
    FROM ${tbl} i JOIN orders o ON o.id = i.order_id WHERE i.contest_id = ? AND i.released_at IS NULL GROUP BY o.payment_method ORDER BY gross DESC`, contest.id);

  const games = contestGames(db, contest.id);
  const pot = sq ? computeSquares(contest.settings, games, activeReservations(db, contest.id)).pot : computePickem(contest.settings, games, loadEntries(db, contest.id)).pot;

  const prizes = { pool: pot.prizePool, awarded: 0, winners: 0, kept: 0, paid: 0, donated: 0, owed: 0, owedCount: 0, undecided: 0, paidByMethod: {} };
  for (const r of db.all('SELECT * FROM results WHERE contest_id = ?', contest.id)) {
    if (!r.winner_order_id) {
      // Unsold squares' prizes that go to the team (rolled-over ones are already counted in a later period).
      if (parseJson(r.data, {}).house) prizes.kept += r.amount_cents;
      continue;
    }
    prizes.awarded += r.amount_cents;
    prizes.winners += 1;
    const status = payoutStatus(r);
    if (status === 'paid') {
      prizes.paid += r.amount_cents;
      const m = r.payout_method || 'unrecorded';
      prizes.paidByMethod[m] = (prizes.paidByMethod[m] || 0) + r.amount_cents;
    } else if (status === 'donated') prizes.donated += r.amount_cents;
    else { prizes.owed += r.amount_cents; prizes.owedCount += 1; }
  }
  const final = contest.status === 'final';
  prizes.undecided = final ? 0 : Math.max(0, prizes.pool - prizes.awarded - prizes.kept);

  const prizeCost = prizes.awarded - prizes.donated + prizes.undecided;
  const raised = sales.gross - prizeCost;
  return {
    final,
    leaders: leaders(db, contest, tbl),
    sales: {
      sold: sales.n, capacity: sq ? contest.settings.grid ** 2 : null, priceCents: contest.settings.price_cents,
      grossCents: sales.gross, collectedCents: sales.collected, outstandingCents: sales.gross - sales.collected, paidCount: sales.paid_n,
      byMethod: byMethod.map((m) => ({ method: m.method, count: m.n, grossCents: m.gross, collectedCents: m.collected })),
    },
    prizes: {
      poolCents: prizes.pool, awardedCents: prizes.awarded, winners: prizes.winners, keptCents: prizes.kept, undecidedCents: prizes.undecided,
      paidCents: prizes.paid, donatedCents: prizes.donated, owedCents: prizes.owed, owedCount: prizes.owedCount, paidByMethod: prizes.paidByMethod,
    },
    team: {
      prizeCostCents: prizeCost,
      raisedCents: raised,
      marginPct: sales.gross ? Math.round((raised / sales.gross) * 1000) / 10 : 0,
      // Where the money stands right now: collected from entrants minus prizes already paid out.
      cashOnHandCents: sales.collected - prizes.paid,
    },
  };
}
