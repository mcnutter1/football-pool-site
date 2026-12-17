// Everyone who has entered a team's pools (or every team's, for platform admins).
// One row per person = name + contact; people sharing an email/phone (e.g. a parent buying for several kids) are linked, not merged.
import { emailSummary, reminderEmail } from './emailtrack.js';
import { money } from './util.js';

const ACTIONS = {
  reservation_created: ['🟨', 'Reserved squares'], entry_created: ['📝', 'Submitted an entry'], manual_reservation: ['➕', 'Added by an admin'],
  marked_paid: ['✅', 'Marked paid'], marked_unpaid: ['↩️', 'Marked unpaid'], released: ['🗑', 'Released'], order_edited: ['✏️', 'Details edited'],
  payment_reminder: ['🔔', 'Payment reminder sent'], order_claimed: ['📱', 'Opened their entry on another device'], contributor_email_changed: ['✏️', 'Email changed'],
};
const parse = (s) => { try { return s ? JSON.parse(s) : {}; } catch { return {}; } };
const sqList = (arr) => (arr?.length ? `#${arr.join(', #')}` : '');

/** Timeline of everything that happened with one contributor across the team's pools. */
export function contributorHistory(db, tenantId, person) {
  const ids = person.orders.map((o) => o.id);
  const ph = ids.map(() => '?').join(',');
  const byOrder = new Map(person.orders.map((o) => [o.id, o]));
  const items = new Map();
  for (const t of ['reservations', 'pickem_entries']) {
    for (const x of db.all(`SELECT id, order_id FROM ${t} WHERE order_id IN (${ph})`, ...ids)) items.set(`${t}:${x.id}`, x.order_id);
  }
  const contests = [...new Set(person.orders.map((o) => o.contestId))];
  const emails = db.all(`SELECT * FROM email_outbox WHERE tenant_id = ? AND (order_id IN (${ph})
      OR (order_id IS NULL AND kind IN ('receipt','reminder','reminder_final') AND ? != '' AND lower(to_email) = ?)) ORDER BY id`,
  tenantId, ...ids, String(person.email || '').toLowerCase(), String(person.email || '').toLowerCase()).map((e) => ({ ...emailSummary(e), contest: byOrder.get(e.order_id)?.contest || null }));
  const shown = new Set();
  const audits = db.all(`SELECT id, contest_id, actor, action, target, details, ip, created_at FROM audit_log
    WHERE tenant_id = ? AND contest_id IN (${contests.map(() => '?').join(',')}) AND target IS NOT NULL ORDER BY id`, tenantId, ...contests);
  const timeline = [];
  for (const a of audits) {
    const [kind, rest = ''] = a.target.split(':');
    let orderId = null;
    if (kind === 'order' && byOrder.has(Number(rest))) orderId = Number(rest);
    else if (kind === 'reservations' || kind === 'pickem_entries') orderId = rest.split(',').map((i) => items.get(`${kind}:${i}`)).find(Boolean) || null;
    if (!orderId) continue;
    const d = parse(a.details);
    const o = byOrder.get(orderId);
    const [icon, label] = ACTIONS[a.action] || ['•', a.action.replace(/_/g, ' ')];
    const mine = Array.isArray(d.subject) ? d.subject.find((s) => s.orderId === orderId) : null;
    const player = d.player || o.player || '';
    const summary = {
      reservation_created: () => [sqList(d.squares?.map((i) => i + 1)), d.amountCents != null ? money(d.amountCents) : '', d.method, player ? `🧢 ${player}` : ''].filter(Boolean).join(' · '),
      manual_reservation: () => [sqList(d.squares?.map((i) => i + 1)), d.amountCents != null ? money(d.amountCents) : '', d.paid ? 'recorded as paid' : 'unpaid', player ? `🧢 ${player}` : ''].filter(Boolean).join(' · '),
      entry_created: () => [d.entryName, d.amountCents != null ? money(d.amountCents) : '', player ? `🧢 ${player}` : ''].filter(Boolean).join(' · '),
      marked_paid: () => [sqList(mine?.squares), mine?.amountCents != null ? money(mine.amountCents) : ''].filter(Boolean).join(' · '),
      marked_unpaid: () => [sqList(mine?.squares), mine?.amountCents != null ? money(mine.amountCents) : ''].filter(Boolean).join(' · '),
      released: () => [sqList(mine?.squares), d.reason].filter(Boolean).join(' · '),
      order_edited: () => (d.before && d.after ? `Changed ${Object.keys(d.after).filter((k) => (d.before[k] ?? '') !== (d.after[k] ?? '')).join(', ') || 'nothing'}` : ''),
      payment_reminder: () => [d.kind === 'final' ? 'Final notice' : 'Standard', Array.isArray(d.items) ? d.items.join(', ') : '', d.amountCents != null ? money(d.amountCents) : ''].filter(Boolean).join(' · '),
      order_claimed: () => `Looked up with reference ${d.reference || o.reference}`,
      contributor_email_changed: () => `${d.from || 'none'} → ${d.to || 'none'}`,
    }[a.action]?.() || '';
    const mail = a.action === 'payment_reminder' ? reminderEmail(a, orderId, emails, shown) : null;
    const { subject: _s, ...details } = d;
    timeline.push({
      type: 'activity', at: a.created_at, icon, label, summary, action: a.action, actor: a.actor, ip: a.actor === 'public' ? a.ip : null,
      orderId, contestId: o.contestId, contest: o.contest, emailId: mail?.id || null, email: mail,
      details, item: mine, reference: o.reference, player, method: o.method, released: o.released,
    });
  }
  for (const e of emails) {
    if (!shown.has(e.id)) timeline.push({ type: 'email', at: e.sentAt || e.createdAt, icon: '✉️', label: e.kindLabel, summary: e.subject, emailId: e.id, email: e, orderId: e.orderId, contestId: e.contestId, contest: e.contest });
  }
  for (const w of db.all(`SELECT label, amount_cents, winner_order_id, paid_out_at, created_at FROM results WHERE winner_order_id IN (${ph})`, ...ids)) {
    const o = byOrder.get(w.winner_order_id);
    timeline.push({ type: 'win', at: w.created_at, icon: '🏆', label: `Won ${w.label}`, summary: money(w.amount_cents), orderId: o.id, contestId: o.contestId, contest: o.contest });
    if (w.paid_out_at) timeline.push({ type: 'win', at: w.paid_out_at, icon: '💸', label: 'Prize paid out', summary: `${w.label} · ${money(w.amount_cents)}`, orderId: o.id, contestId: o.contestId, contest: o.contest });
  }
  // Newest first; an email sent in the same instant as its triggering action still lists after it.
  const rank = { activity: 0, email: 1, win: 2 };
  timeline.sort((a, b) => b.at.localeCompare(a.at) || rank[b.type] - rank[a.type]);
  const devices = db.get(`SELECT COUNT(DISTINCT device_id) n FROM order_devices WHERE order_id IN (${ph})`, ...ids).n;
  return { timeline, emails: emails.reverse(), devices };
}

