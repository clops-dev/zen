-- 039_nezcode_aliases.sql
-- Additive and idempotent. The models are now called nezcode/*. Each one starts
-- as a copy of its zen/* row, so a target chosen by the admin is kept. The
-- zen/* rows stay for a rollback: the new version does not read or list them.
INSERT INTO model_aliases (alias, target_model_id, target_tier, description)
SELECT 'nezcode/' || substr(alias, 5), target_model_id, target_tier, description
FROM model_aliases WHERE alias LIKE 'zen/%'
ON CONFLICT (alias) DO NOTHING;
