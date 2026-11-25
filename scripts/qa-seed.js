// QA data: two fully sold, fully paid Thanksgiving squares pools for a tenant.
//   node scripts/qa-seed.js --tenant demo-team [--date 20261126] [--reset]
// Contest 1: single game (first game of the day), 10x10, 20/20/20/40.
// Contest 2: every game that day on one board; squares stay put, new numbers for each game.
import { openDb } from '../server/db.js';
import { tenantUrl } from '../server/config.js';
import { defaultSettings, normalizeSettings, getContest, audit } from '../server/lib/contests.js';
import { scoreboard } from '../server/lib/espn.js';
import { toRow } from '../server/lib/games.js';
import { publicLabel } from '../server/lib/players.js';
import { makeReference, nowIso, privacyName, secureShuffle } from '../server/lib/util.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const tenantSlug = arg('tenant', 'demo-team');
const date = arg('date', '20261126');
const reset = process.argv.includes('--reset');

const db = openDb();
const tenant = db.get('SELECT * FROM tenants WHERE slug = ?', tenantSlug);
if (!tenant) { console.error(`No tenant "${tenantSlug}"`); process.exit(1); }

const sb = await scoreboard('nfl', { dates: date });
const events = [...sb.events].sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
if (!events.length) { console.error(`No NFL games on ${date}`); process.exit(1); }

// ---------- Roster ----------
let roster = db.all('SELECT * FROM players WHERE tenant_id = ? AND archived_at IS NULL', tenant.id);
if (!roster.length) {
  const kids = [['Jake', 'Sullivan', '12'], ['Mason', 'Rivera', '7'], ['Liam', 'Chen', '3'], ['Noah', 'Patel', '22'], ['Ethan', 'Brooks', '15'], ['Lucas', 'Moreno', '9'],
    ['Owen', 'Fitzgerald', '18'], ['Caleb', 'Turner', '5'], ['Ryan', 'Kowalski', '11'], ['Dylan', 'Okafor', '24'], ['Henry', 'Walsh', '2'], ['Max', 'Lindqvist', '33']];
  for (const [f, l, n] of kids) db.run('INSERT INTO players(tenant_id, first_name, last_name, number) VALUES (?,?,?,?)', tenant.id, f, l, n);
  roster = db.all('SELECT * FROM players WHERE tenant_id = ? AND archived_at IS NULL', tenant.id);
  console.log(`[qa] created roster of ${roster.length} players`);
}

// ---------- Fake buyers ----------
const FIRST = ['Mike', 'Sarah', 'Dave', 'Jen', 'Chris', 'Amanda', 'Tom', 'Lisa', 'Brian', 'Kelly', 'Steve', 'Nicole', 'Matt', 'Rachel', 'Joe', 'Megan', 'Kevin', 'Laura',
  'Dan', 'Heather', 'Greg', 'Erin', 'Paul', 'Katie', 'Mark', 'Beth', 'Jason', 'Tara', 'Tony', 'Colleen', 'Pete', 'Dana', 'Frank', 'Maria', 'Rich', 'Gina'];
const LAST = ['Johnson', 'Murphy', 'Kowalski', 'Romano', 'Schaefer', 'Nguyen', 'Brennan', 'Delgado', 'Hoffman', 'Kim', 'Sullivan', 'Rivera', 'Weber', 'Costa', 'Patel',
  'Gallagher', 'Lopez', 'Fischer', 'Morgan', 'Becker', 'Russo', 'Okafor', 'Shah', 'Ramirez', 'Novak', 'Quinn', 'Bauer', 'Marino', 'Walsh', 'Chen', 'Keller', 'Duffy'];
const ROB = { fullName: 'Rob McNutt', email: 'robert.mcnutt@gmail.com', phone: '(610) 555-0142' };
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function buyers(robCount) {
  const out = [{ ...ROB, count: robCount }];
  const used = new Set(['Rob McNutt']);
  let left = 100 - robCount;
  let k = 0;
  while (left > 0) {
    let name;
    do name = `${pick(FIRST)} ${pick(LAST)}`; while (used.has(name));
    used.add(name);
    const count = Math.min(left, pick([1, 2, 2, 3, 3, 4, 4, 5, 6]));
    left -= count;
    const [f, l] = name.split(' ');
    out.push({ fullName: name, email: `${f}.${l}${k % 3 ? '' : k}@example.com`.toLowerCase(), phone: `(${pick(['610', '484', '267', '215'])}) 555-${String(100 + k).padStart(4, '0')}`, count });
    k++;
  }
  return out.sort(() => Math.random() - 0.5);
}

