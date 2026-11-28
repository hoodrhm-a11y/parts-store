-- Supplier cost per product (for profit), cost captured on each order line,
-- and a search index that supports updates (the old one could only be appended to).
ALTER TABLE products ADD COLUMN cost_cents INTEGER;
ALTER TABLE products ADD COLUMN updated_at TEXT;
ALTER TABLE order_items ADD COLUMN cost_cents INTEGER;

DROP TABLE IF EXISTS products_fts;
CREATE VIRTUAL TABLE products_fts USING fts5(
  sku, name, brand, mpn, replaces, fits, category, specs_text,
  tokenize='unicode61 remove_diacritics 2'
);
-- Basic fill; the app rebuilds it with part-number variants after every import.
INSERT INTO products_fts (rowid, sku, name, brand, mpn, replaces, fits, category, specs_text)
SELECT id, sku, name, COALESCE(brand,''), COALESCE(mpn,''), COALESCE(replaces,''), COALESCE(fits,''), category, specs FROM products;
