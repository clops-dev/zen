-- 034_credit_idempotency.sql
-- Additive and idempotent.

-- A credit that is retried after a lost database answer is applied once.
ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS credit_tx_idempotency_key_idx
  ON credit_transactions (idempotency_key) WHERE idempotency_key IS NOT NULL;
