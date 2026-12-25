-- 031_token_rate_limits.sql
-- Distributed, one-minute token reservations for gateway requests.
-- Additive/idempotent so every replica may safely run it during boot.

CREATE TABLE IF NOT EXISTS token_rate_limits (
  key          TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  token_count  BIGINT NOT NULL DEFAULT 0 CHECK (token_count >= 0),
  PRIMARY KEY (key, window_start)
);

CREATE INDEX IF NOT EXISTS token_rate_limits_window_idx
  ON token_rate_limits (window_start);