// ---------- Contest creation ----------
function createContest(slug, title, patch, evs, robCount) {
  const existing = getContest(db, tenant.id, slug);
  if (existing && !reset) { console.log(`[qa] ${slug} already exists — use --reset to rebuild`); return null; }
  if (existing) db.run('DELETE FROM contests WHERE id = ?', existing.id);
  const settings = normalizeSettings('squares', patch, defaultSettings('squares'));
  const c = db.run("INSERT INTO contests(tenant_id, slug, type, title, status, is_demo, settings) VALUES (?,?,'squares',?, 'closed', 0, ?)", tenant.id, slug, title, JSON.stringify(settings));
  evs.forEach((ev, i) => {
    const g = { provider: 'espn', league: 'nfl', event_id: ev.eventId, ...toRow(ev) };
    db.run(`INSERT INTO games(contest_id, sort_order, provider, league, event_id, name, start_time, venue, broadcast, home, away, state, period, clock, detail,
      home_score, away_score, home_lines, away_lines) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    c.id, i, 'espn', 'nfl', g.event_id, g.name, g.start_time ?? null, g.venue ?? '', g.broadcast ?? '', g.home, g.away,
    g.state ?? 'pre', g.period ?? 0, g.clock ?? '', g.detail ?? '', g.home_score ?? 0, g.away_score ?? 0, g.home_lines ?? '[]', g.away_lines ?? '[]');
  });

  // Sell all 100 squares, all paid.
  const price = settings.price_cents;
  const squares = secureShuffle([...Array(100).keys()]);
  const robRefs = [];
  let p = 0;
  for (const b of buyers(robCount)) {
    const player = pick(roster);
    const method = pick(['venmo', 'venmo', 'venmo', 'cash']);
    const isRob = b.fullName === ROB.fullName;
    const created = new Date(Date.now() - Math.floor(Math.random() * 6 * 86400_000)).toISOString();
    const ord = db.run(`INSERT INTO orders(contest_id, reference, full_name, phone, email, player_name, player_id, player_number, display_name, payment_method, amount_cents, source, notes, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?, 'public', ?, ?)`, c.id, makeReference(), b.fullName, b.phone, b.email, publicLabel(player), player.id, player.number,
    privacyName(b.fullName), method, price * b.count, isRob ? 'QA tester' : '', created);
    const mine = squares.slice(p, p + b.count);
    p += b.count;
    for (const sq of mine) {
      db.run("INSERT INTO reservations(contest_id, order_id, square_idx, amount_cents, payment_status, paid_at, created_at) VALUES (?,?,?,?, 'paid', ?, ?)", c.id, ord.id, sq, price, created, created);
    }
    if (isRob) robRefs.push({ reference: db.get('SELECT reference FROM orders WHERE id = ?', ord.id).reference, squares: mine.map((s) => s + 1).sort((x, y) => x - y) });
  }

  // Draw numbers (per game when requested).
  const games = db.all('SELECT id FROM games WHERE contest_id = ? ORDER BY sort_order', c.id);
  const ten = () => secureShuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const digits = { top: ten(), left: ten(), published_at: nowIso() };
  if (settings.digits_mode === 'per_game' && games.length > 1) {
    digits.games = Object.fromEntries(games.map((g, i) => [g.id, i === 0 ? { top: digits.top, left: digits.left } : { top: ten(), left: ten() }]));
  }
  db.run('UPDATE contests SET settings = ?, revision = revision + 1 WHERE id = ?', JSON.stringify({ ...settings, digits }), c.id);
  audit(db, { tenantId: tenant.id, contestId: c.id, actor: 'qa-seed', action: 'digits_published', details: digits });
  audit(db, { tenantId: tenant.id, contestId: c.id, actor: 'qa-seed', action: 'qa_seeded', details: { squares: 100, paid: 100 } });
  console.log(`[qa] ${slug}: 100/100 sold & paid, numbers drawn${digits.games ? ' per game' : ''}`);
  return { slug, title, url: tenantUrl(tenant.slug, `/${slug}`), robRefs, digits, games: evs.map((e) => e.shortName) };
}

const base = {
  price_cents: 1000, grid: 10, max_per_order: 20, show_names: true, top_side: 'away',
  payment: { methods: ['venmo', 'cash'], venmo_handle: 'TeamPoolHub-QA', venmo_qr: null, cash_instructions: 'Cash to the team manager at practice.', other_label: '', other_instructions: '' },
  collect: { phone: true, player: true, player_label: 'Supporting player', email: 'optional' },
  payouts: { mode: 'percent', basis: 'full', pool_percent: 50, unsold: 'rollover', periods: { q1: 20, q2: 20, q3: 20, final: 40 } },
};
const robSplit = 2 + Math.floor(Math.random() * 2); // 2–3 in contest 1, 2 in contest 2 → 4–5 total
const g1 = events[0];
const out = [
  createContest('thanksgiving-squares', `THANKSGIVING SQUARES — ${g1.away.abbr} @ ${g1.home.abbr}`, {
    ...base, subtitle: 'QA test pool — single game', top_label: g1.away.name.toUpperCase(), left_label: g1.home.name.toUpperCase(),
    description: 'One game, one board. 20% of the prize pool for the 1st quarter, halftime and 3rd quarter, 40% for the final score.',
  }, [g1], robSplit),
  createContest('thanksgiving-triple', 'THANKSGIVING TRIPLE PLAY', {
    ...base, subtitle: 'QA test pool — all 3 games, one board', top_label: 'AWAY TEAM', left_label: 'HOME TEAM', digits_mode: 'per_game',
    description: 'Pick your squares once — they stay in the same spot for every Thanksgiving game. New numbers are drawn for each game, and the prize pool is split evenly across the games (20/20/20/40 per game).',
  }, events, 2),
].filter(Boolean);

for (const r of out) {
  console.log(`\n${r.title}\n  ${r.url}\n  Games: ${r.games.join(', ')}`);
  for (const ref of r.robRefs) console.log(`  Rob McNutt: ref ${ref.reference}  squares #${ref.squares.join(', #')}  (phone last 4: 0142)`);
}
db.close();
