-- 037_device_login_denied.sql
-- Idempotent. Only widens the check: the user can refuse a terminal.
ALTER TABLE device_auth_requests DROP CONSTRAINT IF EXISTS device_auth_requests_status_check;
ALTER TABLE device_auth_requests ADD CONSTRAINT device_auth_requests_status_check
  CHECK (status IN ('pending', 'approved', 'denied', 'claimed', 'expired'));
