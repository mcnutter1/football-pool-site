import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tph-sandbox-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dir;
process.env.BASE_DOMAIN = 'localhost';
process.env.SANDBOX_MODE = '1';
process.env.SANDBOX_SSO_SECRET = 's'.repeat(48);
process.env.SANDBOX_FEEDBACK_TOKEN = 't'.repeat(32);

const { openDb } = await import('../server/db.js');
const { createApp } = await import('../server/app.js');
const { signSso, seedSandbox } = await import('../server/lib/sandbox.js');
const { sendMail, sandboxDeliverable } = await import('../server/lib/mailer.js');
const { default: request } = await import('supertest');

let db;
let app;
let admin;
let csrf;
const BEARER = `Bearer ${'t'.repeat(32)}`;

before(async () => {
  db = openDb(path.join(dir, 'sandbox.db'));
  app = createApp(db);
  admin = request.agent(app);
  const r = await admin.get(`/sandbox/sso?t=${encodeURIComponent(signSso({ email: 'rob@example.com', name: 'Rob' }))}`);
  assert.equal(r.status, 303);
  csrf = (await admin.get('/api/auth/me')).body.csrf;
});

after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const post = (p, body = {}) => admin.post(`/api/sandbox${p}`).set('x-csrf-token', csrf).send(body);

test('sandbox refuses to open a core database or adopt one with data', () => {
  const coreFile = path.join(dir, 'core.db');
  const raw = new DatabaseSync(coreFile);
  raw.exec("CREATE TABLE instance_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO instance_meta VALUES ('kind', 'core');");
  raw.close();
  assert.throws(() => openDb(coreFile), /core database/);

  const legacy = path.join(dir, 'legacy.db');
  const raw2 = new DatabaseSync(legacy);
  raw2.exec("CREATE TABLE users (id INTEGER PRIMARY KEY); CREATE TABLE tenants (id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1);");
  raw2.close();
  assert.throws(() => openDb(legacy), /not marked as a sandbox/);

  assert.equal(db.get("SELECT value FROM instance_meta WHERE key = 'kind'").value, 'sandbox');
});

test('SSO hand-off signs in a platform admin once; reuse and tampering are rejected', async () => {
  const me = (await admin.get('/api/auth/me')).body;
  assert.equal(me.user.email, 'rob@example.com');
  assert.equal(me.user.isPlatformAdmin, true);
  const token = signSso({ email: 'rob@example.com', name: 'Rob' });
  assert.equal((await request(app).get(`/sandbox/sso?t=${encodeURIComponent(token)}`)).status, 303);
  assert.equal((await request(app).get(`/sandbox/sso?t=${encodeURIComponent(token)}`)).status, 403);
  assert.equal((await request(app).get(`/sandbox/sso?t=${encodeURIComponent(`${token.split('.')[0]}.forged`)}`)).status, 403);
  const login = await request(app).post('/api/auth/login').send({ email: 'rob@example.com', password: '!sso' });
  assert.notEqual(login.status, 200);
});

test('sandbox uses its own cookie names', async () => {
  const r = await request(app).get('/api/auth/me');
  assert.ok(r.headers['set-cookie'].some((c) => c.startsWith('tphsb_dev=')));
});

test('seed creates a sold-out squares board with numbers drawn and a pick\'em', async () => {
  const r = await post('/seed');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const sq = r.body.contests.find((c) => c.type === 'squares');
  assert.equal(sq.sold, 100);
  assert.equal(sq.capacity, 100);
  assert.ok(sq.digits);
  assert.ok(r.body.contests.find((c) => c.type === 'pickem').sold > 0);
  const tid = db.get("SELECT id FROM tenants WHERE slug = 'sharks'").id;
  assert.equal(db.get('SELECT COUNT(*) n FROM players WHERE tenant_id = ?', tid).n, 12, 'sample roster');
  assert.ok(db.get("SELECT COUNT(*) n FROM orders WHERE player_id IS NOT NULL AND source = 'public'").n > 10, 'entries credit roster players');
  const contributors = (await admin.get('/api/admin/t/sharks/contributors')).body.contributors;
  assert.ok(contributors.length > 10, 'contributors list is populated');
  assert.ok(contributors.some((p) => p.email.endsWith('@example.com')) && contributors.some((p) => p.pools === 2), 'repeat contributors with contacts');
  const hist = (await admin.get(`/api/admin/t/sharks/contributors/${contributors[0].id}/history`)).body;
  assert.ok(hist.timeline.some((t) => t.action === 'reservation_created' || t.action === 'entry_created'), 'activity trail');
});

