-- One private link per supplier purchase order: the supplier confirms the order and enters tracking
-- without an account. Only a hash of the link's token is stored.
CREATE TABLE po_links (
  token_hash    TEXT PRIMARY KEY,
  order_id      INTEGER NOT NULL REFERENCES orders(id),
  supplier_id   INTEGER NOT NULL REFERENCES suppliers(id),
  supplier      TEXT NOT NULL,
  confirmed_at  TEXT,
  problem       TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, supplier_id)
);
