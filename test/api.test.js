import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tph-test-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dir;
process.env.BASE_DOMAIN = 'localhost';

const { openDb } = await import('../server/db.js');
const { createApp } = await import('../server/app.js');
const { computeSquares, potInfo } = await import('../server/lib/squares.js');
const { computePickem } = await import('../server/lib/pickem.js');
const { csvCell, secureShuffle } = await import('../server/lib/util.js');
const { default: request } = await import('supertest');

let db;
let app;
let agent;
let csrf;
let contestId;
const T = 'testteam';
const FUTURE_DL = new Date(Date.now() + 7 * 864e5).toISOString();

async function signup(a, email, slug) {
  const r = await a.post('/api/auth/signup').send({ name: 'Pat Organizer', email, password: 'correct-horse-1', orgName: 'Test Team', slug });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.csrf;
}

before(async () => {
  db = openDb(path.join(dir, 'test.db'));
  app = createApp(db);
  agent = request.agent(app);
  csrf = await signup(agent, 'owner@example.com', T);
  const r = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Test Pool', slug: 'pool',
    settings: { deadline: FUTURE_DL, price_cents: 1000, show_paid: true, top_label: 'NFC', left_label: 'AFC', payment: { methods: ['venmo', 'cash'], venmo_handle: 'team' } },
    games: [{ provider: 'manual', name: 'Big Game', home: { name: 'AFC Champ' }, away: { name: 'NFC Champ' } }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  contestId = r.body.contest.id;
  const o = await agent.post(`/api/admin/t/${T}/c/${contestId}/status`).set('x-csrf-token', csrf).send({ status: 'open' });
  assert.equal(o.status, 200, JSON.stringify(o.body));
});

after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const person = { fullName: 'Robert Smith', phone: '610-555-0123', playerName: 'Jones', paymentMethod: 'venmo', confirm: true };
const reserve = (squares, extra = {}) => request(app).post(`/api/t/${T}/c/pool/reservations`).send({ ...person, squares, ...extra });

test('board has exactly 100 squares, all available, digits hidden', async () => {
  const r = await request(app).get(`/api/t/${T}/c/pool`);
  assert.equal(r.status, 200);
  assert.equal(r.body.squares.length, 100);
  assert.ok(r.body.squares.every((s) => s.s === 'a'));
  assert.equal(r.body.digits, null);
  assert.equal(r.body.contest.topLabel, 'NFC');
  assert.equal(r.body.contest.leftLabel, 'AFC');
});

test('reservation succeeds then duplicate gets 409', async () => {
  const a = await reserve([0, 1]);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.match(a.body.order.reference, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(a.body.order.amountCents, 2000);
  const b = await reserve([1]);
  assert.equal(b.status, 409);
  assert.deepEqual(b.body.taken, [1]);
});

test('concurrent requests for one square produce exactly one reservation', async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => reserve([50])));
  const codes = results.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 201).length, 1);
  assert.equal(codes.filter((c) => c === 409).length, 7);
  const n = db.get('SELECT COUNT(*) n FROM reservations WHERE contest_id = ? AND square_idx = 50 AND released_at IS NULL', contestId).n;
  assert.equal(n, 1);
});

test('required fields cannot be bypassed via the API', async () => {
  for (const bad of [{ fullName: '' }, { phone: '123' }, { playerName: '' }, { paymentMethod: 'bitcoin' }, { confirm: false }, { fullName: 'Cher' }]) {
    const r = await reserve([70], bad);
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
  }
  const r = await reserve([999]);
  assert.equal(r.status, 400);
});

test('public board never leaks phone numbers or player surnames', async () => {
  const r = await request(app).get(`/api/t/${T}/c/pool`);
  const s = JSON.stringify(r.body);
  assert.ok(!s.includes('555-0123'));
  assert.ok(!s.includes('Jones'));
  assert.equal(r.body.squares[0].n, 'Robert S.');
  assert.equal(r.body.squares[0].s, 'u');
});

test('idempotency key returns the same order', async () => {
  const a = await reserve([60], { idempotencyKey: 'abcdefgh1234' });
  const b = await reserve([60], { idempotencyKey: 'abcdefgh1234' });
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(a.body.order.reference, b.body.order.reference);
});

test('admin endpoints require auth, membership and CSRF', async () => {
  assert.equal((await request(app).get(`/api/admin/t/${T}/c/${contestId}/orders`)).status, 401);
  const other = request.agent(app);
  const otherCsrf = await signup(other, 'intruder@example.com', 'otherteam');
  assert.equal((await other.get(`/api/admin/t/${T}/c/${contestId}/orders`)).status, 403);
  assert.equal((await other.post(`/api/admin/t/${T}/c/${contestId}/payment`).set('x-csrf-token', otherCsrf).send({ status: 'paid', orderId: 1 })).status, 403);
  assert.equal((await agent.post(`/api/admin/t/${T}/c/${contestId}/payment`).send({ status: 'paid', orderId: 1 })).status, 403, 'missing CSRF');
});

test('payment transitions: unpaid -> paid -> unpaid, and release frees the square with history', async () => {
  const orders = (await agent.get(`/api/admin/t/${T}/c/${contestId}/orders`)).body.orders;
  const order = orders.find((o) => o.items.some((i) => i.square_idx === 0));
  const item = order.items.find((i) => i.square_idx === 0);
  let r = await agent.post(`/api/admin/t/${T}/c/${contestId}/payment`).set('x-csrf-token', csrf).send({ status: 'paid', itemIds: [item.id] });
  assert.equal(r.status, 200);
  let board = (await request(app).get(`/api/t/${T}/c/pool`)).body;
  assert.equal(board.squares[0].s, 'p');
  assert.equal(board.counts.paid, 1);
  r = await agent.post(`/api/admin/t/${T}/c/${contestId}/payment`).set('x-csrf-token', csrf).send({ status: 'unpaid', itemIds: [item.id] });
  board = (await request(app).get(`/api/t/${T}/c/pool`)).body;
  assert.equal(board.squares[0].s, 'u');

  await agent.post(`/api/admin/t/${T}/c/${contestId}/payment`).set('x-csrf-token', csrf).send({ status: 'paid', itemIds: [item.id] });
  r = await agent.post(`/api/admin/t/${T}/c/${contestId}/release`).set('x-csrf-token', csrf).send({ itemIds: [item.id], confirm: true });
  assert.equal(r.status, 409, 'paid release needs explicit confirmation');
  r = await agent.post(`/api/admin/t/${T}/c/${contestId}/release`).set('x-csrf-token', csrf).send({ itemIds: [item.id], confirm: true, confirmPaid: true, reason: 'test' });
  assert.equal(r.status, 200);
  board = (await request(app).get(`/api/t/${T}/c/pool`)).body;
  assert.equal(board.squares[0].s, 'a');
  const hist = db.get('SELECT released_at FROM reservations WHERE id = ?', item.id);
  assert.ok(hist.released_at, 'history preserved');
  assert.equal((await reserve([0])).status, 201, 'square can be re-reserved');
});

test('digits: blocked while open without confirm, each axis is a permutation, cannot be republished', async () => {
  let r = await agent.post(`/api/admin/t/${T}/c/${contestId}/digits`).set('x-csrf-token', csrf).send({ confirm: true });
  assert.equal(r.status, 409);
  await agent.post(`/api/admin/t/${T}/c/${contestId}/status`).set('x-csrf-token', csrf).send({ status: 'closed' });
  assert.equal((await reserve([80])).status, 409, 'closed pool rejects reservations');
  r = await agent.post(`/api/admin/t/${T}/c/${contestId}/digits`).set('x-csrf-token', csrf).send({ confirm: true });
  assert.equal(r.status, 200);
  for (const axis of ['top', 'left']) assert.deepEqual([...r.body.digits[axis]].sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  r = await agent.post(`/api/admin/t/${T}/c/${contestId}/digits`).set('x-csrf-token', csrf).send({ confirm: true });
  assert.equal(r.status, 409);
});

test('manual scoring determines quarter winners automatically', async () => {
  const games = (await agent.get(`/api/admin/t/${T}/c/${contestId}`)).body.games;
  const r = await agent.patch(`/api/admin/t/${T}/c/${contestId}/games/${games[0].id}`).set('x-csrf-token', csrf)
    .send({ homeLines: [7, 3, 0, 7], awayLines: [0, 10, 7, 3], state: 'post', period: 4 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const board = (await request(app).get(`/api/t/${T}/c/pool`)).body;
  assert.equal(board.contest.status, 'final');
  assert.equal(board.periods.length, 4);
  assert.ok(board.periods.every((p) => p.complete));
  const final = board.periods.find((p) => p.key === 'final');
  assert.equal(final.top, 20); // away (top) total
  assert.equal(final.left, 17);
  const results = db.all('SELECT * FROM results WHERE contest_id = ?', contestId);
  assert.equal(results.length, 4);
});

test('computeSquares rolls unsold winners to the next period', () => {
  const settings = { grid: 10, price_cents: 1000, top_side: 'away', payouts: { mode: 'percent', basis: 'full', pool_percent: 100, periods: { q1: 25, q2: 25, q3: 25, final: 25 }, unsold: 'rollover' },
    digits: { top: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], left: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], published_at: 'x' } };
  const game = { state: 'post', period: 4, homeScore: 14, awayScore: 3, homeLines: [7, 0, 7, 0], awayLines: [0, 3, 0, 0] };
  // q1: away 0, home 7 -> row 7 col 0 = idx 70 (unsold); q2: away 3 home 7 -> idx 73 (sold)
  const res = computeSquares(settings, game, [{ id: 1, square_idx: 73, payment_status: 'paid', order_id: 9, display_name: 'Win N.' }]);
  const [q1, q2] = res.periods;
  assert.equal(q1.square, 70);
  assert.ok(q1.rolled);
  assert.equal(q2.square, 73);
  assert.equal(q2.winner.name, 'Win N.');
  assert.equal(q2.amount, 50000, 'q2 gets its own 25% plus rolled q1');
  assert.equal(potInfo(settings, 1).prizePool, 100000);
});

test('5x5 grid maps two digits per cell', () => {
  const settings = { grid: 5, price_cents: 100, top_side: 'home', payouts: { mode: 'percent', basis: 'sold', pool_percent: 50, periods: { q1: 0, q2: 0, q3: 0, final: 100 }, unsold: 'house' },
    digits: { top: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0], left: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], published_at: 'x' } };
  const game = { state: 'post', period: 4, homeScore: 21, awayScore: 10, homeLines: [], awayLines: [] };
  const res = computeSquares(settings, game, []);
  // top=home 21 -> digit 1 at pos 8 -> col 4; left=away 10 -> digit 0 at pos 0 -> row 0
  assert.equal(res.periods[0].square, 4);
  assert.ok(res.periods[0].house);
});