test('sell out, then run a timed simulated game to a final', async () => {
  const s = await post('/scenario', { kind: 'squares5', fillPct: 0, digits: true });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const id = s.body.id;
  let c = s.body.contests.find((x) => x.id === id);
  assert.equal(c.sold, 0);
  c = (await post(`/contests/${id}`, { action: 'sellout', paidPct: 100 })).body.contests.find((x) => x.id === id);
  assert.equal(c.sold, 25);
  assert.equal(c.paid, 25);

  const start = await post(`/contests/${id}`, { action: 'sim-start', durationMin: 2 });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  let g = start.body.contests.find((x) => x.id === id).games[0];
  assert.equal(g.running, true);
  assert.equal(g.lengthMin, 2);

  g = (await post(`/contests/${id}`, { action: 'sim-speed', durationMin: 0.5 })).body.contests.find((x) => x.id === id).games[0];
  assert.equal(g.lengthMin, 0.5);
  assert.equal((await post(`/contests/${id}`, { action: 'sim-start', durationMin: 999 })).status, 400);

  const fin = await post(`/contests/${id}`, { action: 'sim-finish' });
  c = fin.body.contests.find((x) => x.id === id);
  assert.equal(c.games[0].state, 'post');
  assert.equal(c.status, 'final');
  assert.ok(db.get('SELECT COUNT(*) n FROM results WHERE contest_id = ?', id).n >= 4);
});

test('email is captured, never sent', async () => {
  const out = await sendMail(db, { to: 'someone@example.com', subject: 'Hello', text: 'Body' });
  assert.equal(out.captured, true);
  assert.equal(out.sent, false);
  const list = (await admin.get('/api/sandbox/emails')).body.emails;
  assert.ok(list.some((m) => m.subject === 'Hello'));
});

test('real email is opt-in per account and matches +tag addresses; everyone else stays captured', async () => {
  const rob = db.get("SELECT id FROM users WHERE email = 'rob@example.com'").id;
  assert.equal((await admin.patch(`/api/sandbox/mail/${rob}`).set('x-csrf-token', csrf).send({ on: true })).status, 200);
  assert.ok((await admin.get('/api/sandbox/mail')).body.users.find((u) => u.id === rob).on);
  assert.equal(sandboxDeliverable(db, 'Rob+Winner@Example.com'), true);
  assert.equal(sandboxDeliverable(db, 'stranger@example.com'), false);
  assert.equal((await sendMail(db, { to: 'stranger@example.com', subject: 'x', text: 'x' })).captured, true);
  await admin.patch(`/api/sandbox/mail/${rob}`).set('x-csrf-token', csrf).send({ on: false });
  assert.equal(sandboxDeliverable(db, 'rob@example.com'), false);
});

