-- Supplier replies read automatically (emails to orders@ are handed to the store by Cloudflare Email Routing).
CREATE TABLE shipments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    INTEGER NOT NULL REFERENCES orders(id),
  supplier    TEXT,
  carrier     TEXT NOT NULL,
  tracking    TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'email',  -- 'email' (read from supplier reply) or 'admin'
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, tracking)
);
CREATE TABLE inbound_emails (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  from_email  TEXT,
  subject     TEXT,
  order_id    INTEGER,
  supplier    TEXT,
  carrier     TEXT,
  tracking    TEXT,
  result      TEXT NOT NULL,   -- 'shipped' (tracking applied), 'needs_you' (forwarded, no action taken)
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX inbound_emails_created ON inbound_emails(created_at);
