// Prize payouts: the organizer asks a winner how they'd like to be paid (or offers to let them donate it back),
// the winner answers on a private link, and every step closes the loop with a confirmation email.
import { tenantUrl } from '../config.js';
import { audit, getContestById } from './contests.js';
import { fromAs, sendMail } from './mailer.js';
import { brandingOf } from './tenants.js';
import { badRequest, conflict, money, notFound, nowIso, parseJson, randomToken, sha256, v } from './util.js';

export const PAYOUT_METHODS = { venmo: 'Venmo', cash: 'Cash', check: 'Check', zelle: 'Zelle', other: 'Other' };
const REQUEST_DAYS = 60;
const OPEN = ['requested', 'chosen', 'donate'];

/** Effective payout state; workflow data only counts while it belongs to the current winner. */
export function payoutStatus(r) {
  const mine = r.payout_order_id != null && r.payout_order_id === r.winner_order_id;
  if (mine && r.payout_status === 'donated') return 'donated';
  if (r.paid_out_at) return 'paid';
  return mine && OPEN.includes(r.payout_status) ? r.payout_status : 'pending';
}

export function payoutView(r) {
  const mine = r.payout_order_id != null && r.payout_order_id === r.winner_order_id;
  return {
    status: payoutStatus(r),
    offer: mine ? parseJson(r.payout_offer, null) : null,
    reply: mine ? parseJson(r.payout_reply, null) : null,
    method: r.payout_method || null,
    note: r.payout_note || '',
    requestedAt: mine ? r.payout_requested_at : null,
    repliedAt: mine ? r.payout_replied_at : null,
  };
}

export const describeReply = (reply) => {
  if (!reply) return '';
  if (reply.choice === 'donate') return 'Donate it back to the team';
  const label = PAYOUT_METHODS[reply.choice] || reply.choice;
  return `${label}${reply.detail ? ` — ${reply.detail}` : ''}`;
};

const RESULT_SQL = `SELECT r.*, o.full_name winner_full_name, o.email winner_email, o.phone winner_phone
  FROM results r LEFT JOIN orders o ON o.id = r.winner_order_id`;

function loadResult(db, contest, key) {
  const r = db.get(`${RESULT_SQL} WHERE r.contest_id = ? AND r.period_key = ?`, contest.id, String(key));
  if (!r) throw notFound('Result not found');
  if (!r.winner_order_id) throw conflict('This prize has no winner to pay');
  if (['pending', 'mismatch'].includes(r.verify_status)) throw conflict('This result is still being verified — approve it before paying out');
  return r;
}

function teamRecipients(db, contest) {
  const owners = db.all("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ? AND m.role = 'owner' AND u.disabled_at IS NULL", contest.tenant_id);
  return [...new Set([contest.settings.notify_admin_email, ...owners.map((o) => o.email)].filter(Boolean).map((e) => e.toLowerCase()))];
}

function mailCtx(db, contest) {
  const tenant = db.get('SELECT * FROM tenants WHERE id = ?', contest.tenant_id);
  return { tenant, brand: brandingOf(tenant).primary, heading: tenant.name };
}

const firstName = (r) => String(r.winner_full_name || r.winner_name || 'there').split(' ')[0];

/** Step 1: ask the winner how they want their prize. Returns the private link (to text it when there's no email). */
export async function requestChoice(db, contest, key, b, actor) {
  const r = loadResult(db, contest, key);
  const status = payoutStatus(r);
  if (status === 'paid' || status === 'donated') throw conflict('This prize is already settled');
  const methods = [...new Set(Array.isArray(b.methods) ? b.methods : [])].filter((m) => PAYOUT_METHODS[m]);
  if (!methods.length) throw badRequest('Offer at least one way to be paid');
  const offer = { methods, donate: Boolean(b.donate), message: v.text(b.message, 'Message', 1000) };
  const token = randomToken(24);
  db.run(`UPDATE results SET payout_status = 'requested', payout_order_id = ?, payout_offer = ?, payout_reply = NULL, payout_token_hash = ?,
    payout_requested_at = ?, payout_replied_at = NULL WHERE id = ?`, r.winner_order_id, JSON.stringify(offer), sha256(token), nowIso(), r.id);
  const { tenant, brand, heading } = mailCtx(db, contest);
  const link = tenantUrl(tenant.slug, `/payout/${token}`);
  let emailed = false;
  let captured = false;
  if (r.winner_email) {
    const options = methods.map((m) => PAYOUT_METHODS[m]).join(', ');
    // Plain wording, a direct link and a person-like sender keep this out of spam and Promotions.
    const out = await sendMail(db, {
      to: r.winner_email, from: fromAs(tenant.name),
      subject: `Your ${r.label} prize: how should we pay you?`,
      text: `Hi ${firstName(r)},\n\nCongratulations — your entry won ${r.label} in ${tenant.name}'s ${contest.title}: ${money(r.amount_cents)}.\n\n`
        + `Please let us know how you'd like to receive it (${options}${offer.donate ? ', or donate it back to the team' : ''}).\n\n{button}\n\n`
        + `${offer.message ? `${offer.message}\n\n` : ''}Thanks for supporting ${tenant.name}!`,
      button: { label: 'Choose how to get paid', url: link },
      brand, heading, replyTo: teamRecipients(db, contest).slice(0, 5),
      tenantId: tenant.id, contestId: contest.id, orderId: r.winner_order_id, kind: 'payout_request',
    });
    emailed = Boolean(out.sent);
    captured = Boolean(out.captured);
  }
  audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor, action: 'payout_requested', target: r.period_key, details: { winner: r.winner_name, methods, donate: offer.donate, emailed } });
  return { link, emailed, captured };
}