test('pickem ranking, tiebreaker and split payouts', () => {
  const games = [{ id: 1, state: 'post', homeScore: 20, awayScore: 10, startTime: '2026-01-01' }, { id: 2, state: 'post', homeScore: 3, awayScore: 30, startTime: '2026-01-02' }];
  const entries = [
    { id: 1, tiebreaker: 30, picks: { 1: { pick: 'home' }, 2: { pick: 'away' } } },
    { id: 2, tiebreaker: 40, picks: { 1: { pick: 'home' }, 2: { pick: 'away' } } },
    { id: 3, tiebreaker: 33, picks: { 1: { pick: 'away' }, 2: { pick: 'away' } } },
  ];
  const r = computePickem({ scoring: 'straight', tiebreaker: true, price_cents: 1000, payouts: { pool_percent: 100, places: [70, 30] } }, games, entries);
  assert.deepEqual(r.rows.map((x) => x.id), [1, 2, 3]);
  assert.equal(r.rows[0].payout, 2100);
  assert.equal(r.rows[1].payout, 900);
  assert.ok(r.allFinal);
});

test('CSV cells are protected from formula injection', () => {
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('a,b'), '"a,b"');
});

test('secure shuffle returns a permutation', () => {
  const p = secureShuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual([...p].sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('pages render for apex, tenant subdomain and contest', async () => {
  assert.equal((await request(app).get('/').set('Host', 'localhost')).status, 200);
  const home = await request(app).get('/').set('Host', `${T}.localhost`);
  assert.equal(home.status, 200);
  assert.match(home.text, /"tenant"/);
  const c = await request(app).get('/pool').set('Host', `${T}.localhost`);
  assert.equal(c.status, 200);
  assert.equal((await request(app).get('/nope').set('Host', `${T}.localhost`)).status, 404);
});

test('signup requires email confirmation when enabled; confirming signs in; password reset works', async () => {
  const { config } = await import('../server/config.js');
  config.requireEmailVerification = true;
  try {
    const a = request.agent(app);
    const s = await a.post('/api/auth/signup').send({ name: 'New Coach', email: 'verify@example.com', password: 'longenough-1', orgName: 'Verify Team', slug: 'verifyteam' });
    assert.equal(s.status, 201);
    assert.equal(s.body.verify, true);
    assert.equal((await a.get('/api/auth/me')).body.user, null, 'no session before confirming');
    const l = await a.post('/api/auth/login').send({ email: 'verify@example.com', password: 'longenough-1' });
    assert.equal(l.status, 403);
    assert.equal(l.body.unverified, true);
    const mail = db.get("SELECT body_text FROM email_outbox WHERE to_email = 'verify@example.com' ORDER BY id DESC LIMIT 1").body_text;
    const token = /verify\?token=([\w-]+)/.exec(mail)[1];
    const v = await a.post('/api/auth/verify').send({ token });
    assert.equal(v.status, 200);
    assert.equal(v.body.slug, 'verifyteam');
    assert.equal((await a.get('/api/auth/me')).body.user.email, 'verify@example.com');

    await request(app).post('/api/auth/forgot').send({ email: 'verify@example.com' });
    const resetMail = db.get("SELECT body_text FROM email_outbox WHERE to_email = 'verify@example.com' AND subject LIKE '%Reset%' ORDER BY id DESC LIMIT 1").body_text;
    const rt = /reset\?token=([\w-]+)/.exec(resetMail)[1];
    assert.equal((await request(app).post('/api/auth/reset').send({ token: rt, password: 'brand-new-pass-2' })).status, 200);
    assert.equal((await request(app).post('/api/auth/login').send({ email: 'verify@example.com', password: 'brand-new-pass-2' })).status, 200);
    assert.equal((await request(app).post('/api/auth/reset').send({ token: rt, password: 'another-pass-3' })).status, 400, 'reset links are single-use');
  } finally {
    config.requireEmailVerification = false;
  }
});

test('roster: pick a player on entry, edits sync to open pools, removal keeps history', async () => {
  const add = await agent.post(`/api/admin/t/${T}/players`).set('x-csrf-token', csrf).send({ players: [{ number: '12', firstName: 'Jake', lastName: 'Smith' }, { number: '7', firstName: 'Ava', lastName: 'Martinez' }] });
  assert.equal(add.status, 201);
  const players = (await agent.get(`/api/admin/t/${T}/players`)).body.players;
  assert.deepEqual(players.map((p) => p.number), ['7', '12'], 'sorted by number');
  const jake = players.find((p) => p.first_name === 'Jake');

  const c = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Roster Pool', slug: 'roster', settings: { deadline: FUTURE_DL, price_cents: 500, payment: { methods: ['cash'] } },
    games: [{ provider: 'manual', home: { name: 'A' }, away: { name: 'B' } }],
  });
  await agent.post(`/api/admin/t/${T}/c/${c.body.contest.id}/status`).set('x-csrf-token', csrf).send({ status: 'open' });
  const board = (await request(app).get(`/api/t/${T}/c/roster`)).body;
  assert.ok(board.roster.some((r) => r.label === '#12 · Jake S.'), 'public label hides surname');
  assert.ok(!JSON.stringify(board.roster).includes('Smith'));

  const r = await request(app).post(`/api/t/${T}/c/roster/reservations`).send({ ...person, paymentMethod: 'cash', playerName: undefined, playerId: jake.id, squares: [5] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const order = () => ({ ...db.get("SELECT player_id, player_name, player_number FROM orders WHERE reference = ?", r.body.order.reference) });
  assert.deepEqual(order(), { player_id: jake.id, player_name: 'Jake Smith', player_number: '12' });
  const statsFor = async (q) => (await agent.get(`/api/admin/t/${T}/players${q}`)).body.players.find((p) => p.id === jake.id).squares;
  assert.equal(await statsFor(`?contests=${c.body.contest.id}`), 1, 'stats limited to the selected pool');
  assert.equal(await statsFor('?contests=999999'), 0, 'other pools excluded');
  assert.equal((await request(app).get(`/api/t/${T}/c/roster/leaderboard`)).status, 404, 'leaderboard off by default');
  await agent.patch(`/api/admin/t/${T}/c/${c.body.contest.id}`).set('x-csrf-token', csrf).send({ settings: { show_leaderboard: true } });
  const lb = (await request(app).get(`/api/t/${T}/c/roster/leaderboard`)).body.players;
  assert.deepEqual(lb.slice(0, 2).map((p) => [p.rank, p.name, p.sold]), [[1, 'Jake S.', 1], [2, 'Ava M.', 0]]);
  assert.ok(!JSON.stringify(lb).includes('Smith'), 'leaderboard hides surnames');

  await agent.patch(`/api/admin/t/${T}/players/${jake.id}`).set('x-csrf-token', csrf).send({ number: '21', firstName: 'Jacob', lastName: 'Smith' });
  assert.equal(order().player_number, '21', 'open pool picks up the edit');

  await agent.post(`/api/admin/t/${T}/c/${c.body.contest.id}/status`).set('x-csrf-token', csrf).send({ status: 'final' });
  await agent.patch(`/api/admin/t/${T}/players/${jake.id}`).set('x-csrf-token', csrf).send({ number: '99', firstName: 'Jacob', lastName: 'Smith' });
  assert.equal(order().player_number, '21', 'final pool keeps its snapshot');

  assert.equal((await agent.delete(`/api/admin/t/${T}/players/${jake.id}`).set('x-csrf-token', csrf)).status, 200);
  assert.deepEqual(order(), { player_id: jake.id, player_name: 'Jacob Smith', player_number: '21' }, 'history retained after removal');
  const after = (await agent.get(`/api/admin/t/${T}/players`)).body.players;
  assert.ok(!after.some((p) => p.id === jake.id), 'removed player hidden from roster');
  const bad = await request(app).post(`/api/t/${T}/c/pool/reservations`).send({ ...person, playerId: jake.id, squares: [77] });
  assert.equal(bad.status === 400 || bad.status === 409, true, 'removed player cannot be picked');
});

test('multi-game squares: one board, pool split per game, final only after every game ends', async () => {
  const settings = { grid: 10, price_cents: 1000, top_side: 'away', payouts: { mode: 'percent', basis: 'full', pool_percent: 60, periods: { q1: 25, q2: 25, q3: 25, final: 25 }, unsold: 'house' },
    digits: { top: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], left: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], published_at: 'x' } };
  const g = (id, state, away, home) => ({ id, state, period: state === 'pre' ? 0 : 4, awayScore: away, homeScore: home, awayLines: [away, 0, 0, 0], homeLines: [home, 0, 0, 0], away: { abbr: `A${id}` }, home: { abbr: `H${id}` } });
  const res = computeSquares(settings, [g(1, 'post', 3, 7), g(2, 'post', 10, 14), g(3, 'pre', 0, 0)], [{ id: 1, square_idx: 73, payment_status: 'paid', order_id: 1, display_name: 'Win A.' }]);
  assert.equal(res.pot.prizePool, 60000);
  assert.equal(res.pot.games, 3);
  assert.equal(res.periods.length, 12, '4 periods x 3 games');
  assert.equal(res.periods.filter((p) => p.gameIndex === 0).reduce((a, p) => a + p.base, 0), 20000, 'each game gets a third');
  assert.equal(res.periods.find((p) => p.key === '1:final').winner.name, 'Win A.');
  assert.ok(res.periods.find((p) => p.key === '2:final').house, 'square 44 unsold');
  assert.ok(res.periods.filter((p) => p.gameIndex === 2).every((p) => !p.complete));

  const c = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Thanksgiving Squares', slug: 'tday', settings: { deadline: FUTURE_DL, price_cents: 500, payment: { methods: ['cash'] } },
    games: [1, 2, 3].map((k) => ({ provider: 'manual', name: `Game ${k}`, home: { name: `Home ${k}` }, away: { name: `Away ${k}` } })),
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.contest.id;
  await agent.post(`/api/admin/t/${T}/c/${id}/status`).set('x-csrf-token', csrf).send({ status: 'closed' });
  await agent.post(`/api/admin/t/${T}/c/${id}/digits`).set('x-csrf-token', csrf).send({ confirm: true });
  const games = (await agent.get(`/api/admin/t/${T}/c/${id}`)).body.games;
  assert.equal(games.length, 3);
  for (const [k, gm] of games.entries()) {
    await agent.patch(`/api/admin/t/${T}/c/${id}/games/${gm.id}`).set('x-csrf-token', csrf).send({ homeLines: [7, 0, 0, 0], awayLines: [3, 0, 0, 0], state: 'post', period: 4 });
    const board = (await request(app).get(`/api/t/${T}/c/tday`)).body;
    assert.equal(board.contest.status, k < 2 ? 'closed' : 'final', `final only after game ${k + 1}`);
  }
});

test('TBD game with autolink is stored and exposed to admins', async () => {
  const c = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Super Bowl Pool', slug: 'sb', settings: { deadline: FUTURE_DL, price_cents: 1000, top_label: 'NFC CHAMPIONS', left_label: 'AFC CHAMPIONS', payment: { methods: ['cash'] } },
    games: [{ provider: 'manual', name: 'Super Bowl', startTime: '2027-02-14T23:30:00Z', away: { name: 'NFC Champion' }, home: { name: 'AFC Champion' }, autolink: { league: 'nfl', seasontype: 3, week: 5 } }],
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const games = (await agent.get(`/api/admin/t/${T}/c/${c.body.contest.id}`)).body.games;
  assert.deepEqual(games[0].autolink, { league: 'nfl', seasontype: 3, week: 5 });
});

test('verification helpers: period cut-offs and consistency checks', async () => {
  const { scoreAt, consistencyIssues } = await import('../server/lib/verify.js');
  const snap = { state: 'in', period: 3, homeLines: [7, 3, 0], awayLines: [0, 10, 7], homeScore: 10, awayScore: 17 };
  assert.deepEqual(scoreAt(snap, 'q1'), { home: 7, away: 0 });
  assert.deepEqual(scoreAt(snap, 'q2'), { home: 10, away: 10 });
  assert.equal(scoreAt(snap, 'q3'), null, 'Q3 still in progress');
  assert.equal(scoreAt(snap, 'final'), null);
  const fin = { state: 'post', period: 5, homeLines: [7, 3, 0, 7, 3], awayLines: [0, 10, 7, 0, 0], homeScore: 20, awayScore: 17 };
  assert.deepEqual(scoreAt(fin, 'final'), { home: 20, away: 17 }, 'final includes OT');
  assert.deepEqual(consistencyIssues(fin), []);
  assert.equal(consistencyIssues({ ...fin, homeScore: 21 }).length, 1);
});

test('per-game numbers: same squares, different axis numbers for each game', () => {
  const base = { grid: 10, price_cents: 100, top_side: 'away', payouts: { mode: 'percent', basis: 'full', pool_percent: 100, periods: { q1: 0, q2: 0, q3: 0, final: 100 }, unsold: 'house' } };
  const id = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const rev = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
  const settings = { ...base, digits: { published_at: 'x', top: id, left: id, games: { 1: { top: id, left: id }, 2: { top: rev, left: rev } } } };
  const g = (gid) => ({ id: gid, state: 'post', period: 4, awayScore: 21, homeScore: 14, awayLines: [], homeLines: [], away: { abbr: 'A' }, home: { abbr: 'H' } });
  const res = computeSquares(settings, [g(1), g(2)], []);
  assert.equal(res.periods.find((p) => p.key === '1:final').square, 41, 'game 1: row 4, col 1');
  assert.equal(res.periods.find((p) => p.key === '2:final').square, 58, 'game 2: reversed numbers -> row 5, col 8');
});

test('score audit lists every result; disputed results need an explicit, logged approval', async () => {
  let r = await agent.get(`/api/admin/t/${T}/c/${contestId}/scoring-audit`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.results.length, 4);
  const fin = r.body.results.find((x) => x.key === 'final');
  assert.deepEqual([fin.scores.top, fin.scores.left, fin.scores.topDigit, fin.scores.leftDigit], [20, 17, 0, 7]);
  const d = db.get('SELECT settings FROM contests WHERE id = ?', contestId);
  const digits = JSON.parse(d.settings).digits;
  assert.equal(fin.position.col, digits.top.indexOf(0) + 1);
  assert.equal(fin.position.row, digits.left.indexOf(7) + 1);
  assert.equal(fin.verify.status, 'manual', 'manually scored games are organizer-confirmed');
  assert.ok(r.body.feed && typeof r.body.feed.requests === 'number');

  db.run("UPDATE results SET verify_status = 'mismatch' WHERE contest_id = ? AND period_key = 'final'", contestId);
  const url = `/api/admin/t/${T}/c/${contestId}/results/final/approve`;
  assert.equal((await agent.post(url).set('x-csrf-token', csrf).send({})).status, 400, 'confirmation required');
  assert.equal((await agent.post(url).set('x-csrf-token', csrf).send({ confirm: true, note: 'checked box score' })).status, 200);
  assert.equal(db.get("SELECT verify_status s FROM results WHERE contest_id = ? AND period_key = 'final'", contestId).s, 'manual');
  assert.equal((await agent.post(url).set('x-csrf-token', csrf).send({ confirm: true })).status, 404, 'nothing left to approve');
  assert.ok(db.get("SELECT 1 FROM audit_log WHERE contest_id = ? AND action = 'result_approved_manually'", contestId));
});

test('payment status is hidden by default; player tag shows only when enabled and never a full surname', async () => {
  const row = db.get('SELECT settings FROM contests WHERE id = ?', contestId);
  const original = row.settings;
  const set = (patch) => db.run('UPDATE contests SET settings = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(original), ...patch }), contestId);
  const taken = db.get('SELECT order_id, square_idx FROM reservations WHERE contest_id = ? AND released_at IS NULL LIMIT 1', contestId);
  db.run("UPDATE orders SET player_name = 'Jake Sullivan', player_number = '12' WHERE id = ?", taken.order_id);
  try {
    set({ show_paid: false, show_player: false });
    let b = (await request(app).get(`/api/t/${T}/c/pool`)).body;
    assert.ok(b.squares.filter((q) => q.s !== 'a').every((q) => q.s === 't'), 'everyone sees "taken"');
    assert.equal(b.counts.paid, undefined);
    assert.equal(b.counts.taken, b.counts.total - b.counts.available);
    assert.equal(b.squares[taken.square_idx].p, undefined);
    assert.ok(!JSON.stringify(b).includes('"paid"'));

    set({ show_paid: false, show_player: true });
    b = (await request(app).get(`/api/t/${T}/c/pool`)).body;
    assert.equal(b.squares[taken.square_idx].p, '#12 Jake S.');
    assert.equal(b.squares[taken.square_idx].pn, '#12');
    assert.ok(!JSON.stringify(b).includes('Sullivan'));

    const admin = (await agent.get(`/api/admin/t/${T}/c/${contestId}`)).body.board;
    assert.ok(admin.squares.filter((q) => q.s !== 'a').every((q) => q.s === 'p' || q.s === 'u'), 'admins always see payment status');
  } finally {
    db.run('UPDATE contests SET settings = ? WHERE id = ?', original, contestId);
  }
});

test('push: only real push services accepted; winners alert once, personalized for owners; dead endpoints removed', async () => {
  const { sweepPush, setPushSender } = await import('../server/lib/push.js');
  const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };
  const url = `/api/t/${T}/c/pool/push`;
  let r = await request(app).post(url).send({ subscription: { endpoint: 'https://evil.example.com/x', keys } });
  assert.equal(r.status, 400, 'arbitrary hosts are rejected (SSRF)');
  r = await request(app).post(url).send({ subscription: { endpoint: 'http://fcm.googleapis.com/fcm/send/abc', keys } });
  assert.equal(r.status, 400, 'https only');

  const fan = 'https://fcm.googleapis.com/fcm/send/fan-device';
  const owner = 'https://web.push.apple.com/owner-device';
  assert.equal((await request(app).post(url).send({ subscription: { endpoint: fan, keys }, prefs: { results: 'all' } })).status, 200);
  assert.equal((await request(app).post(url).send({ subscription: { endpoint: owner, keys }, prefs: { results: 'mine', final: true } })).status, 200);
  const st = await request(app).get(`${url}?endpoint=${encodeURIComponent(owner)}`);
  assert.equal(st.body.subscribed, true);
  assert.equal(st.body.prefs.results, 'mine');

  let finalRes = db.get('SELECT winner_order_id FROM results WHERE contest_id = ? AND winner_order_id IS NOT NULL LIMIT 1', contestId);
  if (!finalRes) {
    const o = db.get('SELECT order_id FROM reservations WHERE contest_id = ? AND released_at IS NULL LIMIT 1', contestId);
    db.run("UPDATE results SET winner_order_id = ?, winner_name = 'Robert S.' WHERE contest_id = ? AND period_key = 'final'", o.order_id, contestId);
    finalRes = { winner_order_id: o.order_id };
  }
  const ownerDevice = db.get('SELECT device_id FROM order_devices WHERE order_id = ?', finalRes.winner_order_id)?.device_id || 'owner-dev';
  if (ownerDevice === 'owner-dev') db.run('INSERT INTO order_devices(order_id, device_id) VALUES (?,?)', finalRes.winner_order_id, ownerDevice);
  db.run("UPDATE push_subscriptions SET created_at = '2000-01-01T00:00:00.000Z' WHERE contest_id = ?", contestId);
  db.run('UPDATE push_subscriptions SET device_id = ? WHERE endpoint = ?', ownerDevice, owner);
  db.run("UPDATE results SET verify_status = 'manual', updated_at = ?, verified_at = ? WHERE contest_id = ?", new Date().toISOString(), new Date().toISOString(), contestId);

  const sent = [];
  setPushSender(async (sub, payload) => { sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }); });
  await sweepPush(db);
  const fanMsgs = sent.filter((m) => m.endpoint === fan);
  const ownerMsgs = sent.filter((m) => m.endpoint === owner);
  const winners = db.all("SELECT period_key FROM results WHERE contest_id = ? AND winner_order_id IS NOT NULL", contestId).length;
  assert.ok(fanMsgs.some((m) => /wins \$/.test(m.body)), 'fans get every winner');
  assert.ok(fanMsgs.length >= winners);
  assert.ok(ownerMsgs.some((m) => m.title.startsWith('🏆 Your square won!')), 'owners get a personal alert');
  assert.ok(ownerMsgs.every((m) => m.title.startsWith('🏆 Your square won!') || m.title.includes('is final')), '"mine" filters other winners');
  assert.ok(sent.every((m) => m.url.includes('/pool')));

  sent.length = 0;
  await sweepPush(db);
  assert.equal(sent.length, 0, 'each event is sent once');

  db.run("UPDATE results SET data = json_set(data, '$.top', 99), updated_at = ? WHERE contest_id = ? AND period_key = 'q1'", new Date().toISOString(), contestId);
  setPushSender(async (sub) => { if (sub.endpoint === fan) { const e = new Error('gone'); e.statusCode = 410; throw e; } sent.push(sub.endpoint); });
  await sweepPush(db);
  assert.equal(db.get('SELECT COUNT(*) n FROM push_subscriptions WHERE endpoint = ?', fan).n, 0, 'expired endpoint removed');
  setPushSender(async () => {});
});

