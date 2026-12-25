-- 033_credit_reservations.sql
-- Additive and idempotent.

-- One row per request that reaches a paid upstream. It holds the money before
-- the call and is the durable record that the call must still be billed.
CREATE TABLE IF NOT EXISTS credit_reservations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id     TEXT,
  model_label    TEXT NOT NULL,
  reserved_dt    NUMERIC(14, 4) NOT NULL CHECK (reserved_dt >= 0),
  -- active  : money held, call in progress
  -- settled : billed (final_dt)
  -- released: nothing was delivered, nothing billed
  -- expired : the gateway died before any output was recorded
  status         TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'settled', 'released', 'expired')),
  -- What was delivered so far, refreshed while streaming. NULL = nothing yet.
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  cost_usd       NUMERIC(12, 8),
  final_dt       NUMERIC(14, 4),
  shortfall_dt   NUMERIC(14, 4) NOT NULL DEFAULT 0,
  ai_request_id  UUID REFERENCES ai_requests(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  closed_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS credit_reservations_active_user_idx
  ON credit_reservations (user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS credit_reservations_active_expiry_idx
  ON credit_reservations (expires_at) WHERE status = 'active';

-- True when the upstream did not report usage and the gateway estimated it.
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS usage_estimated BOOLEAN NOT NULL DEFAULT false;
