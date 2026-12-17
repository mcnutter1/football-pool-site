// Branded transactional emails to entrants. Every message shares one layout so receipts, reminders and
// status updates look and read the same, with a matching plain-text part.
import { apexUrl, tenantUrl } from '../config.js';
import { brandingOf, inkFor } from './tenants.js';
import { money } from './util.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const REMINDER_KINDS = ['standard', 'final'];

export function formatDeadline(iso, tz) {
  const opts = { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  try { return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz || 'America/New_York' }).format(new Date(iso)); } catch {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'America/New_York' }).format(new Date(iso));
  }
}

function venmoLink(handle, cents, memo) {
  const q = new URLSearchParams({ txn: 'pay', amount: (cents / 100).toFixed(2), note: memo });
  return `https://venmo.com/${encodeURIComponent(handle)}?${q}`;
}

const TONES = { brand: null, ok: ['#16A34A', '#FFFFFF'], warn: ['#CA8A04', '#FFFFFF'], danger: ['#DC2626', '#FFFFFF'] };
const CHIP = { paid: '#22C55E', unpaid: '#FACC15', released: '#9CA3AF' };

/** Common facts about an entry used by every message. */
function entry(tenant, contest, order, items) {
  const isSq = contest.type === 'squares';
  const many = items.length > 1;
  return {
    isSq, many,
    noun: isSq ? (many ? 'squares' : 'square') : (many ? 'entries' : 'entry'),
    is: many ? 'are' : 'is', have: many ? 'have' : 'has', them: many ? 'them' : 'it',
    label: (i) => (isSq ? `#${i.square_idx + 1}` : i.entry_name),
    first: String(order.full_name || '').trim().split(/\s+/)[0] || 'there',
    boardUrl: tenantUrl(tenant.slug, `/${contest.slug}`),
    memo: `${contest.title} ${order.reference}`.slice(0, 60),
  };
}

/** How-to-pay block for the entry's payment method, as { text, html }. */
function payment(contest, order, due, button) {
  const p = contest.settings.payment;
  const memo = `${contest.title} ${order.reference}`.slice(0, 60);
  if (order.payment_method === 'venmo' && p.venmo_handle) {
    const link = venmoLink(p.venmo_handle, due, memo);
    return {
      text: `Pay with Venmo: @${p.venmo_handle}\nAmount: ${money(due)}\nMemo: ${memo}${p.venmo_last4 ? `\nIf Venmo asks, the last 4 digits of the phone number are ${p.venmo_last4}.` : ''}\nPay now: ${link}`,
      html: `<p style="margin:0 0 10px;font-size:14px;line-height:1.5;color:#111">Send <b>${money(due)}</b> to <b>@${esc(p.venmo_handle)}</b> on Venmo with the memo <b style="font-family:Menlo,Consolas,monospace">${esc(memo)}</b>.</p>
        ${p.venmo_last4 ? `<p style="margin:0 0 10px;font-size:13px;color:#6b7280">If Venmo asks you to confirm, the last 4 digits of the phone number are <b>${esc(p.venmo_last4)}</b>.</p>` : ''}
        ${button(link, `Pay ${money(due)} with Venmo`, '#008CFF', '#FFFFFF')}`,
    };
  }
  const line = order.payment_method === 'cash' ? ['Cash', p.cash_instructions || 'Give cash to a team organizer.'] : [p.other_label || 'Payment', p.other_instructions || 'Contact a team organizer.'];
  return { text: `${line[0]}: ${line[1]}`, html: `<p style="margin:0;font-size:14px;line-height:1.5;color:#111"><b>${esc(line[0])}:</b> ${esc(line[1])}</p>` };
}

/**
 * The shared layout. `rows` are [label, html, text]; `sections` are { title, html, text }.
 * Returns { html, text } with the same content in both.
 */
