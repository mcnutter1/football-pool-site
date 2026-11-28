import { config } from '../config.js';
import { onSettingsChange } from './settings.js';
import { nowIso } from './util.js';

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

function toHtml(text, { brand = '#E11D2E', heading = 'TeamPoolHub' } = {}) {
  const body = escapeHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:' + brand + '">$1</a>')
    .replace(/\n/g, '<br>');
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#111;color:#fff;padding:18px 24px;font-size:18px;font-weight:700;border-bottom:4px solid ${brand}">${escapeHtml(heading)}</td></tr>
<tr><td style="padding:24px;color:#111;font-size:15px;line-height:1.55">${body}</td></tr>
<tr><td style="padding:14px 24px;color:#6b7280;font-size:12px;border-top:1px solid #eee">Sent by TeamPoolHub</td></tr>
</table></td></tr></table></body></html>`;
}

/**
 * Sends email via AWS SES when configured; otherwise records it in the outbox and logs it.
 * Never throws — email failures must not break the user flow.
 */
export async function sendMail(db, { to, subject, text, brand, heading, from = null, replyTo = null, inboundId = null, sentBy = null }) {
  const { id } = db.run('INSERT INTO email_outbox(to_email, subject, body_text, from_email, inbound_id, sent_by) VALUES (?,?,?,?,?,?)', to, subject, text, from, inboundId, sentBy);
  if (!config.ses.enabled) {
    db.run("UPDATE email_outbox SET status='logged' WHERE id=?", id);
    if (!config.isTest) console.log(`[mail:logged] to=${to} subject="${subject}"\n${text}\n`);
    return { sent: false };
  }
  try {
    const { SendEmailCommand } = await import('@aws-sdk/client-sesv2');
    const c = await sesClient();
    await c.send(new SendEmailCommand({
      FromEmailAddress: from || config.ses.from,
      Destination: { ToAddresses: [to] },
      ...(replyTo ? { ReplyToAddresses: [replyTo] } : {}),
      Content: {
        Simple: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: toHtml(text, { brand, heading }), Charset: 'UTF-8' } },
        },
      },
    }));
    db.run("UPDATE email_outbox SET status='sent', sent_at=? WHERE id=?", nowIso(), id);
    return { sent: true };
  } catch (err) {
    db.run("UPDATE email_outbox SET status='failed', error=? WHERE id=?", String(err.message).slice(0, 500), id);
    console.error('[mail] send failed', err.message);
    return { sent: false, error: err.message };
  }
}
