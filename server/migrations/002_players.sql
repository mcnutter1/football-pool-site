-- Team roster. Players are archived (never hard-deleted) and orders keep a name/number snapshot,
-- so historical results stay intact after a player is removed.
CREATE TABLE players (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL DEFAULT '',
  number TEXT NOT NULL DEFAULT '',
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX players_tenant ON players(tenant_id, archived_at);

ALTER TABLE orders ADD COLUMN player_id INTEGER REFERENCES players(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN player_number TEXT NOT NULL DEFAULT '';
