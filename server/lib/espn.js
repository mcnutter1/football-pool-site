// Free ESPN public scoreboard feed (no key). Responses are cached to stay well within fair use.
const BASE = 'https://site.api.espn.com/apis/site/v2/sports/football';

export const LEAGUES = {
  nfl: { path: 'nfl', label: 'NFL' },
  ncaaf: { path: 'college-football', label: 'College Football', groups: '80' },
};

const cache = new Map();
const MAX_CACHE = 300;

async function fetchJson(url, ttlMs) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TeamPoolHub/1.0)', Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`ESPN ${res.status} for ${url}`);
  const data = await res.json();
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(url, { at: Date.now(), data });
  return data;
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