test('entry deadline is required, locks entries and draws numbers once (never redraws)', async () => {
  const { enforceDeadlines } = await import('../server/lib/games.js');
  const kickoff = new Date(Date.now() + 30 * 60e3).toISOString();
  const create = (slug, settings, game = {}) => agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: `DL ${slug}`, slug, settings: { price_cents: 500, payment: { methods: ['cash'] }, ...settings },
    games: [{ provider: 'manual', name: 'Soon', home: { name: 'Home FC', abbr: 'HOM' }, away: { name: 'Away FC', abbr: 'AWY' }, ...game }],
  });
  assert.equal((await create('nodl', {})).status, 400, 'no deadline and no kickoff → rejected');
  const auto = await create('autodl', {}, { startTime: kickoff });
  assert.equal(auto.status, 201);
  assert.equal(new Date(auto.body.contest.settings.deadline).getTime(), new Date(kickoff).getTime() - 3600e3, 'defaults to 1 hour before kickoff');

  const open = (id) => agent.post(`/api/admin/t/${T}/c/${id}/status`).set('x-csrf-token', csrf).send({ status: 'open' });
  assert.equal((await open(auto.body.contest.id)).status, 400, 'cannot open once the deadline has passed');

  const soon = new Date(Date.now() + 60e3).toISOString();
  const c = await create('lockoff', { deadline: soon }, { startTime: kickoff });
  const id = c.body.contest.id;
  assert.equal((await open(id)).status, 200);
  const buy = (sq) => request(app).post(`/api/t/${T}/c/lockoff/reservations`).send({ ...person, paymentMethod: 'cash', squares: [sq] });
  assert.equal((await buy(5)).status, 201);

  db.run('UPDATE contests SET settings = json_set(settings, ?, ?) WHERE id = ?', '$.deadline', new Date(Date.now() - 1000).toISOString(), id);
  assert.equal((await buy(6)).status, 409, 'entries refused right at the deadline');
  assert.ok(enforceDeadlines(db).includes(id));
  let row = db.get('SELECT status, settings FROM contests WHERE id = ?', id);
  assert.equal(row.status, 'closed');
  const drawn = JSON.parse(row.settings).digits;
  assert.ok(drawn?.published_at, 'numbers auto-drawn at the deadline');
  assert.ok(db.get("SELECT 1 FROM audit_log WHERE contest_id = ? AND action = 'deadline_reached'", id));
  assert.equal(enforceDeadlines(db).length, 0, 'nothing left to do');
  assert.equal((await open(id)).status, 400, 'reopening needs a later deadline');
  row = db.get('SELECT settings FROM contests WHERE id = ?', id);
  assert.deepEqual(JSON.parse(row.settings).digits, drawn, 'numbers are never redrawn');

  // Admin locked early without drawing: numbers still get drawn at the deadline, once.
  const manual = await create('manualdl', { deadline: soon }, { startTime: kickoff });
  const mid = manual.body.contest.id;
  await open(mid);
  await agent.post(`/api/admin/t/${T}/c/${mid}/status`).set('x-csrf-token', csrf).send({ status: 'closed' });
  assert.equal(enforceDeadlines(db).includes(mid), false, 'not before the deadline');
  db.run('UPDATE contests SET settings = json_set(settings, ?, ?) WHERE id = ?', '$.deadline', new Date(Date.now() - 1000).toISOString(), mid);
  assert.ok(enforceDeadlines(db).includes(mid));
  assert.ok(JSON.parse(db.get('SELECT settings FROM contests WHERE id = ?', mid).settings).digits?.published_at);

  // Move lockoff's deadline back out so later tests can buy squares in it.
  db.run("UPDATE contests SET status = 'open', settings = json_set(settings, '$.deadline', ?) WHERE id = ?", FUTURE_DL, id);
});

