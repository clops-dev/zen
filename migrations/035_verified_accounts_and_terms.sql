-- 035_verified_accounts_and_terms.sql
-- Additive and idempotent.

-- Accounts created from now on must verify their email before using the models.
-- Existing accounts keep the default (false), so nobody is locked out.
ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_required BOOLEAN NOT NULL DEFAULT false;

-- Which terms were accepted, and when.
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ;

-- Language of emails sent later, for example when an administrator confirms a payment.
ALTER TABLE users ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'fr';
