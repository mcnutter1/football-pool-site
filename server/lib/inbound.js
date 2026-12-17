// Inbound email: SES receipt rule → SNS topic → HTTPS POST here. Messages are verified, stored in the platform inbox,
// and platform admins are notified by email.
import crypto from 'node:crypto';
import { simpleParser } from 'mailparser';
import { apexUrl, config } from '../config.js';
import { sendMail } from './mailer.js';
import { handleSesEvent } from './emailtrack.js';
import { nowIso } from './util.js';

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const certCache = new Map();

const FIELDS = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
  UnsubscribeConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
};

function awsUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && SNS_HOST.test(url.hostname) ? url : null;
  } catch { return null; }
}

async function signingCert(u) {
  const url = awsUrl(u);
  if (!url || !url.pathname.endsWith('.pem')) throw new Error('Untrusted signing certificate URL');
  if (!certCache.has(url.href)) {
    const res = await fetch(url.href);
    if (!res.ok) throw new Error(`Could not fetch signing certificate (${res.status})`);
    certCache.set(url.href, await res.text());
  }
  return certCache.get(url.href);
}

/** Verifies an SNS message signature (SignatureVersion 1 or 2). */
export async function verifySns(msg) {
  const fields = FIELDS[msg?.Type];
  if (!fields || !msg.Signature || !msg.SigningCertURL) return false;
  const str = fields.filter((k) => msg[k] !== undefined).map((k) => `${k}\n${msg[k]}\n`).join('');
  const algo = msg.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1';
  const cert = await signingCert(msg.SigningCertURL);
  return crypto.createVerify(algo).update(str, 'utf8').verify(cert, msg.Signature, 'base64');
}

const allowedTopic = (arn) => config.inboundTopicArns.includes(arn);

let verifier = verifySns;
/** Tests replace signature verification. */
export function setSnsVerifier(fn) { verifier = fn; }

/** Handles one SNS POST body. Returns an HTTP status. */
export async function handleSnsPost(db, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return 400; }
  if (!allowedTopic(msg.TopicArn)) {
    console.warn('[inbound] rejected message from unlisted topic', String(msg.TopicArn || '').slice(0, 200));
    return 403;
  }
  if (!(await verifier(msg).catch(() => false))) return 403;
  if (msg.Type === 'SubscriptionConfirmation') {
    const url = awsUrl(msg.SubscribeURL);
    if (!url) return 400;
    const res = await fetch(url.href);
    console.log('[inbound] SNS subscription confirmed', res.status);
    return 200;
  }
  if (msg.Type !== 'Notification') return 200;
  let ses;
  try { ses = JSON.parse(msg.Message); } catch { return 400; }
  if (handleSesEvent(db, ses)) return 200;
  if (ses.notificationType !== 'Received') return 200;
  await storeInbound(db, ses);
  return 200;
}

/** Parses the raw MIME from an SES "Received" notification and stores it. */
export async function storeInbound(db, ses) {
  const encoding = ses.receipt?.action?.encoding;
  const rawMime = ses.content ? (encoding === 'BASE64' ? Buffer.from(ses.content, 'base64') : ses.content) : null;
  const parsed = rawMime ? await simpleParser(rawMime, { skipImageLinks: true }) : null;
  const from = parsed?.from?.value?.[0] || {};
  const messageId = ses.mail?.messageId || parsed?.messageId || null;
  if (messageId && db.get('SELECT 1 FROM inbound_emails WHERE message_id = ?', messageId)) return null;
  const row = {
    message_id: messageId,
    to_addr: (ses.receipt?.recipients || ses.mail?.destination || []).join(', ').slice(0, 500),
    from_addr: String(from.address || ses.mail?.source || '').slice(0, 320),
    from_name: String(from.name || '').slice(0, 200),
    subject: String(parsed?.subject || ses.mail?.commonHeaders?.subject || '(no subject)').slice(0, 500),
    body_text: String(parsed?.text || '').slice(0, 200_000),
    body_html: String(parsed?.html || '').slice(0, 500_000),
    spam: ses.receipt?.spamVerdict?.status || null,
    virus: ses.receipt?.virusVerdict?.status || null,
  };
  const { id } = db.run(`INSERT INTO inbound_emails(message_id, to_addr, from_addr, from_name, subject, body_text, body_html, spam, virus, received_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, row.message_id, row.to_addr, row.from_addr, row.from_name, row.subject, row.body_text, row.body_html, row.spam, row.virus, nowIso());
  await notifyAdmins(db, { id, ...row });
  return id;
}

async function notifyAdmins(db, m) {
  const ownDomain = `@${config.baseDomain}`;
  // Never forward our own outgoing mail back to ourselves (prevents loops with bounces/auto-replies).
  if (m.from_addr.toLowerCase().endsWith(ownDomain)) return;
  const admins = db.all('SELECT email FROM users WHERE disabled_at IS NULL AND (is_platform_admin = 1)').map((u) => u.email.toLowerCase());
  const to = new Set([...admins, ...config.platformAdmins]);
  const flags = [m.spam === 'FAIL' ? '⚠ flagged as spam' : '', m.virus === 'FAIL' ? '⚠ virus detected' : ''].filter(Boolean).join(' · ');
  const snippet = (m.body_text || '').replace(/\s+\n/g, '\n').trim().slice(0, 1200);
  for (const addr of to) {
    await sendMail(db, {
      to: addr,
      subject: `[TeamPoolHub inbox] ${m.subject}`,
      text: `New message to ${m.to_addr}${flags ? ` (${flags})` : ''}\n\nFrom: ${m.from_name ? `${m.from_name} <${m.from_addr}>` : m.from_addr}\nSubject: ${m.subject}\n\n${snippet}${snippet.length >= 1200 ? '…' : ''}\n\nRead and reply in the platform inbox: ${apexUrl('/platform#inbox')}`,
      heading: 'TeamPoolHub inbox',
    });
  }
}
