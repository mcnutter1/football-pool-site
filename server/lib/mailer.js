import { config } from '../config.js';
import { onSettingsChange } from './settings.js';
import { nowIso } from './util.js';
import { newToken, prepareTracked } from './emailtrack.js';

let client = null;
onSettingsChange(() => { client = null; });
async function sesClient() {
  if (!client) {
    const { SESv2Client } = await import('@aws-sdk/client-sesv2');
    client = new SESv2Client({ region: config.ses.region, ...(config.ses.credentials ? { credentials: config.ses.credentials } : {}) });
  }
  return client;
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const readableOn = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#fff';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#111' : '#fff';
};
const BUTTON = '{button}';

/** "Team name via TeamPoolHub <no-reply@…>" — a person-like sender reads as a transactional message, not a newsletter. */
export function fromAs(name) {
  const addr = (config.ses.from.match(/<([^>]+)>/)?.[1] || config.ses.from || '').trim();
  const clean = String(name || '').replace(/["<>\r\n]/g, '').trim().slice(0, 60);
  return addr && clean ? `"${clean} via TeamPoolHub" <${addr}>` : null;
}

/** Plain-text body for the text/plain part: the {button} placeholder becomes "Label: url". */
export const textWithButton = (text, button) => (button ? text.replace(BUTTON, `${button.label}:\n${button.url}`) : text.replace(BUTTON, ''));

/** Simple, light layout (heavy banners push mail into Gmail's Promotions tab). A {button} paragraph renders as a CTA. */
export function toHtml(text, { brand = '#E11D2E', heading = 'TeamPoolHub', button = null } = {}) {
  const link = (s) => s.replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="color:${brand};word-break:break-all">$1</a>`);
  const paras = String(text).trim().split(/\n{2,}/).map((p) => {
    if (p.trim() === BUTTON) {
      if (!button) return '';
      return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 22px"><tr><td style="border-radius:8px;background:${brand}">
<a href="${escapeHtml(button.url)}" style="display:inline-block;padding:13px 24px;font-size:16px;font-weight:700;color:${readableOn(brand)};text-decoration:none;border-radius:8px">${escapeHtml(button.label)}</a></td></tr></table>`;
    }
    return `<p style="margin:0 0 16px">${link(escapeHtml(p)).replace(/\n/g, '<br>')}</p>`;
  }).join('\n');
  const fallback = button ? `<p style="margin:8px 0 0;font-size:12px;color:#6b7280">Button not working? Paste this into your browser:<br><a href="${escapeHtml(button.url)}" style="color:#6b7280;word-break:break-all">${escapeHtml(button.url)}</a></p>` : '';
  return `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr><td align="center" style="padding:24px 12px">
<table width="560" cellpadding="0" cellspacing="0" role="presentation" style="max-width:560px;width:100%;background:#fff;border-radius:12px;border-top:4px solid ${brand}">
<tr><td style="padding:20px 28px 4px;color:#111;font-size:17px;font-weight:700">${escapeHtml(heading)}</td></tr>
<tr><td style="padding:12px 28px 20px;color:#1f2937;font-size:15px;line-height:1.6">${paras}${fallback}</td></tr>
<tr><td style="padding:14px 28px;color:#9ca3af;font-size:12px;border-top:1px solid #f0f0f0">Sent for ${escapeHtml(heading)} by TeamPoolHub</td></tr>
</table></td></tr></table></body></html>`;
}

/** rob+winner@x.com and Rob@X.com both count as rob@x.com, so one inbox can play several entrants. */
export const baseAddress = (email) => {
  const [local = '', domain = ''] = String(email || '').trim().toLowerCase().split('@');
  return `${local.split('+')[0]}@${domain}`;
};

/** Sandbox mail is only delivered to accounts a platform admin opted in; everything else is captured. */
export function sandboxDeliverable(db, to) {
  const want = baseAddress(to);
  return db.all('SELECT email FROM users WHERE sandbox_mail = 1 AND disabled_at IS NULL').some((u) => baseAddress(u.email) === want);
}

/**
 * Sends email via AWS SES when configured; otherwise records it in the outbox and logs it.
 * Never throws — email failures must not break the user flow.
 */
export async function sendMail(db, {
  to, subject, text, html = null, brand, heading, from = null, replyTo = null, inboundId = null, sentBy = null,
  tenantId = null, contestId = null, orderId = null, kind = null, track = false, button = null,
}) {
  const body = html || toHtml(text, { brand, heading, button });
  text = textWithButton(text, button);
  const replies = [].concat(replyTo || []).filter(Boolean);
  const token = track ? newToken() : null;
  const tracked = token ? prepareTracked(body, token) : { html: body, links: [] };
  const { id } = db.run(`INSERT INTO email_outbox(to_email, subject, body_text, body_html, from_email, reply_to, inbound_id, sent_by, tenant_id, contest_id, order_id, kind, token, links)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, to, subject, text, body, from || config.ses.from || null, replies.join(', ') || null, inboundId, sentBy, tenantId, contestId, orderId, kind, token,
  tracked.links.length ? JSON.stringify(tracked.links) : null);
  if (config.sandbox.enabled && !sandboxDeliverable(db, to)) {
    // Sandbox mail is captured for review in the sandbox console unless the recipient opted in.
    db.run("UPDATE email_outbox SET status='logged' WHERE id=?", id);
    return { sent: false, captured: true, id };
  }
  if (!config.ses.enabled) {
    db.run("UPDATE email_outbox SET status='logged' WHERE id=?", id);
    if (!config.isTest) console.log(`[mail:logged] to=${to} subject="${subject}"\n${text}\n`);
    return { sent: false, id };
  }
  try {
    const { SendEmailCommand } = await import('@aws-sdk/client-sesv2');
    const c = await sesClient();
    const out = await c.send(new SendEmailCommand({
      FromEmailAddress: from || config.ses.from,
      Destination: { ToAddresses: [to] },
      ...(replies.length ? { ReplyToAddresses: replies } : {}),
      ...(config.ses.configurationSet ? { ConfigurationSetName: config.ses.configurationSet } : {}),
      Content: {
        Simple: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: tracked.html, Charset: 'UTF-8' } },
          // A unique ref stops Gmail from collapsing similar notices into one thread.
          Headers: [{ Name: 'X-Entity-Ref-ID', Value: token || `tph-${id}` }],
        },
      },
    }));
    db.run("UPDATE email_outbox SET status='sent', sent_at=?, message_id=? WHERE id=?", nowIso(), out?.MessageId || null, id);
    return { sent: true, id };
  } catch (err) {
    db.run("UPDATE email_outbox SET status='failed', error=? WHERE id=?", String(err.message).slice(0, 500), id);
    console.error('[mail] send failed', err.message);
    return { sent: false, error: err.message, id };
  }
}