test('new-entry emails go to the selected team admins only', async () => {
  const c = db.get("SELECT id, settings FROM contests WHERE slug = 'lockoff'");
  const owner = db.get("SELECT id, email FROM users WHERE email = 'owner@example.com'");
  const outsider = db.get("SELECT id FROM users WHERE email = 'intruder@example.com'");
  const r = await agent.patch(`/api/admin/t/${T}/c/${c.id}`).set('x-csrf-token', csrf).send({ settings: { notify_user_ids: [owner.id, outsider.id], notify_admin_email: '' } });
  assert.ok([200, 204].includes(r.status), JSON.stringify(r.body));
  const before = db.get('SELECT MAX(id) m FROM email_outbox').m || 0;
  const res = await request(app).post(`/api/t/${T}/c/lockoff/reservations`).send({ ...person, paymentMethod: 'cash', squares: [9] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await new Promise((ok) => setTimeout(ok, 50));
  const sent = db.all("SELECT to_email FROM email_outbox WHERE id > ? AND subject LIKE 'New %'", before).map((x) => x.to_email);
  assert.deepEqual(sent, [owner.email], 'non-members are never emailed');
});

test('payment reminders: standard and final emails for unpaid squares only, logged and throttled', async () => {
  const c = db.get("SELECT id FROM contests WHERE slug = 'lockoff'");
  const res = await request(app).post(`/api/t/${T}/c/lockoff/reservations`).send({ ...person, email: 'payer@example.com', paymentMethod: 'cash', squares: [41, 42] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const o = db.get('SELECT id FROM orders WHERE reference = ?', res.body.order.reference);
  const url = `/api/admin/t/${T}/c/${c.id}/orders/${o.id}/remind`;

  const pv = await agent.post(url).set('x-csrf-token', csrf).send({ kind: 'final', releaseAt: new Date(Date.now() + 864e5).toISOString(), tz: 'America/Chicago', preview: true });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.match(pv.body.subject, /Final notice/);
  assert.match(pv.body.html, /#42/);
  assert.ok(!db.get("SELECT 1 FROM email_outbox WHERE to_email = 'payer@example.com' AND subject LIKE '%Reminder%'"), 'preview does not send');

  const sent = await agent.post(url).set('x-csrf-token', csrf).send({ kind: 'standard' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const mail = db.get("SELECT subject, body_text FROM email_outbox WHERE to_email = 'payer@example.com' ORDER BY id DESC LIMIT 1");
  assert.match(mail.subject, /^Reminder: payment/);
  assert.match(mail.body_text, /#42, #43/);
  assert.equal(db.get('SELECT reminder_count n FROM orders WHERE id = ?', o.id).n, 1);
  assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'payment_reminder' AND target = ?", `order:${o.id}`));
  assert.equal((await agent.post(url).set('x-csrf-token', csrf).send({ kind: 'final' })).status, 409, 'throttled');
  const tl = (await agent.get(`/api/admin/t/${T}/contributors/${o.id}/history`)).body.timeline;
  const rem = tl.filter((t) => t.action === 'payment_reminder' || t.email?.kind === 'reminder');
  assert.equal(rem.length, 1, 'reminder action and its email are one timeline item');
  assert.ok(rem[0].email && rem[0].emailId);
  const act = (await agent.get(`/api/admin/t/${T}/c/${c.id}/audit`)).body;
  assert.ok(act.log.find((a) => a.action === 'payment_reminder').mail, 'pool activity reminder carries its email');
  assert.ok(!act.emails.some((e) => e.kind === 'reminder'), 'no duplicate email row');

  await agent.post(`/api/admin/t/${T}/c/${c.id}/payment`).set('x-csrf-token', csrf).send({ status: 'paid', orderId: o.id });
  db.run('UPDATE orders SET reminded_at = NULL WHERE id = ?', o.id);
  assert.equal((await agent.post(url).set('x-csrf-token', csrf).send({ kind: 'standard' })).status, 409, 'nothing unpaid');
  const unpaid = (await agent.get(`/api/admin/t/${T}/unpaid`)).body.orders;
  assert.ok(!unpaid.some((x) => x.id === o.id));
});

test('team admins: owners rename and change access, the last owner is protected, admins can only edit themselves', async () => {
  const second = request.agent(app);
  const otherCsrf = await signup(second, 'coach@example.com', 'coachteam');
  const coach = db.get("SELECT id FROM users WHERE email = 'coach@example.com'");
  const ownerId = db.get("SELECT id FROM users WHERE email = 'owner@example.com'").id;
  const tid = db.get('SELECT id FROM tenants WHERE slug = ?', T).id;
  db.run("INSERT INTO memberships(user_id, tenant_id, role) VALUES (?, ?, 'admin')", coach.id, tid);
  const patch = (a, token, uid, body) => a.patch(`/api/admin/t/${T}/members/${uid}`).set('x-csrf-token', token).send(body);

  assert.equal((await patch(agent, csrf, coach.id, { name: 'Coach Dave', role: 'owner' })).status, 200);
  assert.equal(db.get('SELECT name FROM users WHERE id = ?', coach.id).name, 'Coach Dave');
  assert.equal(db.get('SELECT role FROM memberships WHERE user_id = ? AND tenant_id = ?', coach.id, tid).role, 'owner');
  assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'member_updated' AND tenant_id = ?", tid));

  assert.equal((await patch(agent, csrf, coach.id, { role: 'admin' })).status, 200);
  assert.equal((await patch(second, otherCsrf, ownerId, { name: 'Hacked' })).status, 403, 'admins cannot edit others');
  assert.equal((await patch(second, otherCsrf, coach.id, { role: 'owner' })).status, 403, 'admins cannot promote themselves');
  assert.equal((await patch(second, otherCsrf, coach.id, { name: 'Dave R.' })).status, 200, 'admins can rename themselves');
  assert.equal((await patch(agent, csrf, ownerId, { role: 'admin' })).status, 409, 'last owner cannot be demoted');
  assert.equal((await patch(agent, csrf, ownerId, { name: '' })).status, 400);
});

test('venmo QR is generated from the pool handle with amount and memo', async () => {
  const r = await request(app).get(`/api/t/${T}/c/pool/venmo-qr.svg?amount=2000&note=Test%20Pool%20ABCD-EFGH`);
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /image\/svg\+xml/);
  assert.match(String(r.body || r.text), /<svg/);
  assert.equal((await request(app).get(`/api/t/${T}/c/lockoff/venmo-qr.svg`)).status, 404, 'no handle, no code');
});

test('venmo phone last-4 is validated, stored and shown to payers', async () => {
  const patch = (last4) => agent.patch(`/api/admin/t/${T}/c/${contestId}`).set('x-csrf-token', csrf).send({ settings: { payment: { venmo_last4: last4 } } });
  assert.equal((await patch('12a')).status, 400);
  assert.equal((await patch('12345')).status, 400);
  assert.equal((await patch('4821')).status, 200);
  const b = (await request(app).get(`/api/t/${T}/c/pool`)).body;
  assert.equal(b.contest.payment.venmoLast4, '4821');
  assert.equal((await patch('')).status, 200, 'can be cleared');
});

test('dashboard to-do lists unpaid orders across pools and clears once marked paid', async () => {
  const r = await agent.get(`/api/admin/t/${T}/unpaid`);
  assert.equal(r.status, 200);
  assert.ok(r.body.orders.length > 0);
  const o = r.body.orders[0];
  assert.ok(o.due_cents > 0 && o.reference && o.title);
  assert.equal((await agent.post(`/api/admin/t/${T}/c/${o.contest_id}/payment`).set('x-csrf-token', csrf).send({ status: 'paid', orderId: o.id })).status, 200);
  const after = (await agent.get(`/api/admin/t/${T}/unpaid`)).body.orders;
  assert.ok(!after.some((x) => x.id === o.id));
  assert.equal((await request(app).get(`/api/admin/t/${T}/unpaid`)).status, 401);
});

test('contributors are owner-only and aggregate spend; activity log names who took which squares; players show money raised', async () => {
  const r = await agent.get(`/api/admin/t/${T}/contributors`);
  assert.equal(r.status, 200);
  const rob = r.body.contributors.find((p) => p.name === 'Robert Smith');
  assert.ok(rob && rob.pools >= 1 && rob.items >= 1);
  assert.ok(rob.spentCents > 0, 'paid entries count toward spend');

  const coach = request.agent(app);
  const coachCsrf = await signup(coach, 'helper@example.com', 'helperteam');
  const tid = db.get('SELECT id FROM tenants WHERE slug = ?', T).id;
  db.run("INSERT INTO memberships(user_id, tenant_id, role) VALUES ((SELECT id FROM users WHERE email = 'helper@example.com'), ?, 'admin')", tid);
  assert.equal((await coach.get(`/api/admin/t/${T}/contributors`)).status, 403, 'admins (non-owners) cannot see contributors');
  assert.ok(coachCsrf);

  const log = (await agent.get(`/api/admin/t/${T}/c/${contestId}/audit`)).body.log;
  const made = log.find((a) => a.action === 'reservation_created' && a.subject);
  assert.ok(made, 'reservation entries carry details');
  assert.equal(made.subject[0].name, 'Robert Smith');
  assert.ok(made.subject[0].squares.length >= 1 && made.subject[0].reference);
  assert.ok(log.some((a) => a.action === 'marked_paid' && a.subject?.[0]?.squares.length), 'payments show whose squares');

  const roster = await agent.get(`/api/admin/t/${T}/players`);
  assert.ok(roster.body.players.every((p) => typeof p.raisedCents === 'number' && typeof p.squares === 'number'));
});

test('privacy policy and terms are served on the main site and team sites, with the cookie notice', async () => {
  for (const host of ['localhost', `${T}.localhost`]) {
    const p = await request(app).get('/privacy').set('Host', host);
    assert.equal(p.status, 200);
    assert.match(p.text, /Privacy Policy/);
    assert.match(p.text, /contact you about future pools/);
    assert.match(p.text, /consent\.js/);
    const t = await request(app).get('/terms').set('Host', host);
    assert.equal(t.status, 200);
    assert.match(t.text, /Terms of Use/);
  }
});

test('platform admins oversee every team and account; others are forbidden; disabled accounts are locked out', async () => {
  assert.equal((await agent.get('/api/platform/tenants')).status, 403);
  const boss = request.agent(app);
  const bossCsrf = await signup(boss, 'boss@example.com', 'bossteam');
  db.run("UPDATE users SET is_platform_admin = 1 WHERE email = 'boss@example.com'");

  const ov = await boss.get('/api/platform/overview');
  assert.equal(ov.status, 200, JSON.stringify(ov.body));
  assert.ok(ov.body.tenants.n >= 2);
  const { tenants } = (await boss.get('/api/platform/tenants')).body;
  const team = tenants.find((t) => t.slug === T);
  assert.ok(team && team.owners.includes('owner@example.com'));
  const detail = (await boss.get(`/api/platform/tenants/${team.id}`)).body;
  assert.ok(detail.members.length && detail.contests.length && Array.isArray(detail.contributors));

  // Suspend + rename, then restore.
  let p = await boss.patch(`/api/platform/tenants/${team.id}`).set('x-csrf-token', bossCsrf).send({ status: 'suspended', name: 'Renamed Team' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual({ ...db.get('SELECT status, name FROM tenants WHERE id = ?', team.id) }, { status: 'suspended', name: 'Renamed Team' });
  await boss.patch(`/api/platform/tenants/${team.id}`).set('x-csrf-token', bossCsrf).send({ status: 'active', name: 'Test Team' });
  assert.equal(db.get('SELECT status FROM tenants WHERE id = ?', team.id).status, 'active');

  // Contributors across all teams carry their team.
  const c = (await boss.get('/api/platform/contributors')).body.contributors;
  assert.ok(c.length && c.every((x) => x.team));

  // Accounts: grant/revoke, self-protection, disable kills sessions and blocks login.
  const { users } = (await boss.get('/api/platform/users')).body;
  const me = users.find((u) => u.email === 'boss@example.com');
  const owner = users.find((u) => u.email === 'owner@example.com');
  assert.equal((await boss.patch(`/api/platform/users/${me.id}`).set('x-csrf-token', bossCsrf).send({ disabled: true })).status, 409);
  assert.equal((await boss.patch(`/api/platform/users/${me.id}`).set('x-csrf-token', bossCsrf).send({ platformAdmin: false })).status, 409);
  const victim = request.agent(app);
  await signup(victim, 'victim@example.com', 'victimteam');
  const vid = db.get("SELECT id FROM users WHERE email = 'victim@example.com'").id;
  assert.equal((await victim.get('/api/auth/me')).body.user.email, 'victim@example.com');
  p = await boss.patch(`/api/platform/users/${vid}`).set('x-csrf-token', bossCsrf).send({ disabled: true });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal((await victim.get('/api/auth/me')).body.user, null);
  const login = await request(app).post('/api/auth/login').send({ email: 'victim@example.com', password: 'correct-horse-1' });
  assert.equal(login.status, 403);
  await boss.patch(`/api/platform/users/${vid}`).set('x-csrf-token', bossCsrf).send({ disabled: false });
  assert.equal((await request(app).post('/api/auth/login').send({ email: 'victim@example.com', password: 'correct-horse-1' })).status, 200);
  p = await boss.patch(`/api/platform/users/${owner.id}`).set('x-csrf-token', bossCsrf).send({ platformAdmin: true });
  assert.equal(p.status, 200);
  assert.equal((await agent.get('/api/platform/overview')).status, 200);
  await boss.patch(`/api/platform/users/${owner.id}`).set('x-csrf-token', bossCsrf).send({ platformAdmin: false });
  assert.equal((await agent.get('/api/platform/overview')).status, 403);
  assert.equal((await boss.patch(`/api/platform/users/${vid}`).set('x-csrf-token', bossCsrf).send({ sendReset: true })).status, 200);
  assert.ok(db.get("SELECT id FROM email_outbox WHERE to_email = 'victim@example.com' AND subject LIKE '%password%'"));
});

test('SES inbound mail via signed SNS lands in the inbox, alerts platform admins, and can be replied to', async () => {
  const { config } = await import('../server/config.js');
  const { setSnsVerifier } = await import('../server/lib/inbound.js');
  const TOPIC = 'arn:aws:sns:us-east-1:123456789012:teampoolhub-inbound';
  config.inboundTopicArns = [TOPIC];
  const mime = ['From: Jane Doe <jane@example.org>', `To: ${config.legalEmail}`, 'Subject: Delete my data', 'Message-ID: <abc123@example.org>', 'Content-Type: text/plain; charset=utf-8', '', 'Please delete my info.', ''].join('\r\n');
  const ses = { notificationType: 'Received', mail: { messageId: 'ses-msg-1', source: 'jane@example.org', destination: [config.legalEmail] },
    receipt: { spamVerdict: { status: 'PASS' }, virusVerdict: { status: 'PASS' } }, content: mime };
  const sns = (topic) => JSON.stringify({ Type: 'Notification', MessageId: 'm1', TopicArn: topic, Message: JSON.stringify(ses), Timestamp: new Date().toISOString(), SignatureVersion: '1', Signature: 'x', SigningCertURL: 'https://sns.us-east-1.amazonaws.com/x.pem' });

  setSnsVerifier(async () => false);
  assert.equal((await request(app).post('/api/inbound/ses').set('content-type', 'text/plain').send(sns(TOPIC))).status, 403);
  setSnsVerifier(async () => true);
  assert.equal((await request(app).post('/api/inbound/ses').set('content-type', 'text/plain').send(sns('arn:aws:sns:us-east-1:999:evil'))).status, 403);
  const ok = await request(app).post('/api/inbound/ses').set('content-type', 'text/plain').send(sns(TOPIC));
  assert.equal(ok.status, 200);
  await request(app).post('/api/inbound/ses').set('content-type', 'text/plain').send(sns(TOPIC)); // duplicate delivery
  const rows = db.all("SELECT * FROM inbound_emails WHERE message_id = 'ses-msg-1'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, 'Delete my data');
  assert.equal(rows[0].from_addr, 'jane@example.org');
  assert.match(rows[0].body_text, /Please delete my info/);
  assert.ok(db.get("SELECT id FROM email_outbox WHERE to_email = 'boss@example.com' AND subject LIKE '%Delete my data%'"), 'platform admin alerted');

  const boss = request.agent(app);
  const login = await boss.post('/api/auth/login').send({ email: 'boss@example.com', password: 'correct-horse-1' });
  const bc = login.body.csrf;
  const list = (await boss.get('/api/platform/inbox')).body;
  assert.equal(list.address, config.legalEmail);
  const msg = list.messages.find((m) => m.subject === 'Delete my data');
  assert.equal(msg.read_at, null);
  const view = (await boss.get(`/api/platform/inbox/${msg.id}`)).body;
  assert.equal(view.message.body_html, undefined);
  assert.ok(db.get('SELECT read_at FROM inbound_emails WHERE id = ?', msg.id).read_at);
  const sent = await boss.post('/api/platform/mail').set('x-csrf-token', bc).send({ to: 'jane@example.org', subject: 'Re: Delete my data', text: 'Done.', inboundId: msg.id });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const out = db.get("SELECT * FROM email_outbox WHERE to_email = 'jane@example.org'");
  assert.equal(out.inbound_id, msg.id);
  assert.equal(out.sent_by, 'boss@example.com');
  assert.ok(db.get('SELECT replied_at FROM inbound_emails WHERE id = ?', msg.id).replied_at);
  assert.equal((await boss.get(`/api/platform/inbox/${msg.id}`)).body.replies.length, 1);
  await boss.patch(`/api/platform/inbox/${msg.id}`).set('x-csrf-token', bc).send({ archived: true });
  assert.equal((await boss.get('/api/platform/inbox')).body.messages.length, 0);
  assert.equal((await boss.get('/api/platform/inbox?archived=1')).body.messages.length, 1);
  assert.equal((await agent.get('/api/platform/inbox')).status, 403);
});

test('platform settings: secrets are encrypted at rest and masked, values apply live, admins only', async () => {
  const { config } = await import('../server/config.js');
  const boss = request.agent(app);
  const bc = (await boss.post('/api/auth/login').send({ email: 'boss@example.com', password: 'correct-horse-1' })).body.csrf;
  assert.equal((await agent.get('/api/platform/settings')).status, 403);
  assert.equal((await boss.put('/api/platform/settings/ses').set('x-csrf-token', bc).send({ region: 'not a region' })).status, 400);
  let r = await boss.put('/api/platform/settings/s3').set('x-csrf-token', bc).send({ region: 'us-east-1', bucket: 'tph-backups-test', prefix: 'tph/', access_key_id: 'AKIAABCDEFGHIJKLMNOP', secret_access_key: 'super-secret-value-1234', schedule_enabled: true, schedule_hour: '7' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const raw = db.get("SELECT value FROM platform_settings WHERE key = 's3.secret_access_key'").value;
  assert.match(raw, /^enc:v1:/);
  assert.ok(!raw.includes('super-secret'));
  assert.ok(!JSON.stringify(r.body).includes('super-secret'));
  assert.equal(r.body.s3.fields.secret_access_key.hint, '••••1234');
  assert.equal(r.body.s3.fields.access_key_id.value, 'AKIA…MNOP');
  assert.equal(config.s3.bucket, 'tph-backups-test');
  assert.equal(config.s3.credentials.secretAccessKey, 'super-secret-value-1234');
  assert.equal(config.s3.schedule_enabled, true);
  // Blank / masked values keep the saved secret.
  r = await boss.put('/api/platform/settings/s3').set('x-csrf-token', bc).send({ access_key_id: 'AKIA…MNOP', secret_access_key: '', schedule_hour: '9' });
  assert.equal(r.status, 200);
  assert.equal(config.s3.credentials.secretAccessKey, 'super-secret-value-1234');
  assert.equal(config.s3.schedule_hour, 9);
  // Reset falls back to env (unset here).
  await boss.put('/api/platform/settings/s3').set('x-csrf-token', bc).send({ clear: ['bucket'] });
  assert.equal(config.s3.enabled, false);
  assert.equal((await boss.post('/api/platform/backups').set('x-csrf-token', bc)).status, 409);
  assert.equal((await boss.get('/api/platform/backups')).body.backups.length, 0);
  // SES settings feed the mailer/inbox config.
  await boss.put('/api/platform/settings/ses').set('x-csrf-token', bc).send({ legal_email: 'privacy@localhost', inbound_topic_arns: 'arn:aws:sns:us-east-1:123456789012:teampoolhub-inbound' });
  assert.deepEqual(config.inboundTopicArns, ['arn:aws:sns:us-east-1:123456789012:teampoolhub-inbound']);
  assert.equal((await boss.put('/api/platform/settings/ses').set('x-csrf-token', bc).send({ inbound_topic_arns: 'nope' })).status, 400);
  // Subscription ARNs copied from the SNS console are accepted and reduced to the topic ARN.
  await boss.put('/api/platform/settings/ses').set('x-csrf-token', bc).send({ inbound_topic_arns: 'arn:aws:sns:us-east-1:513139407239:privacy-email-sns:85cecce0-6ec0-46a3-bc3d-5d324c94adfa' });
  assert.deepEqual(config.inboundTopicArns, ['arn:aws:sns:us-east-1:513139407239:privacy-email-sns']);
});

test('contributors: one email used for different people stays separate, linked, with per-person activity', async () => {
  const shared = 'family@example.com';
  const cr = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Shared Email Pool', slug: 'shared-email',
    settings: { deadline: FUTURE_DL, price_cents: 1000, payment: { methods: ['cash'] } },
    games: [{ provider: 'manual', name: 'G', home: { name: 'H' }, away: { name: 'A' } }],
  });
  assert.equal(cr.status, 201, JSON.stringify(cr.body));
  const cid = cr.body.contest.id;
  const order = (name, ref, squares) => {
    const { id } = db.run("INSERT INTO orders(contest_id, reference, full_name, phone, email, display_name, payment_method, amount_cents) VALUES (?,?,?,?,?,?, 'cash', ?)",
      cid, ref, name, '(732) 740-2397', shared, name, squares.length * 1000);
    for (const sq of squares) db.run('INSERT INTO reservations(contest_id, order_id, square_idx, amount_cents) VALUES (?,?,?,1000)', cid, id, sq);
  };
  order('Bill Reynolds', 'SHRD-0001', [60]);
  order('Alexis Jaskowski', 'SHRD-0002', [61, 62, 63]);
  const { contributors } = (await agent.get(`/api/admin/t/${T}/contributors`)).body;
  const bill = contributors.find((p) => p.name === 'Bill Reynolds');
  const alexis = contributors.find((p) => p.name === 'Alexis Jaskowski');
  assert.equal(bill.items, 1);
  assert.equal(bill.owedCents, 1000);
  assert.equal(alexis.items, 3);
  assert.deepEqual(bill.sharedWith, ['Alexis Jaskowski']);
  assert.deepEqual(alexis.sharedWith, ['Bill Reynolds']);
  assert.equal(bill.orders.length, 1);
  assert.equal(bill.orders[0].squares, '61');
  assert.equal(bill.orders[0].reference, 'SHRD-0001');
});

test('email history: receipts and reminders are tracked; automatic opens are separated; SES events update delivery; contributor history shows it all', async () => {
  const { config } = await import('../server/config.js');
  const { setSnsVerifier } = await import('../server/lib/inbound.js');
  const mc = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Mail Pool', slug: 'mailpool', settings: { deadline: FUTURE_DL, price_cents: 500, payment: { methods: ['cash'] } },
    games: [{ provider: 'manual', home: { name: 'A' }, away: { name: 'B' } }],
  });
  await agent.post(`/api/admin/t/${T}/c/${mc.body.contest.id}/status`).set('x-csrf-token', csrf).send({ status: 'open' });
  const res = await request(app).post(`/api/t/${T}/c/mailpool/reservations`).send({ ...person, paymentMethod: 'cash', squares: [88], email: 'tracked@example.com', fullName: 'Tracy Tracked' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await new Promise((ok) => setTimeout(ok, 50));
  const receipt = db.get("SELECT * FROM email_outbox WHERE to_email = 'tracked@example.com' AND kind = 'receipt'");
  assert.ok(receipt?.token && receipt.order_id && receipt.contest_id && receipt.tenant_id, 'receipt linked to entry');
  assert.ok(!receipt.body_html.includes('/e/o/'), 'stored copy has no tracking pixel');
  assert.equal(receipt.reply_to, 'owner@example.com', 'buyer replies go to the team owner');

  const bot = 'Mozilla/5.0 (compatible; Barracuda Sentinel)';
  await request(app).get(`/e/o/${receipt.token}.gif`).set('user-agent', bot).expect(200).expect('content-type', /gif/);
  let row = db.get('SELECT * FROM email_outbox WHERE id = ?', receipt.id);
  assert.equal(row.opened_at, null, 'scanner open not counted');
  assert.equal(row.auto_open_count, 1);
  db.run('UPDATE email_outbox SET created_at = ? WHERE id = ?', new Date(Date.now() - 3600e3).toISOString(), receipt.id);
  const human = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  await request(app).get(`/e/o/${receipt.token}.gif`).set('user-agent', human);
  row = db.get('SELECT * FROM email_outbox WHERE id = ?', receipt.id);
  assert.ok(row.opened_at, 'person open counted');

  const links = JSON.parse(row.links);
  assert.ok(links.length, 'links rewritten');
  const page = await request(app).get(`/e/c/${receipt.token}/0`).set('user-agent', human);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(links[0].replace(/&/g, '&amp;')));
  assert.equal(db.get('SELECT clicked_at FROM email_outbox WHERE id = ?', receipt.id).clicked_at, null, 'GET alone is not a click');
  await request(app).post(`/e/c/${receipt.token}/0/h`).set('user-agent', human).expect(204);
  assert.ok(db.get('SELECT clicked_at FROM email_outbox WHERE id = ?', receipt.id).clicked_at, 'browser-confirmed click');
  assert.equal((await request(app).get(`/e/c/${receipt.token}/99`)).status, 302, 'unknown link never redirects elsewhere');

  db.run("UPDATE email_outbox SET message_id = 'ses-out-1', status = 'sent' WHERE id = ?", receipt.id);
  config.inboundTopicArns = ['arn:aws:sns:us-east-1:123456789012:events'];
  setSnsVerifier(async () => true);
  const evt = { eventType: 'Bounce', mail: { messageId: 'ses-out-1' }, bounce: { bounceType: 'Permanent', bounceSubType: 'General', timestamp: new Date().toISOString(), bouncedRecipients: [{ emailAddress: 'tracked@example.com', diagnosticCode: '550 no such user' }] } };
  const sns = JSON.stringify({ Type: 'Notification', MessageId: 'ev1', TopicArn: 'arn:aws:sns:us-east-1:123456789012:events', Message: JSON.stringify(evt), Timestamp: new Date().toISOString(), SignatureVersion: '1', Signature: 'x', SigningCertURL: 'https://sns.us-east-1.amazonaws.com/x.pem' });
  assert.equal((await request(app).post('/api/inbound/ses').set('content-type', 'text/plain').send(sns)).status, 200);
  assert.equal(db.get('SELECT delivery FROM email_outbox WHERE id = ?', receipt.id).delivery, 'bounced');

  const detail = (await agent.get(`/api/admin/t/${T}/emails/${receipt.id}`)).body;
  assert.equal(detail.email.status.key, 'bounced');
  assert.ok(detail.events.some((e) => e.type === 'open' && e.machine) && detail.events.some((e) => e.type === 'open' && !e.machine));
  assert.ok(detail.email.html.includes('Hi Tracy'));
  db.run('UPDATE email_outbox SET body_html = NULL WHERE id = ?', receipt.id);
  const old = (await agent.get(`/api/admin/t/${T}/emails/${receipt.id}`)).body.email;
  assert.ok(old.rebuilt && /<table/.test(old.html) && old.html.includes('Hi Tracy'), 'older emails are shown formatted');
  const audit = (await agent.get(`/api/admin/t/${T}/c/${mc.body.contest.id}/audit`)).body;
  assert.ok(audit.emails.some((e) => e.id === receipt.id && e.name === 'Tracy Tracked'));
  const hist = (await agent.get(`/api/admin/t/${T}/contributors/${receipt.order_id}/history`)).body;
  assert.ok(hist.timeline.some((t) => t.action === 'reservation_created'));
  db.run('UPDATE email_outbox SET created_at = (SELECT created_at FROM audit_log WHERE target = ? AND action = ?), sent_at = NULL WHERE id = ?', `order:${receipt.order_id}`, 'reservation_created', receipt.id);
  const tl = (await agent.get(`/api/admin/t/${T}/contributors/${receipt.order_id}/history`)).body.timeline;
  assert.ok(tl.findIndex((t) => t.emailId === receipt.id) < tl.findIndex((t) => t.action === 'reservation_created'), 'receipt lists after (above, newest-first) its reservation even with identical timestamps');
  assert.ok(hist.emails.some((e) => e.id === receipt.id));
  const other = request.agent(app);
  await signup(other, 'snoop@example.com', 'snoopteam');
  assert.equal((await other.get(`/api/admin/t/snoopteam/emails/${receipt.id}`)).status, 404, 'other teams cannot see the email');
});

test('entrant status emails: paid / unpaid / released are batched, net out quick corrections, and use the shared layout', async () => {
  const { flushNotices } = await import('../server/lib/noticequeue.js');
  const mc = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Notice Pool', slug: 'noticepool', settings: { deadline: FUTURE_DL, price_cents: 1000, payment: { methods: ['cash'] } },
    games: [{ provider: 'manual', home: { name: 'A' }, away: { name: 'B' } }],
  });
  const cid = mc.body.contest.id;
  await agent.post(`/api/admin/t/${T}/c/${cid}/status`).set('x-csrf-token', csrf).send({ status: 'open' });
  const res = await request(app).post(`/api/t/${T}/c/noticepool/reservations`).send({ ...person, paymentMethod: 'cash', squares: [1, 2, 3], email: 'notify@example.com', fullName: 'Nora Notify' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await new Promise((ok) => setTimeout(ok, 50));
  const receipt = db.get("SELECT * FROM email_outbox WHERE to_email = 'notify@example.com' AND kind = 'receipt'");
  assert.match(receipt.body_html, /Reservation received/);
  const oid = db.get('SELECT id FROM orders WHERE reference = ?', res.body.order.reference).id;
  const items = db.all('SELECT id FROM reservations WHERE order_id = ? ORDER BY square_idx', oid).map((x) => x.id);
  const pay = (body) => agent.post(`/api/admin/t/${T}/c/${cid}/payment`).set('x-csrf-token', csrf).send(body);
  const mails = () => db.all("SELECT * FROM email_outbox WHERE to_email = 'notify@example.com' AND kind != 'receipt' ORDER BY id");

  // Mistake undone before the delay: nothing is sent.
  await pay({ status: 'paid', itemIds: [items[0]] });
  await pay({ status: 'unpaid', itemIds: [items[0]] });
  await flushNotices(db, { all: true });
  assert.equal(mails().length, 0, 'net no change sends nothing');

  await pay({ status: 'paid', itemIds: [items[0], items[1]] });
  assert.equal(mails().length, 0, 'held for the delay');
  await flushNotices(db, { all: true });
  let m = mails();
  assert.equal(m.length, 1);
  assert.equal(m[0].kind, 'payment_confirmed');
  assert.match(m[0].subject, /Payment received/);
  assert.match(m[0].body_text, /#2, #3/);
  assert.match(m[0].body_text, /Still due: \$10/, 'mentions the remaining balance');
  assert.equal(m[0].reply_to, 'owner@example.com', 'replies go to the admin who made the change');

  await pay({ status: 'unpaid', itemIds: [items[1]] });
  await flushNotices(db, { all: true });
  assert.equal(mails().at(-1).kind, 'payment_unpaid');

  await agent.post(`/api/admin/t/${T}/c/${cid}/release`).set('x-csrf-token', csrf).send({ itemIds: [items[2]], confirm: true, reason: 'No payment' });
  await flushNotices(db, { all: true });
  m = mails().at(-1);
  assert.equal(m.kind, 'released');
  assert.match(m.body_text, /payment wasn't received/);
  assert.match(m.body_text, /Reason: No payment/);

  await agent.patch(`/api/admin/t/${T}/c/${cid}`).set('x-csrf-token', csrf).send({ settings: { notify_buyers: false } });
  const before = mails().length;
  await pay({ status: 'paid', itemIds: [items[1]] });
  await flushNotices(db, { all: true });
  assert.equal(mails().length, before, 'can be turned off per pool');
});

test('prize payouts: ask the winner, winner answers on a private link, admin settles with confirmations', async () => {
  const c = await agent.post(`/api/admin/t/${T}/contests`).set('x-csrf-token', csrf).send({
    type: 'squares', title: 'Prize Pool', slug: 'prizes',
    settings: { deadline: FUTURE_DL, grid: 5, max_per_order: 25, price_cents: 1000, payment: { methods: ['venmo', 'cash'], venmo_handle: 'team' } },
    games: [{ provider: 'manual', name: 'Prize Game', home: { name: 'Home' }, away: { name: 'Away' } }],
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.contest.id;
  const P = `/api/admin/t/${T}/c/${id}`;
  await agent.post(`${P}/status`).set('x-csrf-token', csrf).send({ status: 'open' });
  const res = await request(app).post(`/api/t/${T}/c/prizes/reservations`).send({ ...person, fullName: 'Jess Winner', email: 'jess@example.com', squares: [...Array(25).keys()] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await agent.post(`${P}/status`).set('x-csrf-token', csrf).send({ status: 'closed' });
  await agent.post(`${P}/digits`).set('x-csrf-token', csrf).send({ confirm: true });
  const game = (await agent.get(P)).body.games[0];
  await agent.patch(`${P}/games/${game.id}`).set('x-csrf-token', csrf).send({ homeLines: [7, 3, 0, 7], awayLines: [0, 10, 7, 3], state: 'post', period: 4 });

  let data = (await agent.get(P)).body;
  assert.equal(data.results.length, 4);
  assert.ok(data.results.every((r) => r.payout.status === 'pending' && r.winner.email === 'jess@example.com'));
  assert.ok((await agent.get(`/api/admin/t/${T}/payouts`)).body.payouts.filter((p) => p.contestId === id).length === 4);

  const mailsTo = (to, kind) => db.all('SELECT * FROM email_outbox WHERE to_email = ? AND kind = ?', to, kind);
  const pay = (key, body) => agent.post(`${P}/results/${key}/payout`).set('x-csrf-token', csrf).send(body);
  assert.equal((await pay('q1', { action: 'request', methods: [] })).status, 400);
  const req1 = await pay('q1', { action: 'request', methods: ['venmo', 'cash'], donate: true, message: 'Congrats!' });
  assert.equal(req1.status, 200, JSON.stringify(req1.body));
  assert.equal(req1.body.emailed, false, 'SES is off in tests: logged, not sent');
  const token = req1.body.link.split('/payout/')[1];
  assert.ok(mailsTo('jess@example.com', 'payout_request')[0].body_text.includes(req1.body.link));

  const page = await request(app).get(`/payout/${token}`).set('Host', `${T}.localhost`);
  assert.equal(page.status, 200);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  const pub = (await request(app).get(`/api/payout/${token}`)).body;
  assert.deepEqual(pub.methods.map((m) => m.key), ['venmo', 'cash']);
  assert.equal(pub.donate, true);
  assert.equal(pub.status, 'requested');
  assert.equal(pub.phone, undefined, 'no contact details on the public link');

  assert.equal((await request(app).post(`/api/payout/${token}`).send({ choice: 'zelle', detail: 'x@y.com' })).status, 400, 'only offered options');
  assert.equal((await request(app).post(`/api/payout/${token}`).send({ choice: 'venmo', detail: 'bad handle!' })).status, 400);
  const ans = await request(app).post(`/api/payout/${token}`).send({ choice: 'venmo', detail: 'jess-w' });
  assert.equal(ans.status, 200, JSON.stringify(ans.body));
  assert.equal(ans.body.reply.detail, '@jess-w');
  assert.equal(mailsTo('jess@example.com', 'payout_ack').length, 1);
  assert.ok(mailsTo('owner@example.com', 'admin_alert').some((m) => m.body_text.includes('@jess-w') && m.body_text.includes('payout=q1')));
  const todo = (await agent.get(`/api/admin/t/${T}/payouts`)).body.payouts.find((p) => p.contestId === id && p.key === 'q1');
  assert.equal(todo.status, 'chosen');
  assert.match(todo.reply, /Venmo — @jess-w/);

  const paid = await pay('q1', { action: 'paid', method: 'venmo', note: 'Sent to @jess-w', notify: true });
  assert.equal(paid.body.emailed, false);
  assert.match(mailsTo('jess@example.com', 'payout_paid')[0].body_text, /paid via Venmo/);
  data = (await agent.get(P)).body;
  const q1 = data.results.find((r) => r.period_key === 'q1');
  assert.equal(q1.payout.status, 'paid');
  assert.ok(q1.paid_out_at);
  assert.equal((await request(app).get(`/api/payout/${token}`)).status, 404, 'link dies once settled');

  const t2 = (await pay('q2', { action: 'request', methods: ['cash'], donate: true })).body.link.split('/payout/')[1];
  assert.equal((await request(app).post(`/api/payout/${t2}`).send({ choice: 'donate' })).body.status, 'donate');
  await pay('q2', { action: 'donated', note: 'New helmets', notify: true });
  data = (await agent.get(P)).body;
  assert.equal(data.results.find((r) => r.period_key === 'q2').payout.status, 'donated');
  assert.equal(data.results.find((r) => r.period_key === 'q2').paid_out_at, null);
  assert.equal(mailsTo('jess@example.com', 'payout_donated').length, 1);

  await pay('q2', { action: 'reset' });
  assert.equal((await agent.get(P)).body.results.find((r) => r.period_key === 'q2').payout.status, 'pending');
  const todos = (await agent.get(`/api/admin/t/${T}/payouts`)).body.payouts.filter((p) => p.contestId === id).map((p) => p.key);
  assert.deepEqual(todos.sort(), ['final', 'q2', 'q3']);
  const log = db.all("SELECT action FROM audit_log WHERE contest_id = ? AND action LIKE 'payout_%'", id).map((a) => a.action);
  for (const a of ['payout_requested', 'payout_choice', 'payout_marked_paid', 'payout_donated', 'payout_marked_unpaid']) assert.ok(log.includes(a), a);

  // Owners can fix a contributor's email on all of their entries.
  const orderId = db.get('SELECT winner_order_id o FROM results WHERE contest_id = ? AND winner_order_id IS NOT NULL', id).o;
  assert.equal((await agent.patch(`/api/admin/t/${T}/contributors/${orderId}`).set('x-csrf-token', csrf).send({ email: 'not-an-email' })).status, 400);
  const ed = await agent.patch(`/api/admin/t/${T}/contributors/${orderId}`).set('x-csrf-token', csrf).send({ email: 'Jess.New@Example.com' });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  assert.equal(db.get('SELECT email FROM orders WHERE id = ?', orderId).email, 'jess.new@example.com');
  const tl = (await agent.get(`/api/admin/t/${T}/contributors/${orderId}/history`)).body.timeline;
  assert.ok(tl.some((t) => t.action === 'contributor_email_changed' && t.summary.includes('jess.new@example.com')));
});

test('pool summary (P&L): sales, prizes paid / donated / owed, and what the team raised', async () => {
  const id = db.get("SELECT id FROM contests WHERE slug = 'prizes'").id;
  const P = `/api/admin/t/${T}/c/${id}`;
  const t = (await agent.post(`${P}/results/q2/payout`).set('x-csrf-token', csrf).send({ action: 'request', methods: ['cash'], donate: true })).body.link.split('/payout/')[1];
  await request(app).post(`/api/payout/${t}`).send({ choice: 'donate' });
  await agent.post(`${P}/results/q2/payout`).set('x-csrf-token', csrf).send({ action: 'donated' });
  await agent.post(`${P}/payment`).set('x-csrf-token', csrf).send({ status: 'paid', itemIds: db.all('SELECT id FROM reservations WHERE contest_id = ? LIMIT 10', id).map((r) => r.id) });

  const s = (await agent.get(`${P}/summary`)).body;
  assert.equal(s.final, true);
  assert.equal(s.sales.sold, 25);
  assert.equal(s.sales.grossCents, 25000);
  assert.equal(s.sales.collectedCents, 10000);
  assert.equal(s.sales.outstandingCents, 15000);
  assert.equal(s.prizes.awardedCents, 12500, '50% of the full board');
  assert.equal(s.prizes.paidCents, 3125);
  assert.equal(s.prizes.donatedCents, 3125);
  assert.equal(s.prizes.owedCents, 6250);
  assert.equal(s.prizes.undecidedCents, 0);
  assert.deepEqual(s.prizes.paidByMethod, { venmo: 3125 });
  assert.equal(s.team.raisedCents, 25000 - 12500 + 3125, 'sales minus prizes, plus donations back');
  assert.equal(s.team.cashOnHandCents, 10000 - 3125);
  assert.equal(s.leaders.contributors[0].name, 'Jess Winner');
  assert.equal(s.leaders.contributors[0].items, 25);
  assert.equal(s.leaders.contributors[0].wonCents, 12500);
  assert.equal(s.leaders.players[0].name, 'Jones');
  assert.equal(s.leaders.players[0].cents, 25000);
  assert.equal((await request(app).get(`${P}/summary`)).status, 401);
});
