// Idempotent seed: Redbirds tenant (+ Super Bowl squares & Thanksgiving pick'em drafts) and the public demo tenant.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, tenantUrl } from '../server/config.js';
import { openDb } from '../server/db.js';
import { defaultSettings, normalizeSettings, getContest } from '../server/lib/contests.js';
import { scoreboard } from '../server/lib/espn.js';
import { toRow } from '../server/lib/games.js';
import { fillDemo } from '../server/lib/sim.js';
import { DEFAULT_BRANDING } from '../server/lib/tenants.js';
import { saveImageBuffer } from '../server/lib/uploads.js';
import { nowIso, secureShuffle } from '../server/lib/util.js';

const db = openDb();

function ensureTenant(slug, name, tagline, branding, logoFile) {
  let t = db.get('SELECT * FROM tenants WHERE slug = ?', slug);
  if (t) return t;
  const r = db.run('INSERT INTO tenants(slug, name, tagline, branding) VALUES (?,?,?,?)', slug, name, tagline, JSON.stringify({ ...DEFAULT_BRANDING, ...branding }));
  if (logoFile && fs.existsSync(logoFile)) {
    const logo = saveImageBuffer(r.id, fs.readFileSync(logoFile));
    db.run('UPDATE tenants SET branding = ? WHERE id = ?', JSON.stringify({ ...DEFAULT_BRANDING, ...branding, logo }), r.id);
  }
  console.log(`[seed] tenant ${slug} created`);
  return db.get('SELECT * FROM tenants WHERE id = ?', r.id);
}

function insertGame(contestId, g, i = 0) {
  db.run(`INSERT INTO games(contest_id, sort_order, provider, league, event_id, name, start_time, venue, broadcast, home, away, state, period, clock, detail,
    home_score, away_score, home_lines, away_lines, sim) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  contestId, i, g.provider, g.league ?? null, g.event_id ?? null, g.name, g.start_time ?? null, g.venue ?? '', g.broadcast ?? '', g.home, g.away,
  g.state ?? 'pre', g.period ?? 0, g.clock ?? '', g.detail ?? '', g.home_score ?? 0, g.away_score ?? 0, g.home_lines ?? '[]', g.away_lines ?? '[]',
  g.provider === 'sim' ? JSON.stringify({ minute: 0, running: false, speed: 'normal' }) : null);
}

function ensureContest(tenant, slug, type, title, settingsPatch, games, { status = 'draft', isDemo = false } = {}) {
  if (getContest(db, tenant.id, slug)) return null;
  const settings = normalizeSettings(type, settingsPatch, defaultSettings(type));
  const c = db.run('INSERT INTO contests(tenant_id, slug, type, title, status, is_demo, settings) VALUES (?,?,?,?,?,?,?)',
    tenant.id, slug, type, title, status, isDemo ? 1 : 0, JSON.stringify(settings));
  games.forEach((g, i) => insertGame(c.id, g, i));
  console.log(`[seed] contest ${tenant.slug}/${slug} created (${type}, ${status})`);
  return c.id;
}

const team = (name, abbr) => JSON.stringify({ name, short: name, abbr, logo: null, color: null });

// ---------- Allentown Redbirds 8U ----------
const redbirds = ensureTenant('redbirds', 'Allentown Redbirds 8U', 'Travel Baseball', {
  primary: '#FF001B', dark: '#111111', charcoal: '#30363B', accent: '#FACC15', background: '#F3F4F6', selected: '#DC2626',
  heading_font: 'Oswald', body_font: 'Inter', logo_alt: 'Allentown Redbirds 8U logo', hero_style: 'dark',
}, path.join(ROOT, 'public', 'assets', 'redbirds-logo.png'));

// Super Bowl LXI: teams TBD until the conference championships; link the live game later from the admin.
ensureContest(redbirds, 'superbowl', 'squares', 'SUPER BOWL POOL', {
  subtitle: 'Travel Baseball Fundraiser',
  top_label: 'NFC CHAMPIONS',
  left_label: 'AFC CHAMPIONS',
  top_side: 'away',
  description: 'Support the Allentown Redbirds 8U travel baseball team! Pick your squares below.',
}, [{
  provider: 'manual', name: 'Super Bowl LXI', start_time: '2027-02-14T23:30:00.000Z',
  home: team('AFC Champion', 'AFC'), away: team('NFC Champion', 'NFC'), detail: 'Teams TBD',
}]);

// Thanksgiving 2026 pick'em built from the live NFL schedule.
try {
  if (!getContest(db, redbirds.id, 'thanksgiving2026')) {
    const sb = await scoreboard('nfl', { dates: '20261126' });
    const rows = sb.events.map((ev) => ({ provider: 'espn', league: 'nfl', event_id: ev.eventId, ...toRow(ev) }));
    if (rows.length) {
      ensureContest(redbirds, 'thanksgiving2026', 'pickem', "THANKSGIVING PICK'EM", {
        subtitle: 'Travel Baseball Fundraiser', description: 'Pick the winner of every Thanksgiving Day game. Tiebreaker: total points in the night game.', tiebreaker: true,
      }, rows);
    }
  }
} catch (err) {
  console.warn('[seed] skipped Thanksgiving pick\'em (schedule feed unavailable):', err.message);
}

// ---------- Public demo ----------
const demo = ensureTenant('demo', 'Hometown Hawks 10U', 'Youth Football Boosters', {
  primary: '#1D4ED8', dark: '#0B1530', charcoal: '#1E293B', accent: '#FBBF24', background: '#F1F5F9', selected: '#DC2626', heading_font: 'Oswald', body_font: 'Inter',
});
const demoId = ensureContest(demo, 'superbowl', 'squares', 'SUPER BOWL SQUARES', {
  subtitle: 'Live demo — this game is simulated', price_cents: 1000, top_label: 'NFC', left_label: 'AFC', top_side: 'away',
  description: 'This is a demo board. Try selecting squares and checking out — then watch the simulated game crown winners every quarter.',
  payment: { methods: ['venmo', 'cash'], venmo_handle: 'HawksBoosters', cash_instructions: 'Drop cash with Coach Dave at practice.' },
  sim_autoloop: true,
}, [{
  provider: 'sim', name: 'Super Bowl (Simulated)', start_time: nowIso(),
  home: JSON.stringify({ name: 'Kansas City Chiefs', short: 'Chiefs', abbr: 'KC', logo: 'https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/kc.png', color: '#E31837' }),
  away: JSON.stringify({ name: 'Philadelphia Eagles', short: 'Eagles', abbr: 'PHI', logo: 'https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/phi.png', color: '#004C54' }),
}], { status: 'open', isDemo: true });
if (demoId) {
  // normalizeSettings strips unknown keys' validation but keeps them; ensure autoloop flag + digits.
  const c = db.get('SELECT settings FROM contests WHERE id = ?', demoId);
  const s = JSON.parse(c.settings);
  s.sim_autoloop = true;
  s.digits = { top: secureShuffle([...Array(10).keys()]), left: secureShuffle([...Array(10).keys()]), published_at: nowIso() };
  db.run('UPDATE contests SET settings = ? WHERE id = ?', JSON.stringify(s), demoId);
  fillDemo(db, { ...db.get('SELECT * FROM contests WHERE id = ?', demoId), is_demo: true, settings: s }, 'seed', 85);
}

console.log(`\nRedbirds site: ${tenantUrl('redbirds', '/')}\nDemo board:    ${tenantUrl('demo', '/superbowl')}`);
db.close();
