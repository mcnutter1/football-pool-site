// Database backups to Amazon S3: consistent snapshot (VACUUM INTO) → integrity check → gzip → upload.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import { sendMail } from './mailer.js';
import { onSettingsChange } from './settings.js';
import { conflict, HttpError, nowIso } from './util.js';

let client = null;
onSettingsChange(() => { client = null; });
export async function s3() {
  if (!config.s3?.enabled) throw conflict('S3 backups are not configured — add a region and bucket first.');
  if (!client) {
    const { S3Client } = await import('@aws-sdk/client-s3');
    client = new S3Client({ region: config.s3.region, ...(config.s3.credentials ? { credentials: config.s3.credentials } : {}) });
  }
  return client;
}

const prefix = () => { const p = config.s3.prefix || ''; return p && !p.endsWith('/') ? `${p}/` : p; };

/** Writes and deletes a tiny object to prove the bucket + credentials work. */
export async function testS3() {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const key = `${prefix()}healthcheck.txt`;
  await (await s3()).send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: key, Body: `TeamPoolHub backup check ${nowIso()}\n`, ContentType: 'text/plain', ServerSideEncryption: 'AES256' }));
  return { key };
}

let running = false;
export async function runBackup(db, { trigger = 'manual', actor = null } = {}) {
  if (running) throw conflict('A backup is already running');
  await s3();
  running = true;
  const { id } = db.run('INSERT INTO backups(trigger, status, started_at, actor) VALUES (?, ?, ?, ?)', trigger, 'running', nowIso(), actor);
  const dir = path.join(config.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const snap = path.join(dir, `s3-${stamp}.db`);
  try {
    db.raw.prepare('VACUUM INTO ?').run(snap);
    const check = new DatabaseSync(snap, { readOnly: true });
    const ok = check.prepare('PRAGMA integrity_check').get()?.integrity_check;
    check.close();
    if (ok !== 'ok') throw new Error(`Snapshot failed integrity check: ${ok}`);
    const gz = zlib.gzipSync(fs.readFileSync(snap), { level: 9 });
    const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
    const d = new Date();
    const key = `${prefix()}db/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/teampoolhub-${stamp}.db.gz`;
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    await (await s3()).send(new PutObjectCommand({
      Bucket: config.s3.bucket, Key: key, Body: gz, ContentType: 'application/gzip', ServerSideEncryption: 'AES256',
      ChecksumAlgorithm: 'SHA256', Metadata: { sha256, trigger, 'source-host': config.baseDomain },
    }));
    db.run("UPDATE backups SET status = 'ok', finished_at = ?, s3_key = ?, bytes = ?, sha256 = ? WHERE id = ?", nowIso(), key, gz.length, sha256, id);
    return db.get('SELECT * FROM backups WHERE id = ?', id);
  } catch (err) {
    const msg = String(err?.message || err).slice(0, 500);
    db.run("UPDATE backups SET status = 'failed', finished_at = ?, error = ? WHERE id = ?", nowIso(), msg, id);
    if (trigger === 'scheduled') alertAdmins(db, msg);
    throw new HttpError(502, `Backup failed: ${msg}`);
  } finally {
    fs.rmSync(snap, { force: true });
    running = false;
  }
}

function alertAdmins(db, msg) {
  const to = new Set([...db.all('SELECT email FROM users WHERE is_platform_admin = 1 AND disabled_at IS NULL').map((u) => u.email), ...config.platformAdmins]);
  for (const email of to) {
    sendMail(db, { to: email, subject: '[TeamPoolHub] Scheduled S3 backup FAILED', text: `The daily database backup to S3 failed:\n\n${msg}\n\nCheck Platform admin → Settings → Backups: ${config.scheme}://${config.baseDomain}/platform#settings` }).catch(() => {});
  }
}

export async function downloadBackup(db, id) {
  const b = db.get("SELECT * FROM backups WHERE id = ? AND status = 'ok'", id);
  if (!b) return null;
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const r = await (await s3()).send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: b.s3_key }));
  return { backup: b, stream: r.Body };
}

/** Runs once a day at the configured UTC hour when daily backups are on. */
export function startBackupScheduler(db) {
  const tick = () => {
    const s = config.s3;
    if (!s?.enabled || !s.schedule_enabled || running) return;
    if (new Date().getUTCHours() !== s.schedule_hour) return;
    const recent = db.get("SELECT 1 FROM backups WHERE trigger = 'scheduled' AND (status = 'ok' AND started_at > ? OR started_at > ?)",
      new Date(Date.now() - 20 * 3600e3).toISOString(), new Date(Date.now() - 50 * 60e3).toISOString());
    if (recent) return;
    runBackup(db, { trigger: 'scheduled', actor: 'system' }).then((b) => console.log(`[backup] uploaded ${b.s3_key} (${b.bytes} bytes)`)).catch((err) => console.error('[backup]', err.message));
  };
  setInterval(tick, 5 * 60e3).unref();
  setTimeout(tick, 30e3).unref();
}
