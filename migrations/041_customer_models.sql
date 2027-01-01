-- 041_customer_models.sql
-- Additive and idempotent. The models a paying customer may choose by name.
-- Off for every model, so nothing is shown before the admin decides it.
ALTER TABLE models ADD COLUMN IF NOT EXISTS customer_visible BOOLEAN NOT NULL DEFAULT false;
