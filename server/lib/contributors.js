// Everyone who has entered a team's pools (or every team's, for platform admins).
// One row per person = name + contact; people sharing an email/phone (e.g. a parent buying for several kids) are linked, not merged.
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
  return [...people.values()].map((p) => {
    const linked = new Set();
    for (const c of p.contacts) for (const k of byContact.get(c)) if (k !== p.key) linked.add(people.get(k).name);
    const { contacts: _c, key: _k, ...rest } = p;
    return { ...rest, pools: p.pools.size, sharedWith: [...linked].sort(), orders: p.orders.reverse() };
  }).sort((a, b) => b.spentCents - a.spentCents || a.name.localeCompare(b.name));
}
