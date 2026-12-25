-- What customers can reach, and what is wrong with it. Read only.
--   psql "$DATABASE_URL" -f scripts/audit-models.sql
\echo '== Enabled models of enabled providers'
SELECT p.name AS provider, p.health_state AS health, m.model_id AS model,
  COALESCE(string_agg(t.tier || ' x' || t.weight, ', ' ORDER BY t.tier) FILTER (WHERE t.enabled), 'NO ROUTE') AS tier_routes,
  m.input_price_per_1m AS input, m.output_price_per_1m AS output, m.input_cache_read_price_per_1m AS cached,
  concat_ws('; ',
    CASE WHEN m.model_id ~* ':free$' OR m.label ~* ':free$' THEN 'FREE MODEL: disable it' END,
    CASE WHEN m.input_price_per_1m <= 0 OR m.output_price_per_1m <= 0 THEN 'NO PRICE: used without being billed' END,
    CASE WHEN m.input_cache_read_price_per_1m IS NULL THEN 'cached input billed at the normal price' END,
    CASE WHEN COALESCE(p.api_key, '') = '' THEN 'provider without key' END
  ) AS warnings
FROM models m JOIN providers p ON p.id = m.provider_id LEFT JOIN tier_routes t ON t.model_id = m.id
WHERE m.enabled AND p.enabled
GROUP BY p.id, m.id ORDER BY p.name, m.model_id;

\echo '== Routes that cannot serve: their model or provider is disabled'
SELECT t.tier, p.name AS provider, m.model_id AS model, m.enabled AS model_enabled, p.enabled AS provider_enabled
FROM tier_routes t JOIN models m ON m.id = t.model_id JOIN providers p ON p.id = m.provider_id
WHERE t.enabled AND NOT (m.enabled AND p.enabled) ORDER BY 1, 2, 3;

\echo '== Tiers without any model'
SELECT wanted AS tier FROM unnest(ARRAY['trivial', 'simple', 'medium', 'complex']) AS wanted
WHERE NOT EXISTS (
  SELECT 1 FROM tier_routes t JOIN models m ON m.id = t.model_id JOIN providers p ON p.id = m.provider_id
  WHERE t.tier = wanted AND t.enabled AND m.enabled AND p.enabled
);

\echo '== zen/ names that point to one model'
SELECT * FROM model_aliases ORDER BY alias;
