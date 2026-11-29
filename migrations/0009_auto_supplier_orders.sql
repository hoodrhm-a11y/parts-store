-- Automatic supplier purchase orders: when a customer pays, email each supplier its part of the order.
-- Off by default; turn it on per supplier in /admin/suppliers.
ALTER TABLE suppliers ADD COLUMN auto_order INTEGER NOT NULL DEFAULT 0;
