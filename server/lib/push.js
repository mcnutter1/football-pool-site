// Web push: VAPID keys, subscriptions, and a sweeper that turns game/result changes into notifications.
import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { config, tenantUrl } from '../config.js';
import { contestGames, getContestById } from './contests.js';
import { badRequest, money, nowIso, parseJson, sha256 } from './util.js';

// Only real browser push services; the server POSTs to this URL, so never allow arbitrary hosts.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
export const DEFAULT_PREFS = { start: true, results: 'all', final: true };
const RECENT_MS = 3 * 3600e3;

let vapid = null;
export function vapidKeys() {
  if (vapid) return vapid;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    const file = path.join(config.dataDir, 'vapid.json');
    try { vapid = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
      vapid = webpush.generateVAPIDKeys();
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(vapid), { mode: 0o600 });
    }
  }
  const from = (config.ses.from.match(/<([^>]+)>/)?.[1] || config.ses.from || `admin@${config.baseDomain}`).trim();
  webpush.setVapidDetails(`mailto:${from}`, vapid.publicKey, vapid.privateKey);
  return vapid;
}

let sender = (sub, payload) => webpush.sendNotification(sub, payload, { TTL: 3 * 3600, urgency: 'high' });
/** Tests swap in a fake sender. */
export function setPushSender(fn) { sender = fn; }

export function normalizeSubscription(body) {
  const s = body?.subscription;
  const endpoint = String(s?.endpoint || '');
  let url;
  try { url = new URL(endpoint); } catch { throw badRequest('Invalid push subscription'); }
  if (url.protocol !== 'https:' || endpoint.length > 1000 || !PUSH_HOSTS.some((re) => re.test(url.hostname))) throw badRequest('Unsupported push service');
  const p256dh = String(s?.keys?.p256dh || '');
  const auth = String(s?.keys?.auth || '');
  if (!/^[A-Za-z0-9_-]{40,200}={0,2}$/.test(p256dh) || !/^[A-Za-z0-9_-]{10,60}={0,2}$/.test(auth)) throw badRequest('Invalid push subscription keys');
  const p = body?.prefs || {};
  const prefs = {
    start: p.start !== false,
    results: ['all', 'mine', 'off'].includes(p.results) ? p.results : 'all',
    final: p.final !== false,
  };
  const squares = (list) => (Array.isArray(list) ? [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 100))].slice(0, 100) : []);
  const w = body?.watch;
  // Multi-game boards send { gameId: [squares] } because each game has its own watch list.
  const watch = Array.isArray(w) ? squares(w)
    : w && typeof w === 'object' ? Object.fromEntries(Object.entries(w).filter(([k]) => /^\d{1,10}$/.test(k)).slice(0, 8).map(([k, v]) => [k, squares(v)])) : [];
  return { endpoint, p256dh, auth, prefs, watch };
}

export function saveSubscription(db, contestId, deviceId, sub) {
  db.run(`INSERT INTO push_subscriptions(contest_id, endpoint, p256dh, auth, device_id, prefs, watch) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(contest_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, device_id = excluded.device_id,
      prefs = excluded.prefs, watch = excluded.watch, failures = 0, updated_at = ?`,
  contestId, sub.endpoint, sub.p256dh, sub.auth, deviceId, JSON.stringify(sub.prefs), JSON.stringify(sub.watch), nowIso());
}