/** Closes a prize as paid (how + note) or donated, optionally emailing the winner a confirmation. */
export async function settlePayout(db, contest, key, b, actor) {
  const r = loadResult(db, contest, key);
  const donated = b.action === 'donated';
  const method = donated ? null : v.oneOf(b.method, 'Paid with', Object.keys(PAYOUT_METHODS));
  const note = v.str(b.note, 'Note', { max: 200 });
  const now = nowIso();
  db.run(`UPDATE results SET payout_status = ?, payout_order_id = ?, payout_method = ?, payout_note = ?, paid_out_at = ?, payout_token_hash = NULL WHERE id = ?`,
    donated ? 'donated' : 'paid', r.winner_order_id, method, note, donated ? null : now, r.id);
  let emailed = false;
  if (b.notify && r.winner_email) {
    const { tenant, brand, heading } = mailCtx(db, contest);
    const out = await sendMail(db, donated ? {
      to: r.winner_email, from: fromAs(tenant.name),
      subject: 'Thanks for donating your prize',
      text: `Hi ${firstName(r)},\n\nThank you! Your ${r.label} prize of ${money(r.amount_cents)} from ${contest.title} has been donated back to ${tenant.name}.${note ? `\n\n${note}` : ''}\n\nYour generosity makes a real difference.`,
      brand, heading, replyTo: teamRecipients(db, contest).slice(0, 5), tenantId: tenant.id, contestId: contest.id, orderId: r.winner_order_id, kind: 'payout_donated',
    } : {
      to: r.winner_email, from: fromAs(tenant.name),
      subject: `Your ${r.label} prize has been paid`,
      text: `Hi ${firstName(r)},\n\nYour ${r.label} prize of ${money(r.amount_cents)} from ${tenant.name}'s ${contest.title} was paid via ${PAYOUT_METHODS[method]}.${note ? `\n\n${note}` : ''}\n\nCongratulations again, and thanks for supporting the team!`,
      brand, heading, replyTo: teamRecipients(db, contest).slice(0, 5), tenantId: tenant.id, contestId: contest.id, orderId: r.winner_order_id, kind: 'payout_paid',
    });
    emailed = Boolean(out.sent);
  }
  audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor, action: donated ? 'payout_donated' : 'payout_marked_paid', target: r.period_key,
    details: { period: r.label, winner: r.winner_name, amountCents: r.amount_cents, method, note, emailed } });
  return { emailed };
}

export function resetPayout(db, contest, key, actor) {
  const r = loadResult(db, contest, key);
  db.run(`UPDATE results SET payout_status = NULL, payout_order_id = NULL, payout_offer = NULL, payout_reply = NULL, payout_method = NULL, payout_note = NULL,
    payout_token_hash = NULL, payout_requested_at = NULL, payout_replied_at = NULL, paid_out_at = NULL WHERE id = ?`, r.id);
  audit(db, { tenantId: contest.tenant_id, contestId: contest.id, actor, action: 'payout_marked_unpaid', target: r.period_key, details: { period: r.label, winner: r.winner_name } });
}

// ---------------- Winner's private link ----------------

function byToken(db, token) {
  if (!/^[\w-]{20,64}$/.test(String(token || ''))) throw notFound('This link is invalid');
  const r = db.get(`${RESULT_SQL} WHERE r.payout_token_hash = ?`, sha256(token));
  if (!r || r.payout_order_id !== r.winner_order_id) throw notFound('This link is no longer valid');
  if (Date.parse(r.payout_requested_at) < Date.now() - REQUEST_DAYS * 864e5) throw notFound('This link has expired — contact the organizers');
  const contest = getContestById(db, r.contest_id);
  const tenant = db.get("SELECT * FROM tenants WHERE id = ? AND status = 'active'", contest.tenant_id);
  if (!tenant) throw notFound('This link is no longer valid');
  return { r, contest, tenant };
}

export function publicPayout(db, token) {
  const { r, contest, tenant } = byToken(db, token);
  const offer = parseJson(r.payout_offer, { methods: [], donate: false, message: '' });
  return {
    team: tenant.name, tenant: tenant.slug, contest: contest.title, label: r.label, amountCents: r.amount_cents, winner: firstName(r),
    status: payoutStatus(r), methods: offer.methods.map((m) => ({ key: m, label: PAYOUT_METHODS[m] })), donate: offer.donate, message: offer.message,
    reply: parseJson(r.payout_reply, null),
  };
}

