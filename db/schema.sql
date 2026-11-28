-- Catalog, search data, part requests and orders for the parts store.
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS part_requests;
DROP TABLE IF EXISTS search_log;
DROP TABLE IF EXISTS products_fts;
DROP TABLE IF EXISTS products;

CREATE TABLE products (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  sku           TEXT NOT NULL UNIQUE,
  slug          TEXT NOT NULL UNIQUE,
  department    TEXT NOT NULL,            -- hvac | appliance | auto | water
  category      TEXT NOT NULL,            -- e.g. "Condenser fan motor"
  name          TEXT NOT NULL,
  brand         TEXT,
  mpn           TEXT,                     -- manufacturer part number
  replaces      TEXT,                     -- comma-separated OEM numbers it replaces
  fits          TEXT,                     -- models / vehicles it fits
  specs         TEXT NOT NULL DEFAULT '{}', -- JSON: {"HP":"1/4","Voltage":"208-230V"}
  description   TEXT,
  oem           INTEGER NOT NULL DEFAULT 0, -- 1 = genuine OEM, 0 = compatible
  price_cents   INTEGER NOT NULL,
  stock_status  TEXT NOT NULL DEFAULT 'in_stock', -- in_stock | backorder | out_of_stock
  ship_days     TEXT NOT NULL DEFAULT '1-3',
  supplier      TEXT,                     -- which dropship supplier fulfils it
  supplier_sku  TEXT,
  image_url     TEXT,
  is_sample     INTEGER NOT NULL DEFAULT 1, -- 1 = demo data, replace with supplier feed
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_products_dept ON products(department, category);

-- Full-text search over everything a customer might type.
CREATE VIRTUAL TABLE products_fts USING fts5(
  sku, name, brand, mpn, replaces, fits, category, specs_text,
  content='', tokenize='unicode61 remove_diacritics 2'
);

-- Every search, including ones with no results (= parts to add next).
CREATE TABLE search_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  query       TEXT NOT NULL,
  mode        TEXT,
  results     INTEGER NOT NULL,
  department  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_search_created ON search_log(created_at);

-- "Can't find your part?" requests.
CREATE TABLE part_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  part_number TEXT NOT NULL,
  details     TEXT,
  email       TEXT NOT NULL,
  customer_type TEXT,
  province    TEXT,
  status      TEXT NOT NULL DEFAULT 'new',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE orders (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  stripe_session_id TEXT UNIQUE,
  status            TEXT NOT NULL DEFAULT 'pending', -- pending | paid | ordered_from_supplier | shipped | cancelled
  email             TEXT,
  customer_name     TEXT,
  customer_type     TEXT,                 -- diy | contractor
  province          TEXT,
  city              TEXT,
  subtotal_cents    INTEGER NOT NULL,
  shipping_cents    INTEGER NOT NULL DEFAULT 0,
  tax_cents         INTEGER NOT NULL DEFAULT 0,
  total_cents       INTEGER,
  marketing_ok      INTEGER NOT NULL DEFAULT 0,
  tracking          TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at           TEXT
);

CREATE TABLE order_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER NOT NULL REFERENCES orders(id),
  product_id   INTEGER NOT NULL REFERENCES products(id),
  sku          TEXT NOT NULL,
  name         TEXT NOT NULL,
  qty          INTEGER NOT NULL,
  price_cents  INTEGER NOT NULL,
  supplier     TEXT
);
