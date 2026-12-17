// Queues "your entry changed" emails to entrants. Changes are held for a short delay and compared against
// the state before the first change, so a mistake that's undone quickly sends nothing and bursts become one email.
import { getContestById } from './contests.js';
import { sendMail } from './mailer.js';
import { buildStatusUpdate } from './notices.js';

export const NOTICE_DELAY_MS = 2 * 60_000;
const tableFor = (c) => (c.type === 'squares' ? 'reservations' : 'pickem_entries');
const stateOf = (row) => (row.released_at ? 'released' : row.payment_status);

/** Record the pre-change state of items about to change. `rows` are item rows read before the update. */
export function queueNotice(db, { contest, rows, actor, reason = '' }) {
  if (contest.is_demo || contest.settings.notify_buyers === false) return;
  const byOrder = new Map();
  for (const r of rows) byOrder.set(r.order_id, [...(byOrder.get(r.order_id) || []), r]);
  const due = new Date(Date.now() + NOTICE_DELAY_MS).toISOString();
  for (const [orderId, list] of byOrder) {
    const o = db.get("SELECT email, source FROM orders WHERE id = ?", orderId);
    if (!o?.email || o.source === 'demo') continue;
    const cur = db.get('SELECT snapshot FROM notice_queue WHERE order_id = ?', orderId);
    const snap = cur ? JSON.parse(cur.snapshot) : {};
    for (const r of list) if (!(r.id in snap)) snap[r.id] = stateOf(r);
    db.run(`INSERT INTO notice_queue(order_id, contest_id, tenant_id, snapshot, reason, actor, due_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(order_id) DO UPDATE SET snapshot = excluded.snapshot, reason = COALESCE(NULLIF(excluded.reason, ''), notice_queue.reason), actor = excluded.actor, due_at = excluded.due_at`,
    orderId, contest.id, contest.tenant_id, JSON.stringify(snap), reason || '', actor, due);
  }
}

/** Sends every queued notice that is due (or all of them with { all: true }). */
export async function flushNotices(db, { all = false } = {}) {
  const rows = db.all(`SELECT * FROM notice_queue ${all ? '' : 'WHERE due_at <= ?'} ORDER BY due_at`, ...(all ? [] : [new Date().toISOString()]));
  for (const q of rows) {
    if (!db.run('DELETE FROM notice_queue WHERE order_id = ? AND due_at = ?', q.order_id, q.due_at).changes) continue;
    try {
      const contest = getContestById(db, q.contest_id);
      const order = db.get('SELECT * FROM orders WHERE id = ?', q.order_id);
      const tenant = db.get('SELECT * FROM tenants WHERE id = ?', q.tenant_id);
      if (!contest || !order?.email || !tenant) continue;
      const snap = JSON.parse(q.snapshot);
      const items = db.all(`SELECT * FROM ${tableFor(contest)} WHERE order_id = ?`, order.id);
      const changed = (from, to) => items.filter((i) => i.id in snap && snap[i.id] !== to && (!from || snap[i.id] === from) && stateOf(i) === to).map((i) => ({ ...i, was: snap[i.id] }));
      const mail = buildStatusUpdate({
        tenant, contest, order,
        paid: changed(null, 'paid'), unpaid: changed('paid', 'unpaid'), released: changed(null, 'released'),
        owed: items.filter((i) => stateOf(i) === 'unpaid'), reason: q.reason || '',
      });
      if (!mail) continue;
      await sendMail(db, {
        to: order.email, subject: mail.subject, text: mail.text, html: mail.html, replyTo: q.actor || null, sentBy: q.actor || null,
        tenantId: tenant.id, contestId: contest.id, orderId: order.id, kind: mail.kind, track: true,
      });
    } catch (err) { console.error('[notices]', err.message); }
  }
}

export function startNoticeWorker(db) {
  setInterval(() => { flushNotices(db).catch((err) => console.error('[notices]', err.message)); }, 15_000).unref();
}
