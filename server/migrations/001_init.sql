-- TeamPoolHub initial schema. All timestamps are UTC ISO-8601 strings.

CREATE TABLE tenants (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  branding TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email_verified_at TEXT,
  is_platform_admin INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE memberships (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, tenant_id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_tokens (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email','reset_password','invite')),
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT,
  role TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE contests (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('squares','pickem')),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed','final','archived')),
  is_demo INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 0,
  finalized_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE games (
  id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL CHECK (provider IN ('espn','manual','sim')),
  league TEXT,
  event_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  start_time TEXT,
  venue TEXT NOT NULL DEFAULT '',
  broadcast TEXT NOT NULL DEFAULT '',
  home TEXT NOT NULL DEFAULT '{}',
  away TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'pre' CHECK (state IN ('pre','in','half','post','canceled')),
  period INTEGER NOT NULL DEFAULT 0,
  clock TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  home_score INTEGER NOT NULL DEFAULT 0,
  away_score INTEGER NOT NULL DEFAULT 0,
  home_lines TEXT NOT NULL DEFAULT '[]',
  away_lines TEXT NOT NULL DEFAULT '[]',
  sim TEXT,
  last_synced_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX games_contest ON games(contest_id, sort_order);
CREATE INDEX games_event ON games(provider, league, event_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  reference TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  player_name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('venmo','cash','other')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  idempotency_key TEXT,
  source TEXT NOT NULL DEFAULT 'public' CHECK (source IN ('public','admin','demo')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (contest_id, idempotency_key)
);
CREATE INDEX orders_contest ON orders(contest_id);

CREATE TABLE order_devices (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  PRIMARY KEY (order_id, device_id)
);
CREATE INDEX order_devices_device ON order_devices(device_id);

CREATE TABLE reservations (
  id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  square_idx INTEGER NOT NULL CHECK (square_idx BETWEEN 0 AND 99),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid')),
  paid_at TEXT,
  released_at TEXT,
  release_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((payment_status = 'paid' AND paid_at IS NOT NULL) OR (payment_status = 'unpaid' AND paid_at IS NULL))
);
CREATE UNIQUE INDEX one_active_reservation_per_square ON reservations(contest_id, square_idx) WHERE released_at IS NULL;
CREATE INDEX reservations_order ON reservations(order_id);

CREATE TABLE pickem_entries (
  id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  entry_name TEXT NOT NULL,
  tiebreaker INTEGER,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid')),
  paid_at TEXT,
  released_at TEXT,
  release_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((payment_status = 'paid' AND paid_at IS NOT NULL) OR (payment_status = 'unpaid' AND paid_at IS NULL))
);
CREATE INDEX pickem_entries_contest ON pickem_entries(contest_id);

CREATE TABLE pickem_picks (
  entry_id INTEGER NOT NULL REFERENCES pickem_entries(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  pick TEXT NOT NULL CHECK (pick IN ('home','away')),
  confidence INTEGER,
  PRIMARY KEY (entry_id, game_id)
);

CREATE TABLE results (
  id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  label TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  amount_cents INTEGER NOT NULL DEFAULT 0,
  winner_order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  winner_name TEXT,
  paid_out_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (contest_id, period_key)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER,
  contest_id INTEGER,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX audit_contest ON audit_log(contest_id, id);
CREATE INDEX audit_tenant ON audit_log(tenant_id, id);

CREATE TABLE email_outbox (
  id INTEGER PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','logged')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);
