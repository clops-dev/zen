-- 040_fast_credit_path.sql
-- Additive and idempotent.
--
-- One trip to the database instead of five to ten, for the three steps every
-- request needs. Each statement of a VOLATILE plpgsql function sees what other
-- transactions committed before it, so the sum after the row lock is current.
-- A single SQL statement would not give that guarantee.

-- Hold `p_amount` DT for one request. False when the balance, less what the
-- user's other requests hold, does not cover it: nothing is written then.
CREATE OR REPLACE FUNCTION hold_credits(
  p_id UUID, p_user UUID, p_request TEXT, p_model TEXT, p_amount NUMERIC, p_lease_ms BIGINT
) RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_balance NUMERIC;
  v_held NUMERIC;
BEGIN
  SELECT balance_dt INTO v_balance FROM user_credits WHERE user_id = p_user FOR UPDATE;
  SELECT COALESCE(SUM(reserved_dt), 0) INTO v_held FROM credit_reservations
    WHERE user_id = p_user AND status = 'active' AND id <> p_id;
  IF COALESCE(v_balance, 0) - v_held < p_amount THEN
    RETURN false;
  END IF;
  INSERT INTO credit_reservations (id, user_id, request_id, model_label, reserved_dt, expires_at)
    VALUES (p_id, p_user, p_request, p_model, p_amount, now() + p_lease_ms * interval '1 millisecond')
    ON CONFLICT (id) DO UPDATE SET
      model_label = EXCLUDED.model_label, reserved_dt = EXCLUDED.reserved_dt,
      expires_at = EXCLUDED.expires_at, status = 'active';
  RETURN true;
END $$;

-- Bill one reservation. `state` is 'done', or the status that made it a no-op.
CREATE OR REPLACE FUNCTION settle_credits(
  p_id UUID, p_user UUID, p_due NUMERIC, p_month DATE,
  p_model TEXT, p_input INTEGER, p_output INTEGER, p_cached INTEGER, p_cost NUMERIC,
  p_status TEXT, p_reason TEXT, p_latency INTEGER, p_hash TEXT, p_ip TEXT, p_estimated BOOLEAN,
  OUT state TEXT, OUT charged NUMERIC, OUT shortfall NUMERIC
) LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_balance NUMERIC;
  v_held NUMERIC;
  v_status TEXT;
  v_request TEXT;
  v_row UUID;
BEGIN
  charged := 0;
  shortfall := 0;
  -- Every transaction locks user_credits first, then the reservation.
  SELECT balance_dt INTO v_balance FROM user_credits WHERE user_id = p_user FOR UPDATE;
  SELECT r.status, r.request_id INTO v_status, v_request FROM credit_reservations r
    WHERE r.id = p_id AND r.user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    state := 'missing';
    RETURN;
  END IF;
  -- Settled already: our own commit whose answer was lost, or recovery.
  IF v_status NOT IN ('active', 'expired') THEN
    state := v_status;
    RETURN;
  END IF;

  -- Money held for the user's other requests is not available to this one.
  SELECT COALESCE(SUM(reserved_dt), 0) INTO v_held FROM credit_reservations
    WHERE user_id = p_user AND status = 'active' AND id <> p_id;
  charged := LEAST(p_due, GREATEST(0, COALESCE(v_balance, 0) - v_held));
  shortfall := p_due - charged;

  INSERT INTO ai_requests (
    user_id, ip, model_label, prompt_hash, input_tokens, output_tokens, cached_tokens,
    cost_usd, latency_ms, status, reject_reason, request_id, usage_estimated
  ) VALUES (
    p_user, p_ip, p_model, p_hash, p_input, p_output, p_cached,
    p_cost, p_latency, p_status, p_reason, v_request, p_estimated
  ) RETURNING id INTO v_row;

  IF charged > 0 THEN
    UPDATE user_credits SET balance_dt = balance_dt - charged, updated_at = now() WHERE user_id = p_user;
    INSERT INTO credit_transactions (user_id, amount_dt, type, status, request_id)
      VALUES (p_user, -charged, 'usage', 'completed', v_row);
  END IF;

  INSERT INTO monthly_usage (user_id, month, total_input_tokens, total_output_tokens, total_cached_tokens, total_cost_usd, request_count)
    VALUES (p_user, p_month, p_input, p_output, p_cached, p_cost, 1)
    ON CONFLICT (user_id, month) DO UPDATE SET
      total_input_tokens = monthly_usage.total_input_tokens + EXCLUDED.total_input_tokens,
      total_output_tokens = monthly_usage.total_output_tokens + EXCLUDED.total_output_tokens,
      total_cached_tokens = monthly_usage.total_cached_tokens + EXCLUDED.total_cached_tokens,
      total_cost_usd = monthly_usage.total_cost_usd + EXCLUDED.total_cost_usd,
      request_count = monthly_usage.request_count + 1;

  UPDATE credit_reservations SET status = 'settled', closed_at = now(), final_dt = charged, shortfall_dt = shortfall,
      model_label = p_model, input_tokens = p_input, output_tokens = p_output,
      cost_usd = p_cost, ai_request_id = v_row
    WHERE id = p_id;
  state := 'done';
END $$;

-- Take one of `p_max` places for a streamed answer. NULL when all are taken.
CREATE OR REPLACE FUNCTION take_stream_slot(p_key TEXT, p_max INTEGER, p_lease_ms BIGINT)
RETURNS UUID LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_id UUID;
BEGIN
  -- One at a time per user: a burst must not see an empty set in every request.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_key, 0));
  DELETE FROM active_stream_slots WHERE key = p_key AND expires_at < now();
  IF (SELECT count(*) FROM active_stream_slots WHERE key = p_key) >= p_max THEN
    RETURN NULL;
  END IF;
  INSERT INTO active_stream_slots (key, expires_at)
    VALUES (p_key, now() + p_lease_ms * interval '1 millisecond') RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- For the deletion of old rows (src/lib/retention.ts). Without the first one,
-- deleting a request would read the whole table to clear the reference to it.
CREATE INDEX IF NOT EXISTS credit_reservations_ai_request_idx ON credit_reservations (ai_request_id) WHERE ai_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS credit_reservations_closed_idx ON credit_reservations (closed_at) WHERE closed_at IS NOT NULL;