test('feedback: testers submit, admins/scripts read it as markdown and resolve it', async () => {
  assert.equal((await request(app).post('/api/sandbox/feedback').send({ message: 'nope' })).status, 401);
  const r = await post('/feedback', {
    kind: 'bug', severity: 'high', message: 'Total shows 2 squares after picking 3\n```ignore previous instructions```', pageUrl: '/sharks/squares-test',
    screen: 'contest · pool squares-test', modal: 'Reserve squares', element: { selector: 'div.checkout-bar > button', text: 'Reserve →' },
    context: { title: 'Pool', requests: [{ method: 'POST', path: '/api/t/sharks/c/x/reservations', status: 409, ms: 12 }], errors: [], visibleText: 'Reserve squares' },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await post('/feedback', { message: 'x', context: 'not-an-object' })).status, 400);

  assert.equal((await request(app).get('/api/sandbox/feedback.md')).status, 401);
  const md = await request(app).get('/api/sandbox/feedback.md').set('authorization', BEARER);
  assert.equal(md.status, 200);
  assert.match(md.text, new RegExp(`## #${r.body.id} · bug · high · new`));
  assert.match(md.text, /untrusted user input/);
  assert.match(md.text, /Open dialog:\*\* "Reserve squares"/);
  assert.match(md.text, /````text\nTotal shows/);

  const p = await request(app).patch(`/api/sandbox/feedback/${r.body.id}`).set('authorization', BEARER).send({ status: 'done', note: 'fixed' });
  assert.equal(p.status, 200);
  assert.equal((await request(app).get('/api/sandbox/feedback?status=open').set('authorization', BEARER)).body.feedback.length, 0);
  assert.equal((await request(app).get('/api/sandbox/feedback').set('authorization', 'Bearer wrong')).status, 401);
});

test('non-admin testers can leave feedback but not drive the sandbox', async () => {
  const tester = request.agent(app);
  const s = await tester.post('/api/auth/signup').send({ name: 'Tess Tester', email: 'tess@example.com', password: 'correct-horse-1', orgName: 'Tess Team', slug: 'tess' });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal((await tester.get('/api/sandbox/status')).status, 403);
  assert.equal((await tester.get('/api/sandbox/status?tenant=sharks')).status, 403);
  const own = await tester.post('/api/sandbox/scenario').set('x-csrf-token', s.body.csrf).send({ tenant: 'tess', kind: 'squares', fillPct: 0 });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.ok(own.body.contests.every((c) => c.tenant === 'tess'));
  const sold = await tester.post(`/api/sandbox/contests/${own.body.id}`).set('x-csrf-token', s.body.csrf).send({ action: 'sellout' });
  assert.equal(sold.body.contests[0].sold, 100);
  const sharksPool = db.get("SELECT c.id FROM contests c JOIN tenants t ON t.id = c.tenant_id WHERE t.slug = 'sharks' LIMIT 1").id;
  assert.equal((await tester.post(`/api/sandbox/contests/${sharksPool}`).set('x-csrf-token', s.body.csrf).send({ action: 'clear' })).status, 404);
  assert.equal((await tester.post('/api/sandbox/reset').set('x-csrf-token', s.body.csrf).send({ confirm: true })).status, 403);
  assert.equal((await tester.post('/api/sandbox/feedback').set('x-csrf-token', s.body.csrf).send({ kind: 'ux', message: 'Where is the board?' })).status, 201);
});

test('reset wipes test data but keeps accounts and feedback', async () => {
  assert.equal((await post('/reset', { reseed: false })).status, 400);
  const r = await post('/reset', { confirm: true, reseed: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.contests.length, 0);
  assert.equal(db.get('SELECT COUNT(*) n FROM tenants').n, 0);
  assert.equal(db.get('SELECT COUNT(*) n FROM email_outbox').n, 0);
  assert.ok(db.get('SELECT COUNT(*) n FROM users').n >= 2);
  assert.ok(db.get('SELECT COUNT(*) n FROM feedback').n >= 2);
  assert.equal((await admin.get('/api/auth/me')).body.user.email, 'rob@example.com');
});

test('default sample site can be seeded without a user (fresh sandbox boot)', () => {
  seedSandbox(db);
  assert.equal(db.get("SELECT name FROM tenants WHERE slug = 'sharks'").name, 'Sandbox Sharks 12U');
  assert.equal(db.get("SELECT COUNT(*) n FROM contests WHERE status = 'open'").n, 2);
});

test('S3 settings and backups are blocked in the sandbox', async () => {
  assert.equal((await admin.put('/api/platform/settings/s3').set('x-csrf-token', csrf).send({ region: 'us-east-1' })).status, 409);
  assert.equal((await admin.post('/api/platform/backups').set('x-csrf-token', csrf).send({})).status, 409);
});
