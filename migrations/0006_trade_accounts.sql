-- Customer accounts (email login links), trade applications and trade pricing.
CREATE TABLE customers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT NOT NULL UNIQUE,     -- stored lower-case
  name            TEXT,
  company         TEXT,
  phone           TEXT,
  business_number TEXT,
  licence         TEXT,
  trade_type      TEXT,                     -- hvac | appliance | auto | other
  province        TEXT,
  trade_status    TEXT NOT NULL DEFAULT 'none', -- none | pending | approved | rejected
  trade_note      TEXT,                     -- reason shown to the customer if rejected
  applied_at      TEXT,
  decided_at      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at   TEXT
);

CREATE TABLE login_tokens (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash  TEXT NOT NULL UNIQUE,         -- SHA-256 of the link token; the token itself is never stored
  email       TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_login_tokens_email ON login_tokens(email, created_at);

CREATE TABLE sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_hash TEXT NOT NULL UNIQUE,        -- SHA-256 of the cookie value
  customer_id  INTEGER NOT NULL REFERENCES customers(id),
  expires_at   TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE products ADD COLUMN trade_price_cents INTEGER;
ALTER TABLE products ADD COLUMN trade_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN customer_id INTEGER REFERENCES customers(id);
ALTER TABLE orders ADD COLUMN is_trade INTEGER NOT NULL DEFAULT 0;
ALTER TABLE email_outbox ADD COLUMN customer_id INTEGER;
