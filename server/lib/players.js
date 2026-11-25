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
