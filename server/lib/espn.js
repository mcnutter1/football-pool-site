// Free ESPN public scoreboard feed (no key). Responses are cached to stay well within fair use.
const BASE = 'https://site.api.espn.com/apis/site/v2/sports/football';

export const LEAGUES = {
  nfl: { path: 'nfl', label: 'NFL' },
  ncaaf: { path: 'college-football', label: 'College Football', groups: '80' },
};

const cache = new Map();
const MAX_CACHE = 300;
const MIRROR = { 'site.api.espn.com': 'site.web.api.espn.com' };
const hostState = new Map(); // host -> { failures, until, lastError }
export const feedStats = { requests: 0, failures: 0, staleServed: 0, mirrorUsed: 0, rateLimited: 0 };

function backoff(host, retryAfterSec) {
  const s = hostState.get(host) || { failures: 0, until: 0 };
  s.failures++;
  const wait = retryAfterSec ? retryAfterSec * 1000 : Math.min(300_000, 5000 * 2 ** (s.failures - 1));
  s.until = Date.now() + wait;
  hostState.set(host, s);
}

async function fetchOnce(url) {
  const host = new URL(url).host;
  const st = hostState.get(host);
  if (st && st.until > Date.now()) throw new Error(`backing off ${host}`);
  feedStats.requests++;
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TeamPoolHub/1.0)', Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  } catch (err) {
    backoff(host);
    throw err;
  }
  if (res.status === 429 || res.status >= 500) {
    if (res.status === 429) feedStats.rateLimited++;
    backoff(host, Number(res.headers.get('retry-after')) || 0);
    throw new Error(`ESPN ${res.status} for ${url}`);
  }
  if (!res.ok) throw new Error(`ESPN ${res.status} for ${url}`);
  hostState.delete(host);
  return res.json();
}

/**
 * Cached fetch that never hard-fails while usable data exists: on errors or rate limits it backs off
 * per host, tries the mirror host, and finally serves the last good (stale) copy.
 */
async function fetchJson(url, ttlMs) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  let data;
  try {
    data = await fetchOnce(url);
  } catch (err) {
    feedStats.failures++;
    const u = new URL(url);
    const mirror = MIRROR[u.host];
    if (mirror) {
      try {
        u.host = mirror;
        data = await fetchOnce(u.toString());
        feedStats.mirrorUsed++;
      } catch { /* fall through to stale */ }
    }
    if (!data) {
      if (hit) { feedStats.staleServed++; return hit.data; }
      throw err;
    }
  }
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(url, { at: Date.now(), data });
  return data;
}

export function feedHealth() {
  return { ...feedStats, backoff: Object.fromEntries([...hostState].map(([h, s]) => [h, { failures: s.failures, retryInSec: Math.max(0, Math.round((s.until - Date.now()) / 1000)) }])) };
}

/**
 * Independent snapshot from ESPN's core API (a separate backend from the scoreboard feed),
 * used to double-check period scores before winners are confirmed.
 */
export async function coreSnapshot(leagueKey, eventId) {
  const L = LEAGUES[leagueKey];
  if (!L || !/^\d{1,12}$/.test(String(eventId))) throw new Error('Bad event');
  const base = `https://sports.core.api.espn.com/v2/sports/football/leagues/${L.path}/events/${eventId}/competitions/${eventId}`;
  const comp = await fetchJson(`${base}?lang=en`, 20_000);
  const status = await fetchJson(`${base}/status?lang=en`, 20_000);
  const out = { source: 'espn-core', state: status.type?.completed ? 'post' : status.type?.state === 'in' ? (/HALFTIME/i.test(status.type?.name || '') ? 'half' : 'in') : 'pre', period: Number(status.period || 0) };
  for (const c of comp.competitors || []) {
    const ls = await fetchJson(`${base}/competitors/${c.id}/linescores?lang=en`, 20_000);
    const lines = (ls.items || []).sort((a, b) => a.period - b.period).map((x) => Math.round(Number(x.value) || 0));
    const sc = await fetchJson(`${base}/competitors/${c.id}/score?lang=en`, 20_000).catch(() => null);
    out[`${c.homeAway}Lines`] = lines;
    out[`${c.homeAway}Score`] = sc && sc.value != null ? Math.round(Number(sc.value)) : lines.reduce((a, b) => a + b, 0);
  }
  return out;
}

/** Fresh (uncached) primary read for re-checks. */
export async function freshEvent(leagueKey, eventId) {
  const L = LEAGUES[leagueKey];
  const data = await fetchOnce(`${BASE}/${L.path}/summary?event=${eventId}&_=${Date.now()}`);
  const comp = data.header?.competitions?.[0];
  return comp ? normalizeCompetition(leagueKey, eventId, null, comp, {}) : null;
}

