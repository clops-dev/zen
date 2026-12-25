-- 038_app_settings.sql
-- Additive and idempotent. Texts that the admin edits, such as the payment
-- instructions. Never store a secret here.
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS credit_tx_payment_ref_idx
  ON credit_transactions (lower(payment_ref)) WHERE payment_ref IS NOT NULL;
