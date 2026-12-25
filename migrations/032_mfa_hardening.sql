-- 032_mfa_hardening.sql
-- Additive and idempotent.

-- A new factor waits here until it is proven, so replacing an enrolled factor
-- never leaves the account without one.
ALTER TABLE user_mfa ADD COLUMN IF NOT EXISTS pending_secret TEXT;
ALTER TABLE user_mfa ADD COLUMN IF NOT EXISTS pending_recovery_hashes TEXT[];

-- Whether this session proved a second factor. Admin routes require it, however
-- the session was obtained. Existing sessions default to false: administrators
-- log in once more after the upgrade.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mfa_verified BOOLEAN NOT NULL DEFAULT false;
