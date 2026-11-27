// Everyone who has entered a team's pools (or every team's, for platform admins), grouped by email/phone.
export function contributorsFor(db, tenantId = null) {
  const orders = db.all(`SELECT o.id, c.tenant_id, o.full_name, o.email, o.phone, o.contest_id, o.created_at,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL AND r.payment_status = 'paid')
        + (SELECT COALESCE(SUM(amount_cents), 0) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL AND e.payment_status = 'paid') AS paid_cents,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL AND r.payment_status = 'unpaid')
        + (SELECT COALESCE(SUM(amount_cents), 0) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL AND e.payment_status = 'unpaid') AS owed_cents,
      (SELECT COUNT(*) FROM reservations r WHERE r.order_id = o.id AND r.released_at IS NULL)
        + (SELECT COUNT(*) FROM pickem_entries e WHERE e.order_id = o.id AND e.released_at IS NULL) AS items,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM results x WHERE x.winner_order_id = o.id) AS won_cents
    FROM orders o JOIN contests c ON c.id = o.contest_id
    WHERE (? IS NULL OR c.tenant_id = ?) AND c.is_demo = 0 AND o.source != 'demo' ORDER BY o.created_at`, tenantId, tenantId);
  const people = new Map();
  for (const o of orders) {
    const phone = String(o.phone || '').replace(/\D/g, '').slice(-10);
    const key = (tenantId == null ? `${o.tenant_id}|` : '') + (o.email ? `e:${o.email.toLowerCase()}` : phone ? `p:${phone}` : `n:${o.full_name.toLowerCase()}`);
    const p = people.get(key) || { tenantId: o.tenant_id, name: o.full_name, email: '', phone: '', pools: new Set(), items: 0, spentCents: 0, owedCents: 0, wonCents: 0, firstSeen: o.created_at, lastSeen: o.created_at };
    p.name = o.full_name;
    if (o.email) p.email = o.email;
    if (o.phone) p.phone = o.phone;
    p.pools.add(o.contest_id);
    p.items += o.items;
    p.spentCents += o.paid_cents;
    p.owedCents += o.owed_cents;
    p.wonCents += o.won_cents;
    p.lastSeen = o.created_at;
    people.set(key, p);
  }
  return [...people.values()].map((p) => ({ ...p, pools: p.pools.size })).sort((a, b) => b.spentCents - a.spentCents || a.name.localeCompare(b.name));
}