const DETAIL = {
  venmo: (s) => {
    const h = v.str(s, 'Venmo username', { max: 40, required: true }).replace(/^@/, '');
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(h)) throw badRequest('Venmo usernames use letters, numbers, - and _');
    return `@${h}`;
  },
  zelle: (s) => v.str(s, 'Zelle email or phone', { min: 5, max: 80, required: true }),
  check: (s) => v.text(s, 'Mailing address', 300) || (() => { throw badRequest('Mailing address is required'); })(),
  cash: (s) => v.str(s, 'Note', { max: 200 }),
  other: (s) => v.str(s, 'Details', { max: 200, required: true }),
};

/** The winner's answer. They can change it until the organizer settles the prize. */
export async function submitChoice(db, token, b) {
  const { r, contest, tenant } = byToken(db, token);
  const status = payoutStatus(r);
  if (status === 'paid' || status === 'donated') throw conflict('This prize has already been settled');
  const offer = parseJson(r.payout_offer, { methods: [], donate: false });
  const choice = String(b.choice || '');
  if (choice === 'donate' ? !offer.donate : !offer.methods.includes(choice)) throw badRequest('Choose one of the options offered');
  const reply = { choice, detail: choice === 'donate' ? '' : DETAIL[choice](b.detail), at: nowIso() };
  db.run('UPDATE results SET payout_status = ?, payout_reply = ?, payout_replied_at = ? WHERE id = ?', choice === 'donate' ? 'donate' : 'chosen', JSON.stringify(reply), reply.at, r.id);
  audit(db, { tenantId: tenant.id, contestId: contest.id, actor: `winner:${r.winner_name || 'unknown'}`, action: 'payout_choice', target: r.period_key, details: { choice: describeReply(reply) } });

  const brand = brandingOf(tenant).primary;
  const what = `${r.label} (${money(r.amount_cents)}) in ${contest.title}`;
  if (r.winner_email) {
    await sendMail(db, {
      to: r.winner_email, from: fromAs(tenant.name),
      subject: choice === 'donate' ? 'Thanks for donating your prize' : `Got it — we'll pay you via ${PAYOUT_METHODS[choice]}`,
      text: choice === 'donate'
        ? `Hi ${firstName(r)},\n\nThank you for donating your ${what} back to ${tenant.name}! The organizers will confirm it shortly.`
        : `Hi ${firstName(r)},\n\nThanks! We'll send your ${what} via ${describeReply(reply)}. You'll get another email once it's been paid.\n\nNeed to change something? You can update your answer until it's paid.\n\n{button}`,
      button: choice === 'donate' ? null : { label: 'Update my answer', url: tenantUrl(tenant.slug, `/payout/${token}`) },
      brand, heading: tenant.name, replyTo: teamRecipients(db, contest).slice(0, 5), tenantId: tenant.id, contestId: contest.id, orderId: r.winner_order_id, kind: 'payout_ack',
    });
  }
  const adminUrl = tenantUrl(tenant.slug, `/admin/contests/${contest.id}?tab=payouts&payout=${encodeURIComponent(r.period_key)}`);
  for (const to of teamRecipients(db, contest)) {
    await sendMail(db, {
      to,
      subject: choice === 'donate' ? `${r.winner_name} is donating their ${r.label} prize` : `${r.winner_name} chose ${PAYOUT_METHODS[choice]} (${r.label})`,
      text: `${r.winner_full_name || r.winner_name} answered for ${what}:\n\n${describeReply(reply)}\n\n{button}`,
      button: { label: choice === 'donate' ? 'Confirm the donation' : 'Mark it paid', url: adminUrl }, brand,
      heading: tenant.name, replyTo: r.winner_email || null, tenantId: tenant.id, contestId: contest.id, kind: 'admin_alert',
    });
  }
  return { status: choice === 'donate' ? 'donate' : 'chosen', reply };
}

/** Prizes the team still has to handle, most actionable first. */
export function payoutTodos(db, tenantId) {
  const rank = { chosen: 0, donate: 1, pending: 2, requested: 3 };
  return db.all(`${RESULT_SQL.replace('FROM results r', 'FROM results r JOIN contests c ON c.id = r.contest_id')}
      WHERE c.tenant_id = ? AND c.status != 'archived' AND c.is_demo = 0 AND r.winner_order_id IS NOT NULL AND COALESCE(r.verify_status, 'manual') NOT IN ('pending','mismatch')`, tenantId)
    .map((r) => ({ r, status: payoutStatus(r) }))
    .filter((x) => rank[x.status] != null)
    .sort((a, b) => rank[a.status] - rank[b.status] || String(a.r.created_at).localeCompare(String(b.r.created_at)))
    .map(({ r, status }) => {
      const c = getContestById(db, r.contest_id);
      return {
        contestId: r.contest_id, contest: c.title, key: r.period_key, label: r.label, amountCents: r.amount_cents, winner: r.winner_name,
        email: r.winner_email || '', phone: r.winner_phone || '', status, reply: describeReply(payoutView(r).reply), requestedAt: r.payout_requested_at,
      };
    });
}