export function contributorsFor(db, tenantId = null) {
  const orders = db.all(`SELECT o.id, c.tenant_id, o.full_name, o.email, o.phone, o.contest_id, o.created_at, o.reference, o.payment_method, o.player_name, o.player_number,
      c.title AS contest_title, c.type AS contest_type,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL AND r.payment_status = 'paid')
        + (SELECT COALESCE(SUM(amount_cents), 0) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL AND e.payment_status = 'paid') AS paid_cents,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL AND r.payment_status = 'unpaid')
        + (SELECT COALESCE(SUM(amount_cents), 0) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL AND e.payment_status = 'unpaid') AS owed_cents,
      (SELECT COUNT(*) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL)
        + (SELECT COUNT(*) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL) AS items,
      (SELECT GROUP_CONCAT(n, ', ') FROM (SELECT square_idx + 1 AS n FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL ORDER BY square_idx)) AS squares,
      (SELECT GROUP_CONCAT(entry_name, ', ') FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL) AS entries,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM results x WHERE x.winner_order_id = o.id) AS won_cents,
      (SELECT GROUP_CONCAT(label, ', ') FROM results x WHERE x.winner_order_id = o.id) AS won_labels
    FROM orders o JOIN contests c ON c.id = o.contest_id
    WHERE (? IS NULL OR c.tenant_id = ?) AND c.is_demo = 0 AND o.source != 'demo' ORDER BY o.created_at`, tenantId, tenantId);
  const people = new Map();
  const byContact = new Map();
  for (const o of orders) {
    const phone = String(o.phone || '').replace(/\D/g, '').slice(-10);
    const email = String(o.email || '').trim().toLowerCase();
    const name = String(o.full_name || '').trim().replace(/\s+/g, ' ');
    const scope = tenantId == null ? `${o.tenant_id}|` : '';
    const contact = email ? `e:${email}` : phone ? `p:${phone}` : '';
    const key = `${scope}${name.toLowerCase()}|${contact}`;
    const p = people.get(key) || {
      key, tenantId: o.tenant_id, name, email: '', phone: '', pools: new Set(), items: 0, spentCents: 0, owedCents: 0, wonCents: 0,
      firstSeen: o.created_at, lastSeen: o.created_at, orders: [], contacts: new Set(),
    };
    if (o.email) p.email = o.email;
    if (o.phone) p.phone = o.phone;
    if (email) p.contacts.add(`${scope}e:${email}`);
    if (phone) p.contacts.add(`${scope}p:${phone}`);
    if (o.items) p.pools.add(o.contest_id);
    p.items += o.items;
    p.spentCents += o.paid_cents;
    p.owedCents += o.owed_cents;
    p.wonCents += o.won_cents;
    p.lastSeen = o.created_at;
    p.orders.push({
      id: o.id, contestId: o.contest_id, contest: o.contest_title, type: o.contest_type, reference: o.reference, createdAt: o.created_at,
      method: o.payment_method, player: o.player_name ? `${o.player_number ? `#${o.player_number} ` : ''}${o.player_name}` : '',
      squares: o.squares || '', entries: o.entries || '', items: o.items, paidCents: o.paid_cents, owedCents: o.owed_cents, wonCents: o.won_cents, won: o.won_labels || '',
      released: !o.items,
    });
    people.set(key, p);
  }
  for (const p of people.values()) for (const c of p.contacts) { if (!byContact.has(c)) byContact.set(c, new Set()); byContact.get(c).add(p.key); }
  const mail = new Map(db.all(`SELECT order_id, COUNT(*) n, SUM(opened_at IS NOT NULL) opened, SUM(delivery IN ('bounced','complained')) bad
    FROM email_outbox WHERE order_id IS NOT NULL AND (? IS NULL OR tenant_id = ?) GROUP BY order_id`, tenantId, tenantId).map((r) => [r.order_id, r]));
  return [...people.values()].map((p) => {
    const linked = new Set();
    for (const c of p.contacts) for (const k of byContact.get(c)) if (k !== p.key) linked.add(people.get(k).name);
    const em = p.orders.reduce((a, o) => { const m = mail.get(o.id); return m ? { sent: a.sent + m.n, opened: a.opened + m.opened, bounced: a.bounced + m.bad } : a; }, { sent: 0, opened: 0, bounced: 0 });
    const { contacts: _c, key: _k, ...rest } = p;
    return { ...rest, id: p.orders[0].id, emails: em, pools: p.pools.size, sharedWith: [...linked].sort(), orders: [...p.orders].reverse() };
  }).sort((a, b) => b.spentCents - a.spentCents || a.name.localeCompare(b.name));
}
