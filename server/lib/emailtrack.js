// Email delivery/open/click tracking. Opens come from our own pixel, clicks from our own redirect,
// and delivery/bounce/complaint from SES notifications via SNS. Automated "opens" are recorded but kept separate.
import crypto from 'node:crypto';
import { apexUrl, config } from '../config.js';
import { nowIso } from './util.js';

export const newToken = () => crypto.randomBytes(18).toString('base64url');

/** Rewrites links to our click redirect and appends the open pixel. Returns the tracked HTML and original links. */
export function prepareTracked(html, token) {
  const links = [];
  // Links whose visible text is itself a URL stay untouched: a mismatched href looks like phishing to spam filters.
  const tracked = html.replace(/<a\b([^>]*?)href="(https?:\/\/[^"]+)"([^>]*)>([\s\S]*?)<\/a>/g, (m, pre, url, post, inner) => {
    if (/^\s*(https?:\/\/|www\.)/i.test(inner.replace(/<[^>]+>/g, ''))) return m;
    links.push(url.replace(/&amp;/g, '&'));
    return `<a${pre}href="${apexUrl(`/e/c/${token}/${links.length - 1}`)}"${post}>${inner}</a>`;
  });
  const pixel = `<img src="${apexUrl(`/e/o/${token}.gif`)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0">`;
  return { html: /<\/body>/i.test(tracked) ? tracked.replace(/<\/body>/i, `${pixel}</body>`) : tracked + pixel, links };
}

const BOT_UA = /(bot|crawl|spider|scan|preview|python|curl|wget|go-http|java\/|okhttp|headless|phantom|barracuda|mimecast|proofpoint|symantec|forcepoint|trend ?micro|ironport|cisco|fortinet|sophos|zscaler|libwww|httpclient|axios|node-fetch|undici|safelinks|linkcheck|validator)/i;

/** Why an open/click looks automated, or null if it looks like a person. */
export function machineReason({ type, ua, ip, sentAt, at = Date.now() }) {
  const agent = String(ua || '').trim();
  if (!agent) return 'No browser identification — automated fetch';
  if (BOT_UA.test(agent)) return 'Security scanner or bot fetched the email';
  if (type === 'open' && (agent === 'Mozilla/5.0' || /^17\./.test(String(ip || '')))) return 'Apple Mail Privacy Protection preloads images whether or not the email is read';
  const secs = sentAt ? (at - new Date(sentAt).getTime()) / 1000 : Infinity;
  if (secs >= 0 && secs < (type === 'open' ? 10 : 20)) return `Happened ${Math.round(secs)}s after sending — typical of mail-server link/image scanning`;
  return null;
}

const viaNote = (ua) => (/GoogleImageProxy/i.test(ua || '') ? 'via Gmail image proxy' : /YahooMailProxy/i.test(ua || '') ? 'via Yahoo image proxy' : null);

function recent(db, outboxId, type, ip, ua) {
  return db.get(`SELECT 1 FROM email_events WHERE outbox_id = ? AND type = ? AND COALESCE(ip, '') = ? AND COALESCE(user_agent, '') = ?
    AND created_at > ?`, outboxId, type, ip || '', ua || '', new Date(Date.now() - 60_000).toISOString());
}

function addEvent(db, e) {
  db.run('INSERT INTO email_events(outbox_id, type, source, machine, reason, ip, user_agent, url, detail, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    e.outboxId, e.type, e.source, e.machine ? 1 : 0, e.reason || null, e.ip || null, e.ua ? String(e.ua).slice(0, 400) : null, e.url || null,
    e.detail ? JSON.stringify(e.detail).slice(0, 4000) : null, e.at || nowIso());
}

function markOpen(db, row, machine, at) {
  if (machine) db.run('UPDATE email_outbox SET auto_open_count = auto_open_count + 1 WHERE id = ?', row.id);
  else db.run('UPDATE email_outbox SET open_count = open_count + 1, opened_at = COALESCE(opened_at, ?) WHERE id = ?', at, row.id);
}

export function recordOpen(db, token, { ip, ua }) {
  const row = db.get('SELECT id, sent_at, created_at FROM email_outbox WHERE token = ?', token);
  if (!row || recent(db, row.id, 'open', ip, ua)) return;
  const reason = machineReason({ type: 'open', ua, ip, sentAt: row.sent_at || row.created_at });
  const at = nowIso();
  db.tx(() => {
    addEvent(db, { outboxId: row.id, type: 'open', source: 'pixel', machine: Boolean(reason), reason: reason || viaNote(ua), ip, ua, at });
    markOpen(db, row, Boolean(reason), at);
  });
}

