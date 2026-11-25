// Consistent online backup using VACUUM INTO; keeps the newest N copies.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { openDb } from '../server/db.js';

const keep = Number(process.env.BACKUP_KEEP || 14);
const dir = process.env.BACKUP_DIR || path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(dir, `teampoolhub-${stamp}.db`);

const db = openDb();
db.raw.prepare('VACUUM INTO ?').run(out);
db.close();
fs.chmodSync(out, 0o600);

// Verify the backup opens and passes an integrity check.
const check = openDb(out);
const ok = check.get('PRAGMA integrity_check');
check.close();
if (ok?.integrity_check !== 'ok') {
  console.error('[backup] integrity check FAILED for', out);
  process.exit(1);
}

const files = fs.readdirSync(dir).filter((f) => /^teampoolhub-.*\.db$/.test(f)).sort();
for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, f));
console.log(`[backup] wrote ${out} (kept ${Math.min(files.length, keep)})`);