async function deliver(db, row, msg) {
  try {
    await sender({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(msg));
    db.run('UPDATE push_subscriptions SET failures = 0, last_sent_at = ? WHERE id = ?', nowIso(), row.id);
    return true;
  } catch (err) {
    if (err?.statusCode === 404 || err?.statusCode === 410) db.run('DELETE FROM push_subscriptions WHERE id = ?', row.id);
    else db.run('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?', row.id);
    if (!config.isTest) console.warn('[push] send failed', err?.statusCode || err?.message);
    return false;
  }
}

export function sendTest(db, row, contest) {
  return deliver(db, row, { title: contest.title, body: '🔔 Alerts are on for this pool.', url: contestUrl(db, contest), tag: `test-${contest.id}` });
}

const contestUrl = (db, contest) => tenantUrl(db.get('SELECT slug FROM tenants WHERE id = ?', contest.tenant_id).slug, `/${contest.slug}`);
const matchup = (g) => `${parseJson(g.away).abbr || 'Away'} @ ${parseJson(g.home).abbr || 'Home'}`;

/** Claim an event exactly once (survives restarts and concurrent sweeps). */
function claim(db, contestId, key) {
  return db.run('INSERT OR IGNORE INTO push_log(contest_id, event_key) VALUES (?,?)', contestId, key).changes === 1;
}

/** Build the list of events that are due for one contest. */
export function dueEvents(db, contest) {
  const events = [];
  const games = contestGames(db, contest.id);
  const multi = games.length > 1;
  const recent = new Date(Date.now() - RECENT_MS).toISOString();
  const showNames = contest.settings.show_names;

  for (const [i, g] of games.entries()) {
    if (!['in', 'half'].includes(g.state) || g.period > 1) continue;
    events.push({ key: `start:${g.id}:${g.start_time || ''}`, kind: 'start', at: nowIso(),
      msg: { title: `🏈 Kickoff${multi ? ` · Game ${i + 1}` : ''}: ${matchup(g)}`, body: `${contest.title} is live — tap to follow the board.` } });
  }

  if (contest.type === 'squares') {
    const owners = new Map();
    const rows = db.all(`SELECT * FROM results WHERE contest_id = ? AND verify_status IN ('verified','manual') AND updated_at >= ?`, contest.id, recent);
    for (const r of rows) {
      const d = parseJson(r.data);
      const key = `r:${r.period_key}:${sha256(`${r.data}|${r.winner_order_id}|${r.amount_cents}`).slice(0, 12)}`;
      const correction = Boolean(db.get('SELECT 1 FROM push_log WHERE contest_id = ? AND event_key LIKE ? AND event_key != ?', contest.id, `r:${r.period_key}:%`, key));
      const sq = d.square != null ? d.square : null;
      if (r.winner_order_id && !owners.has(r.winner_order_id)) {
        owners.set(r.winner_order_id, new Set(db.all('SELECT device_id FROM order_devices WHERE order_id = ?', r.winner_order_id).map((x) => x.device_id)));
      }
      const who = r.winner_name ? (showNames ? r.winner_name : 'A square holder') : (d.rolled ? 'Unsold — prize rolls over' : d.house ? 'Unsold — prize goes to the team' : 'No winner');
      const score = d.top != null ? ` (${d.top}–${d.left})` : '';
      events.push({
        key, kind: 'result', at: r.verified_at || r.updated_at, square: sq, gameId: r.period_key.includes(':') ? r.period_key.split(':')[0] : null, ownerDevices: owners.get(r.winner_order_id) || new Set(),
        msg: { title: `${correction ? 'Corrected: ' : ''}${r.label}${score}`, body: r.winner_name ? `🏆 ${who} wins ${money(r.amount_cents)}${sq != null ? ` with square #${sq + 1}` : ''}` : who },
        mine: { title: `🏆 Your square won! ${r.label}`, body: `Square #${(sq ?? 0) + 1} wins ${money(r.amount_cents)}${score}` },
        watched: { title: `👁 Watched square #${(sq ?? 0) + 1} won ${r.label}`, body: `${showNames && r.winner_name ? `${r.winner_name} · ` : ''}${money(r.amount_cents)}${score}` },
      });
    }
  }

  if (contest.status === 'final' && contest.finalized_at && contest.finalized_at >= recent) {
    const won = contest.type === 'squares'
      ? db.all('SELECT winner_order_id id, SUM(amount_cents) c FROM results WHERE contest_id = ? AND winner_order_id IS NOT NULL GROUP BY winner_order_id', contest.id)
      : [];
    const devWins = new Map();
    for (const w of won) for (const d of db.all('SELECT device_id FROM order_devices WHERE order_id = ?', w.id)) devWins.set(d.device_id, (devWins.get(d.device_id) || 0) + w.c);
    events.push({ key: 'final', kind: 'final', at: contest.finalized_at, devWins,
      msg: { title: `🏁 ${contest.title} is final`, body: 'Thanks for playing! Tap to see every winner.' } });
  }
  return events;
}

function messageFor(ev, sub) {
  const prefs = { ...DEFAULT_PREFS, ...parseJson(sub.prefs) };
  if (sub.created_at > ev.at) return null;
  if (ev.kind === 'start') return prefs.start ? ev.msg : null;
  if (ev.kind === 'final') {
    if (!prefs.final) return null;
    const won = ev.devWins.get(sub.device_id);
    return won ? { title: ev.msg.title, body: `🏆 Your squares won ${money(won)} in total. Thanks for playing!` } : ev.msg;
  }
  if (ev.kind === 'result') {
    if (prefs.results === 'off') return null;
    if (sub.device_id && ev.ownerDevices.has(sub.device_id)) return ev.mine;
    const w = parseJson(sub.watch, []);
    const watched = Array.isArray(w) ? w : (w[ev.gameId] || []);
    if (ev.square != null && watched.includes(ev.square)) return ev.watched;
    return prefs.results === 'all' ? ev.msg : null;
  }
  return null;
}

/** Send every due, not-yet-sent event for contests that have subscribers. */
export async function sweepPush(db) {
  const ids = db.all('SELECT DISTINCT contest_id id FROM push_subscriptions').map((r) => r.id);
  let sent = 0;
  for (const id of ids) {
    const contest = getContestById(db, id);
    if (!contest || contest.status === 'archived') continue;
    const subs = db.all('SELECT * FROM push_subscriptions WHERE contest_id = ? AND failures < 10', id);
    if (!subs.length) continue;
    const url = contestUrl(db, contest);
    for (const ev of dueEvents(db, contest)) {
      if (!claim(db, id, ev.key)) continue;
      const jobs = [];
      for (const sub of subs) {
        const m = messageFor(ev, sub);
        if (m) jobs.push(deliver(db, sub, { ...m, url, tag: `${contest.id}-${ev.key}` }));
      }
      const ok = (await Promise.all(jobs)).filter(Boolean).length;
      db.run('UPDATE push_log SET sent = ? WHERE contest_id = ? AND event_key = ?', ok, id, ev.key);
      sent += ok;
    }
  }
  return sent;
}

export function startPushSweeper(db) {
  vapidKeys();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await sweepPush(db); } catch (err) { console.warn('[push] sweep failed', err.message); } finally { busy = false; }
  };
  setInterval(tick, 10_000).unref();
}