/** A link was followed. Returns the destination, or null. Human confirmation arrives separately from the redirect page. */
export function recordClick(db, token, index, { ip, ua }) {
  const row = db.get('SELECT id, links, sent_at, created_at FROM email_outbox WHERE token = ?', token);
  let links = [];
  try { links = JSON.parse(row?.links || '[]'); } catch { /* ignore */ }
  const url = links[Number(index)];
  if (!row || !url) return null;
  if (!recent(db, row.id, 'click', ip, ua)) {
    const reason = machineReason({ type: 'click', ua, ip, sentAt: row.sent_at || row.created_at });
    addEvent(db, { outboxId: row.id, type: 'click', source: 'link', machine: true, reason: reason || 'Awaiting browser confirmation', ip, ua, url });
  }
  return url;
}

/** The redirect page's script ran in a real browser: count the click (and an open) as human. */
export function confirmClick(db, token, index, { ip, ua }) {
  const row = db.get('SELECT id, links, sent_at, created_at FROM email_outbox WHERE token = ?', token);
  let links = [];
  try { links = JSON.parse(row?.links || '[]'); } catch { /* ignore */ }
  const url = links[Number(index)];
  if (!row || !url || recent(db, row.id, 'click_confirmed', ip, ua)) return;
  const reason = BOT_UA.test(ua || '') ? 'Automated browser' : null;
  const at = nowIso();
  db.tx(() => {
    addEvent(db, { outboxId: row.id, type: 'click_confirmed', source: 'link', machine: Boolean(reason), reason, ip, ua, url, at });
    if (!reason) {
      db.run('UPDATE email_outbox SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?) WHERE id = ?', at, at, row.id);
      db.run("UPDATE email_events SET reason = 'Confirmed by browser' WHERE outbox_id = ? AND type = 'click' AND reason = 'Awaiting browser confirmation' AND url = ?", row.id, url);
    }
  });
}

/** SES notification (identity notifications or configuration-set event publishing). Returns true if handled. */
export function handleSesEvent(db, ses) {
  const type = ses.eventType || ses.notificationType;
  if (!['Delivery', 'Bounce', 'Complaint', 'DeliveryDelay', 'Reject', 'Open', 'Click'].includes(type)) return false;
  const row = ses.mail?.messageId ? db.get('SELECT id, sent_at, created_at FROM email_outbox WHERE message_id = ?', ses.mail.messageId) : null;
  if (!row) return true;
  const at = ses.delivery?.timestamp || ses.bounce?.timestamp || ses.complaint?.timestamp || ses.deliveryDelay?.timestamp || ses.open?.timestamp || ses.click?.timestamp || nowIso();
  db.tx(() => {
    if (type === 'Delivery') {
      db.run("UPDATE email_outbox SET delivery = COALESCE(CASE WHEN delivery IN ('bounced','complained') THEN delivery END, 'delivered'), delivered_at = COALESCE(delivered_at, ?) WHERE id = ?", at, row.id);
      addEvent(db, { outboxId: row.id, type: 'delivered', source: 'ses', at, detail: { smtp: ses.delivery?.smtpResponse, mta: ses.delivery?.reportingMTA } });
    } else if (type === 'Bounce') {
      const b = ses.bounce || {};
      db.run("UPDATE email_outbox SET delivery = 'bounced', bounce_type = ? WHERE id = ?", `${b.bounceType || ''}${b.bounceSubType ? ` / ${b.bounceSubType}` : ''}`, row.id);
      addEvent(db, { outboxId: row.id, type: 'bounced', source: 'ses', at, reason: b.bounceType === 'Permanent' ? 'Permanent — address does not accept mail' : 'Temporary — mailbox full or server busy',
        detail: { type: b.bounceType, subType: b.bounceSubType, recipients: (b.bouncedRecipients || []).map((x) => ({ email: x.emailAddress, status: x.status, diagnostic: x.diagnosticCode })) } });
    } else if (type === 'Complaint') {
      db.run("UPDATE email_outbox SET delivery = 'complained' WHERE id = ?", row.id);
      addEvent(db, { outboxId: row.id, type: 'complained', source: 'ses', at, reason: 'Recipient marked the email as spam', detail: { feedback: ses.complaint?.complaintFeedbackType } });
    } else if (type === 'DeliveryDelay') {
      db.run("UPDATE email_outbox SET delivery = COALESCE(delivery, 'delayed') WHERE id = ?", row.id);
      addEvent(db, { outboxId: row.id, type: 'delayed', source: 'ses', at, reason: ses.deliveryDelay?.delayType });
    } else if (type === 'Reject') {
      db.run("UPDATE email_outbox SET delivery = 'bounced', bounce_type = 'Rejected' WHERE id = ?", row.id);
      addEvent(db, { outboxId: row.id, type: 'bounced', source: 'ses', at, reason: ses.reject?.reason || 'Rejected by SES' });
    } else if (type === 'Open') {
      const reason = machineReason({ type: 'open', ua: ses.open?.userAgent, ip: ses.open?.ipAddress, sentAt: row.sent_at || row.created_at, at: new Date(at).getTime() });
      addEvent(db, { outboxId: row.id, type: 'open', source: 'ses', machine: Boolean(reason), reason: reason || viaNote(ses.open?.userAgent), ip: ses.open?.ipAddress, ua: ses.open?.userAgent, at });
      markOpen(db, row, Boolean(reason), at);
    } else if (type === 'Click') {
      const reason = machineReason({ type: 'click', ua: ses.click?.userAgent, ip: ses.click?.ipAddress, sentAt: row.sent_at || row.created_at, at: new Date(at).getTime() });
      addEvent(db, { outboxId: row.id, type: 'click', source: 'ses', machine: Boolean(reason), reason, ip: ses.click?.ipAddress, ua: ses.click?.userAgent, url: ses.click?.link, at });
    }
  });
  return true;
}

