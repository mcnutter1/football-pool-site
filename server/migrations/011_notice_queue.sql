-- Entrant status emails wait briefly so quick admin corrections don't send anything.
CREATE TABLE notice_queue (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  contest_id INTEGER NOT NULL,
  tenant_id INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  reason TEXT,
  actor TEXT,
  due_at TEXT NOT NULL
);
CREATE INDEX notice_queue_due ON notice_queue(due_at);