function team(c) {
  const t = c?.team || {};
  const tbd = !t.id || /^(tbd|tba)$/i.test(t.abbreviation || '') || /\bTBD\b/i.test(t.displayName || '');
  return {
    id: t.id || null,
    name: tbd ? (t.displayName && !/^tbd$/i.test(t.displayName) ? t.displayName : 'TBD') : t.displayName || t.name || 'TBD',
    short: t.shortDisplayName || t.name || t.abbreviation || 'TBD',
    abbr: t.abbreviation || 'TBD',
    logo: t.logo || (t.logos && t.logos[0]?.href) || null,
    color: t.color ? `#${t.color}` : null,
    record: c?.records?.[0]?.summary || null,
    rank: c?.curatedRank?.current && c.curatedRank.current < 99 ? c.curatedRank.current : null,
  };
}

function lines(c) {
  return (c?.linescores || []).map((l) => Math.round(Number(l.value ?? l.displayValue ?? 0)) || 0);
}

function mapState(status) {
  const t = status?.type || {};
  if (/CANCELED|POSTPONED|SUSPENDED|FORFEIT/i.test(t.name || '')) return 'canceled';
  if (t.completed || t.state === 'post') return 'post';
  if (/HALFTIME/i.test(t.name || '')) return 'half';
  if (t.state === 'in') return 'in';
  return 'pre';
}

export function normalizeCompetition(league, eventId, name, comp, extra = {}) {
  const cs = comp?.competitors || [];
  const home = cs.find((c) => c.homeAway === 'home') || cs[0];
  const away = cs.find((c) => c.homeAway === 'away') || cs[1];
  const status = comp?.status || extra.status || {};
  return {
    provider: 'espn',
    league,
    eventId: String(eventId),
    name: name || `${team(away).name} at ${team(home).name}`,
    shortName: extra.shortName || `${team(away).abbr} @ ${team(home).abbr}`,
    startTime: comp?.date || extra.date || null,
    venue: comp?.venue?.fullName || '',
    broadcast: (comp?.broadcasts || []).flatMap((b) => b.names || []).join(', ') || comp?.broadcast || '',
    home: team(home),
    away: team(away),
    homeScore: Number(home?.score?.value ?? home?.score ?? 0) || 0,
    awayScore: Number(away?.score?.value ?? away?.score ?? 0) || 0,
    homeLines: lines(home),
    awayLines: lines(away),
    state: mapState(status),
    period: Number(status.period || 0),
    clock: status.displayClock || '',
    detail: status?.type?.shortDetail || status?.type?.detail || '',
    notes: (comp?.notes || []).map((n) => n.headline).filter(Boolean).join(' · '),
    seasonType: extra.seasonType ?? null,
    week: extra.week ?? null,
  };
}

function normalizeEvent(league, e) {
  return normalizeCompetition(league, e.id, e.name, e.competitions?.[0], {
    shortName: e.shortName, date: e.date, status: e.status, seasonType: e.season?.type, week: e.week?.number,
  });
}

/** Scoreboard for a league. opts: { dates:'YYYYMMDD', seasontype, week, year } */
export async function scoreboard(leagueKey, opts = {}, ttlMs = 60_000) {
  const L = LEAGUES[leagueKey];
  if (!L) throw new Error('Unknown league');
  const q = new URLSearchParams({ limit: '300' });
  if (L.groups) q.set('groups', L.groups);
  if (opts.dates) q.set('dates', opts.dates);
  else if (opts.year) q.set('dates', String(opts.year));
  if (opts.seasontype) q.set('seasontype', String(opts.seasontype));
  if (opts.week) q.set('week', String(opts.week));
  const data = await fetchJson(`${BASE}/${L.path}/scoreboard?${q}`, ttlMs);
  const lg = data.leagues?.[0] || {};
  return {
    league: leagueKey,
    season: data.season || lg.season || null,
    week: data.week || null,
    calendar: (lg.calendar || []).filter((c) => typeof c === 'object').map((c) => ({
      label: c.label, value: c.value,
      entries: (c.entries || []).map((x) => ({ label: x.label, detail: x.detail, value: x.value, startDate: x.startDate, endDate: x.endDate })),
    })),
    events: (data.events || []).map((e) => normalizeEvent(leagueKey, e)),
  };
}

/** Single event by id via the summary endpoint (used for TBD/undated games). */
export async function eventById(leagueKey, eventId, ttlMs = 15_000) {
  const L = LEAGUES[leagueKey];
  if (!L || !/^\d{1,12}$/.test(String(eventId))) throw new Error('Bad event');
  const data = await fetchJson(`${BASE}/${L.path}/summary?event=${eventId}`, ttlMs);
  const comp = data.header?.competitions?.[0];
  if (!comp) return null;
  return normalizeCompetition(leagueKey, eventId, null, comp, { seasonType: data.header?.season?.type, week: data.header?.week });
}

/** NFL conference for a team id ('AFC' | 'NFC' | null). */
export async function nflConference(teamId) {
  if (!/^\d{1,4}$/.test(String(teamId || ''))) return null;
  const data = await fetchJson(`${BASE}/nfl/teams/${teamId}`, 24 * 3600e3);
  const parent = data.team?.groups?.parent?.id;
  return parent === '8' ? 'AFC' : parent === '7' ? 'NFC' : null;
}

/** YYYYMMDD in US Eastern — ESPN buckets scoreboards by Eastern date. */
export function easternDate(iso) {
  const d = iso ? new Date(iso) : new Date();
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return p.replace(/-/g, '');
}
