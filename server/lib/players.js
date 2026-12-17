import { v, badRequest, notFound, nowIso } from './util.js';

const numKey = (n) => (/^\d+$/.test(n) ? Number(n) : 1e6);

export function listPlayers(db, tenantId, { includeArchived = false } = {}) {
  const rows = db.all(`SELECT id, first_name, last_name, number, archived_at FROM players WHERE tenant_id = ? ${includeArchived ? '' : 'AND archived_at IS NULL'}`, tenantId);
  return rows.sort((a, b) => numKey(a.number) - numKey(b.number) || a.number.localeCompare(b.number) || a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name));
}

export const fullName = (p) => `${p.first_name} ${p.last_name}`.trim();

/** Privacy-friendly label for the public entry form: "#12 · Jake S." */
export function publicLabel(p) {
  const initial = p.last_name ? ` ${p.last_name[0].toUpperCase()}.` : '';
  return `${p.number ? `#${p.number} · ` : ''}${p.first_name}${initial}`;
}

export function publicRoster(db, tenantId) {
  return listPlayers(db, tenantId).map((p) => ({ id: p.id, label: publicLabel(p) }));
}

/** Players ranked by squares/entries sold in one pool (competition ranking: 1, 1, 3). */
export function poolLeaderboard(db, contest) {
  const table = contest.type === 'squares' ? 'reservations' : 'pickem_entries';
  const sold = new Map(db.all(`SELECT o.player_id, COUNT(*) n FROM ${table} i JOIN orders o ON o.id = i.order_id
    WHERE i.contest_id = ? AND i.released_at IS NULL AND o.player_id IS NOT NULL GROUP BY o.player_id`, contest.id).map((r) => [r.player_id, r.n]));
  const players = listPlayers(db, contest.tenant_id, { includeArchived: true }).filter((p) => !p.archived_at || sold.has(p.id));
  const rows = players.map((p) => ({ number: p.number, name: `${p.first_name}${p.last_name ? ` ${p.last_name[0].toUpperCase()}.` : ''}`, sold: sold.get(p.id) || 0 }))
    .sort((a, b) => b.sold - a.sold || numKey(a.number) - numKey(b.number) || a.name.localeCompare(b.name));
  let rank = 0;
  return rows.map((r, i) => ({ ...r, rank: i && rows[i - 1].sold === r.sold ? rank : (rank = i + 1) }));
}

export function normalizePlayer(b) {
  const first = v.str(b.firstName, 'First name', { max: 40, required: true });
  const last = v.str(b.lastName, 'Last name', { max: 40 });
  const number = v.str(b.number, 'Number', { max: 4 }).replace(/^#/, '');
  if (number && !/^[0-9A-Za-z]{1,4}$/.test(number)) throw badRequest('Jersey number may be up to 4 letters/digits');
  return { first, last, number };
}

/** Resolve the player picked on an entry form to the snapshot stored on the order. */
export function resolvePlayer(db, tenantId, playerId) {
  const p = db.get('SELECT * FROM players WHERE id = ? AND tenant_id = ? AND archived_at IS NULL', Number(playerId), tenantId);
  if (!p) throw badRequest('That player is no longer on the roster — please pick again');
  return { player_id: p.id, player_name: fullName(p), player_number: p.number };
}

/** Keep open pools in sync after a roster edit; finalized pools keep their snapshot. */
export function propagatePlayer(db, player) {
  db.run(`UPDATE orders SET player_name = ?, player_number = ? WHERE player_id = ?
    AND contest_id IN (SELECT id FROM contests WHERE finalized_at IS NULL AND status != 'final')`, fullName(player), player.number, player.id);
}

export function getPlayer(db, tenantId, id) {
  const p = db.get('SELECT * FROM players WHERE id = ? AND tenant_id = ?', Number(id), tenantId);
  if (!p) throw notFound('Player not found');
  return p;
}

export { nowIso };
