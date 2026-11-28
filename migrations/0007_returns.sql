-- Suppliers (contacts used for automatic return requests), returns, photos and supplier RMAs.
CREATE TABLE suppliers (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT NOT NULL UNIQUE,   -- must match products.supplier exactly
  returns_email      TEXT,                   -- where return/RMA requests go
  orders_email       TEXT,
  phone              TEXT,
  account_number     TEXT,                   -- your dealer account number with them
  return_window_days INTEGER NOT NULL DEFAULT 30,
  auto_rma           INTEGER NOT NULL DEFAULT 1, -- 1 = email them automatically for damaged/defective/wrong parts
  notes              TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE orders ADD COLUMN payment_intent TEXT;
ALTER TABLE orders ADD COLUMN refunded_cents INTEGER NOT NULL DEFAULT 0;

CREATE TABLE returns (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        INTEGER NOT NULL REFERENCES orders(id),
  customer_id     INTEGER REFERENCES customers(id),
  email           TEXT NOT NULL,
  reason          TEXT NOT NULL,             -- damaged | defective | wrong_part | changed_mind
  details         TEXT,
  wants           TEXT NOT NULL,             -- replacement | refund
  status          TEXT NOT NULL DEFAULT 'requested', -- requested | sent_to_supplier | approved | replaced | refunded | denied
  resolution_note TEXT,
  refund_cents    INTEGER NOT NULL DEFAULT 0,
  stripe_refund_id TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT
);
CREATE INDEX idx_returns_order ON returns(order_id);

CREATE TABLE return_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id     INTEGER NOT NULL REFERENCES returns(id),
  order_item_id INTEGER NOT NULL REFERENCES order_items(id),
  sku           TEXT NOT NULL,
  name          TEXT NOT NULL,
  qty           INTEGER NOT NULL,
  price_cents   INTEGER NOT NULL,
  supplier      TEXT
);

CREATE TABLE return_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id  INTEGER NOT NULL REFERENCES returns(id),
  token      TEXT NOT NULL UNIQUE,           -- unguessable link token (for the supplier to view)
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  data       BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE supplier_rmas (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id    INTEGER NOT NULL REFERENCES returns(id),
  supplier     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'needs_contact', -- needs_contact | emailed | rma_received | credited | refused
  rma_number   TEXT,
  credit_cents INTEGER,
  outbox_id    INTEGER,
  emailed_at   TEXT,
  notes        TEXT,
  UNIQUE (return_id, supplier)
);
