-- 036_cached_tokens_in_reservations.sql
-- Additive and idempotent. Lets the recovery job record cached input as well.
ALTER TABLE credit_reservations ADD COLUMN IF NOT EXISTS cached_tokens INTEGER;