function layout({ tenant, contest, subject, preheader, badge, tone = 'brand', title, first, paragraphs, rows, amount, sections = [], note }) {
  const b = brandingOf(tenant);
  const brand = b.primary;
  const brandInk = inkFor(brand);
  const dark = b.dark;
  const darkInk = inkFor(dark);
  const [accent, accentInk] = TONES[tone] || [brand, brandInk];
  const logo = b.logo ? (/^https:\/\//.test(b.logo) ? b.logo : apexUrl(b.logo)) : null;
  const boardUrl = tenantUrl(tenant.slug, `/${contest.slug}`);
  const button = (href, label, bg, fg) => `<table cellpadding="0" cellspacing="0" role="presentation" style="margin:6px 0"><tr><td style="border-radius:10px;background:${bg}"><a href="${esc(href)}" style="display:inline-block;padding:13px 22px;color:${fg};font-weight:700;font-size:15px;text-decoration:none;border-radius:10px">${esc(label)}</a></td></tr></table>`;
  const secs = sections.map((s) => (typeof s === 'function' ? s(button) : s));
  const row = ([k, v]) => `<tr><td style="padding:6px 0;color:#6b7280;font-size:13px;width:110px;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;color:#111;font-size:14px;font-weight:600">${v}</td></tr>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(preheader)}</div>
<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr><td align="center" style="padding:24px 12px">
<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden">
  <tr><td style="background:${dark};color:${darkInk};padding:18px 24px;border-bottom:4px solid ${brand}">
    <table cellpadding="0" cellspacing="0" role="presentation"><tr>
      ${logo ? `<td style="padding-right:12px"><img src="${esc(logo)}" alt="${esc(tenant.name)} logo" height="40" style="display:block;height:40px;max-width:120px;border-radius:6px"></td>` : ''}
      <td style="font-size:18px;font-weight:800;letter-spacing:.02em">${esc(tenant.name)}</td></tr></table></td></tr>
  <tr><td style="padding:24px 24px 6px">
    <span style="display:inline-block;padding:5px 12px;border-radius:999px;background:${accent};color:${accentInk};font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase">${esc(badge)}</span>
    <h1 style="margin:14px 0 8px;font-size:22px;line-height:1.25;color:#111">${esc(title)}</h1>
    <p style="margin:0 0 6px;font-size:15px;line-height:1.55;color:#334155">Hi ${esc(first)},</p>
    ${paragraphs.map((p) => `<p style="margin:0 0 8px;font-size:15px;line-height:1.55;color:#334155">${esc(p)}</p>`).join('')}</td></tr>
  <tr><td style="padding:12px 24px 4px">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px"><tr><td style="padding:14px 16px">
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation">${rows.map(row).join('')}</table>
      ${amount ? `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-top:8px;border-top:1px solid #e2e8f0"><tr>
        <td style="padding-top:10px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;font-weight:700">${esc(amount.label)}</td>
        <td align="right" style="padding-top:10px;font-size:26px;font-weight:800;color:${amount.color || '#111'}">${money(amount.cents)}</td></tr></table>` : ''}
    </td></tr></table></td></tr>
  ${secs.map((s) => `<tr><td style="padding:16px 24px 4px"><h2 style="margin:0 0 8px;font-size:15px;text-transform:uppercase;letter-spacing:.05em;color:#111">${esc(s.title)}</h2>${s.html}</td></tr>`).join('')}
  <tr><td style="padding:12px 24px 22px">
    ${button(boardUrl, 'View the board', dark, darkInk)}
    <p style="margin:14px 0 0;font-size:13px;line-height:1.5;color:#6b7280">${esc(note)}</p></td></tr>
  <tr><td style="padding:14px 24px;color:#9ca3af;font-size:12px;line-height:1.5;border-top:1px solid #eee">Sent by ${esc(tenant.name)} via TeamPoolHub because you entered ${esc(contest.title)}. This is a one-time notice about your entry, not a mailing list.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `Hi ${first},`, ...paragraphs,
    [...rows.map(([k, , t]) => `${k}: ${t}`), amount ? `${amount.label}: ${money(amount.cents)}` : ''].filter(Boolean).join('\n'),
    ...secs.map((s) => `${s.title.toUpperCase()}\n${s.text}`),
    `View the board: ${boardUrl}`, note,
    `— ${tenant.name}\nSent via TeamPoolHub because you entered ${contest.title}.`,
  ].join('\n\n');
  return { html, text };
}

const chips = (list, label, state) => list.map((i) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:4px 10px;border-radius:8px;background:#111;color:#fff;font-weight:700;font-size:14px;border:2px solid ${CHIP[state] || CHIP.unpaid}">${esc(label(i))}</span>`).join('');
const itemsRow = (e, list, state) => [e.isSq ? (list.length > 1 ? 'Squares' : 'Square') : (list.length > 1 ? 'Entries' : 'Entry'),
  e.isSq ? chips(list, e.label, state) : esc(list.map(e.label).join(', ')), list.map(e.label).join(', ')];
const refRow = (order) => ['Reference', `<span style="font-family:Menlo,Consolas,monospace">${esc(order.reference)}</span>`, order.reference];
const poolRow = (contest) => ['Pool', esc(contest.title), contest.title];
const sum = (list) => list.reduce((a, i) => a + i.amount_cents, 0);

/** Sent right after someone reserves. `items` are the entry's active squares/entries. */
export function buildReceipt({ tenant, contest, order, items }) {
  const e = entry(tenant, contest, order, items);
  const due = sum(items);
  const subject = `Your ${contest.title} reservation — ${order.reference}`;
  const out = layout({
    tenant, contest, subject, first: e.first, badge: 'Reservation received', tone: 'brand',
    preheader: `${items.map(e.label).join(', ')} reserved · ${money(due)} due`,
    title: `You're in! Your ${e.noun} ${e.is} reserved`,
    paragraphs: [`Thanks for supporting ${tenant.name}. Your ${e.noun} in ${contest.title} ${e.is} reserved but not marked paid yet — an organizer will confirm once your payment is received.`],
    rows: [poolRow(contest), itemsRow(e, items, 'unpaid'), refRow(order)],
    amount: { label: 'Amount due', cents: due },
    sections: due ? [(button) => ({ title: 'How to pay', ...payment(contest, order, due, button) })] : [],
    note: 'Questions? Just reply to this email.',
  });
  return { subject, ...out };
}

/** "Please pay" reminder. `items` are the entry's unpaid squares/entries. */
export function buildReminder({ tenant, contest, order, items, kind, releaseLabel = null }) {
  const e = entry(tenant, contest, order, items);
  const final = kind === 'final';
  const due = sum(items);
  const labels = items.map(e.label);
  const subject = final
    ? `Final notice: ${money(due)} due to keep your ${e.noun} in ${contest.title}`
    : `Reminder: payment for your ${e.noun} in ${contest.title} (${money(due)})`;
  const out = layout({
    tenant, contest, subject, first: e.first, badge: final ? 'Final notice' : 'Payment reminder', tone: final ? 'danger' : 'brand',
    preheader: final ? `Final notice — ${money(due)} due for ${labels.join(', ')}` : `${money(due)} still due for ${labels.join(', ')}`,
    title: final ? (releaseLabel ? `Pay by ${releaseLabel} to keep your ${e.noun}` : `Pay now to keep your ${e.noun}`) : `Your ${e.noun} ${e.is} waiting on payment`,
    paragraphs: [final
      ? `This is a final reminder that we still haven't received payment for your ${e.noun} in ${contest.title}. If payment isn't received${releaseLabel ? ` by ${releaseLabel}` : ' soon'}, your ${e.noun} will be released so someone else can claim ${e.them}.`
      : `Just a friendly reminder that your ${e.noun} in ${contest.title} ${e.is} reserved, but we haven't received your payment yet.`],
    rows: [poolRow(contest), itemsRow(e, items, 'unpaid'), refRow(order), ...(final && releaseLabel ? [['Pay by', `<span style="color:#DC2626">${esc(releaseLabel)}</span>`, releaseLabel]] : [])],
    amount: { label: 'Amount due', cents: due, color: final ? '#DC2626' : null },
    sections: [(button) => ({ title: 'How to pay', ...payment(contest, order, due, button) })],
    note: `Already paid? Just reply to this email and let us know — we'll mark it right away. Thanks for supporting ${tenant.name}!`,
  });
  return { subject, ...out, dueCents: due, labels };
}

/**
 * Admin changed payment status or released squares. Each list holds the items that changed;
 * `owed` is everything on the entry still unpaid afterwards. Returns null if nothing changed.
 */
export function buildStatusUpdate({ tenant, contest, order, paid = [], unpaid = [], released = [], owed = [], reason = '' }) {
  const kinds = [paid.length && 'paid', unpaid.length && 'unpaid', released.length && 'released'].filter(Boolean);
  if (!kinds.length) return null;
  const all = [...paid, ...unpaid, ...released];
  const e = entry(tenant, contest, order, all);
  const n = (list) => entry(tenant, contest, order, list);
  const due = sum(owed);
  const releasedPaid = released.filter((i) => i.was === 'paid');
  const paras = [];
  const rows = [poolRow(contest)];
  if (paid.length) {
    paras.push(`We've received your payment and marked your ${n(paid).noun} ${paid.map(e.label).join(', ')} in ${contest.title} as paid. Thank you!`);
    rows.push(['Paid', e.isSq ? chips(paid, e.label, 'paid') : esc(paid.map(e.label).join(', ')), paid.map(e.label).join(', ')]);
  }
  if (unpaid.length) {
    paras.push(`An organizer updated your ${n(unpaid).noun} ${unpaid.map(e.label).join(', ')} to unpaid. If you've already paid, just reply to this email and we'll sort it out.`);
    rows.push([`Now unpaid`, e.isSq ? chips(unpaid, e.label, 'unpaid') : esc(unpaid.map(e.label).join(', ')), unpaid.map(e.label).join(', ')]);
  }
  if (released.length) {
    paras.push(releasedPaid.length
      ? `Your ${n(released).noun} ${released.map(e.label).join(', ')} in ${contest.title} ${n(released).have} been released. An organizer will be in touch about your payment.`
      : `Because payment wasn't received, your ${n(released).noun} ${released.map(e.label).join(', ')} in ${contest.title} ${n(released).have} been released and ${n(released).is} available to others again.`);
    rows.push(['Released', e.isSq ? chips(released, e.label, 'released') : esc(released.map(e.label).join(', ')), released.map(e.label).join(', ')]);
    if (reason) rows.push(['Reason', esc(reason), reason]);
  }
  rows.push(refRow(order));
  if (owed.length && !unpaid.length) paras.push(`You still have ${money(due)} unpaid for ${owed.map(e.label).join(', ')}.`);
  const only = kinds.length === 1 ? kinds[0] : 'mixed';
  const spec = {
    paid: { badge: 'Payment received', tone: 'ok', title: `Payment received — thank you!`, subject: `Payment received for your ${contest.title} ${n(paid).noun}` },
    unpaid: { badge: 'Payment update', tone: 'warn', title: `Your ${n(unpaid).noun} ${n(unpaid).is} now marked unpaid`, subject: `Payment update for your ${contest.title} ${n(unpaid).noun}` },
    released: { badge: 'Released', tone: 'danger', title: `Your ${n(released).noun} ${n(released).have} been released`, subject: `Your ${contest.title} ${n(released).noun} ${n(released).have} been released` },
    mixed: { badge: 'Entry updated', tone: 'brand', title: 'Your entry was updated', subject: `Update on your ${contest.title} entry` },
  }[only];
  const out = layout({
    tenant, contest, subject: spec.subject, first: e.first, badge: spec.badge, tone: spec.tone, title: spec.title,
    preheader: paras[0], paragraphs: paras, rows,
    amount: owed.length ? { label: 'Still due', cents: due } : paid.length ? { label: 'Amount paid', cents: sum(paid), color: '#16A34A' } : null,
    sections: owed.length ? [(button) => ({ title: 'How to pay', ...payment(contest, order, due, button) })] : [],
    note: only === 'paid' && !owed.length ? `You're all set — good luck! Questions? Just reply to this email.` : 'Questions or think this is a mistake? Just reply to this email.',
  });
  const kind = { paid: 'payment_confirmed', unpaid: 'payment_unpaid', released: 'released', mixed: 'entry_update' }[only];
  return { subject: spec.subject, kind, ...out };
}
