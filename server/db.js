import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

const MIGRATIONS_DIR = path.join(import.meta.dirname, 'migrations');

export class Db {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    this.cache = new Map();
    this.inTx = false;
  }

  stmt(sql) {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  get(sql, ...params) { return this.stmt(sql).get(...params); }
  all(sql, ...params) { return this.stmt(sql).all(...params); }
  run(sql, ...params) {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }
  exec(sql) { this.raw.exec(sql); }

  /** Synchronous transaction. BEGIN IMMEDIATE takes the write lock up front. */
  tx(fn, mode = 'IMMEDIATE') {
    if (this.inTx) return fn();
    this.raw.exec(`BEGIN ${mode}`);
    this.inTx = true;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (err) {
      try { this.raw.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    } finally {
      this.inTx = false;
    }
  }

  migrate() {
    this.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const done = new Set(this.all('SELECT version FROM schema_migrations').map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
      this.tx(() => {
        this.exec(sql);
        this.run('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)', f, new Date().toISOString());
      });
      if (!config.isTest) console.log(`[db] applied migration ${f}`);
    }
  }

  close() { this.raw.close(); }
}

export const isUniqueViolation = (err) => /UNIQUE constraint failed/i.test(err?.message || '');
export const isBusy = (err) => /database is locked|SQLITE_BUSY/i.test(err?.message || '');

export function openDb(file = path.join(config.dataDir, 'teampoolhub.db')) {
  const db = new Db(file);
  try {
    checkInstance(db);
    db.migrate();
    checkInstance(db, { mark: true });
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/**
 * Every DB is stamped 'core' or 'sandbox' on first open. A process refuses to open a DB of the other kind,
 * and a sandbox refuses to adopt an unstamped DB that already has data — so it can never touch the core DB.
 */
function checkInstance(db, { mark = false } = {}) {
  const want = config.sandbox.enabled ? 'sandbox' : 'core';
  const has = (t) => db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", t);
  const kind = has('instance_meta') ? db.get("SELECT value FROM instance_meta WHERE key = 'kind'")?.value : null;
  if (kind && kind !== want) throw new Error(`[db] refusing to open ${db.file}: it is a ${kind} database but this process is ${want}`);
  if (kind) return;
  if (want === 'sandbox' && has('users') && db.get('SELECT 1 FROM users UNION ALL SELECT 1 FROM tenants LIMIT 1')) {
    throw new Error(`[db] refusing to use ${db.file} as a sandbox: it already holds data and is not marked as a sandbox`);
  }
  if (mark) db.run("INSERT INTO instance_meta(key, value) VALUES ('kind', ?)", want);
}
