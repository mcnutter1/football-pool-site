// QA: replay completed games through both score sources and the winner engine.
//   node scripts/qa-replay.js [YYYYMMDD]   (default: last year's Thanksgiving, 20251127)
import { scoreboard, coreSnapshot } from '../server/lib/espn.js';
import { scoreAt, consistencyIssues } from '../server/lib/verify.js';
import { computeSquares } from '../server/lib/squares.js';
import { secureShuffle } from '../server/lib/util.js';

const date = process.argv[2] || '20251127';
const sb = await scoreboard('nfl', { dates: date });
let failures = 0;
const digits = { published_at: 'qa', top: secureShuffle([...Array(10).keys()]), left: secureShuffle([...Array(10).keys()]) };
const reservations = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, square_idx: i, payment_status: 'paid', order_id: i + 1, display_name: `Owner ${i + 1}` }));
const settings = { grid: 10, price_cents: 1000, top_side: 'away', digits, payouts: { mode: 'percent', basis: 'full', pool_percent: 100, periods: { q1: 20, q2: 20, q3: 20, final: 40 }, unsold: 'house' } };

console.log(`Replaying ${sb.events.length} games on ${date}. Numbers  top=${digits.top.join('')}  left=${digits.left.join('')}\n`);
for (const ev of sb.events) {
  const core = await coreSnapshot('nfl', ev.eventId);
  const primary = { state: ev.state, period: ev.period, homeLines: ev.homeLines, awayLines: ev.awayLines, homeScore: ev.homeScore, awayScore: ev.awayScore };
  const issues = [...consistencyIssues(primary).map((i) => `primary: ${i}`), ...consistencyIssues(core).map((i) => `core: ${i}`)];
  console.log(`${ev.shortName}  ${ev.awayScore}-${ev.homeScore}  (${ev.detail})`);
  for (const pk of ['q1', 'q2', 'q3', 'final']) {
    const a = scoreAt(primary, pk);
    const b = scoreAt(core, pk);
    const match = a && b && a.home === b.home && a.away === b.away;
    if (!match) failures++;
    console.log(`  ${pk.padEnd(5)} scoreboard ${a ? `${a.away}-${a.home}` : '—'}   core-api ${b ? `${b.away}-${b.home}` : '—'}   ${match ? '✓ match' : '✗ MISMATCH'}`);
  }
  const game = { id: 1, provider: 'espn', ...primary, away: ev.away, home: ev.home };
  const res = computeSquares(settings, [game], reservations);
  for (const p of res.periods) {
    const col = digits.top.indexOf(p.top % 10);
    const row = digits.left.indexOf(p.left % 10);
    const ok = p.square === row * 10 + col;
    if (!ok) failures++;
    console.log(`  winner ${p.label.padEnd(12)} away ${String(p.top).padStart(2)} (…${p.top % 10}) → col ${col + 1}, home ${String(p.left).padStart(2)} (…${p.left % 10}) → row ${row + 1} → square #${p.square + 1} ${p.winner?.name}  $${(p.amount / 100).toFixed(2)}  ${ok ? '✓' : '✗'}`);
  }
  if (issues.length) { failures += issues.length; console.log('  issues:', issues.join('; ')); }
  console.log();
}
console.log(failures ? `✗ ${failures} problem(s) found` : '✓ All periods agree across both sources and every winner square checks out.');
process.exit(failures ? 1 : 0);