/** The email a "payment_reminder" audit entry sent (by recorded id, or matched by entry + time for older rows). Marks it used. */
export function reminderEmail(a, orderId, emails, used) {
  let d = {};
  try { d = JSON.parse(a.details || '{}'); } catch { /* ignore */ }
  const at = new Date(a.created_at).getTime();
  const e = emails.find((x) => !used.has(x.id) && (d.emailId ? x.id === d.emailId
    : x.orderId === orderId && String(x.kind || '').startsWith('reminder') && Math.abs(new Date(x.createdAt).getTime() - at) < 60_000));
  if (!e) return null;
  used.add(e.id);
  return e;
}

/** One headline status for an email row. */
export function emailStatus(e) {
  if (e.status === 'failed') return { key: 'failed', label: 'Failed to send' };
  if (e.status === 'logged') return { key: 'logged', label: config.sandbox.enabled ? 'Captured in sandbox (not sent)' : 'Logged only (email off)' };
  if (e.status === 'queued') return { key: 'queued', label: 'Sending…' };
  if (e.delivery === 'bounced') return { key: 'bounced', label: 'Bounced' };
  if (e.delivery === 'complained') return { key: 'complained', label: 'Marked as spam' };
  if (e.opened_at) return { key: 'opened', label: 'Opened' };
  if (e.auto_open_count) return { key: 'auto', label: 'Delivered · auto-scanned' };
  if (e.delivery === 'delivered') return { key: 'delivered', label: 'Delivered' };
  if (e.delivery === 'delayed') return { key: 'delayed', label: 'Delayed' };
  return { key: 'sent', label: 'Sent' };
}

const KIND_LABEL = {
  receipt: 'Entry receipt', reminder: 'Payment reminder', reminder_final: 'Final payment notice', admin_alert: 'New entry alert',
  payment_confirmed: 'Payment confirmation', payment_unpaid: 'Marked unpaid notice', released: 'Release notice', entry_update: 'Entry update',
};
export const kindLabel = (k) => KIND_LABEL[k] || 'Email';

/** Compact list item for history views. */
export function emailSummary(e) {
  return {
    id: e.id, to: e.to_email, subject: e.subject, kind: e.kind, kindLabel: kindLabel(e.kind), createdAt: e.created_at, sentAt: e.sent_at, sentBy: e.sent_by,
    orderId: e.order_id, contestId: e.contest_id, status: emailStatus(e), opens: e.open_count, autoOpens: e.auto_open_count, clicks: e.click_count,
    openedAt: e.opened_at, clickedAt: e.clicked_at, deliveredAt: e.delivered_at, bounceType: e.bounce_type,
  };
}
