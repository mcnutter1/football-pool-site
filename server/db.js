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
  db.migrate();
  return db;
}
