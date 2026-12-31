/**
 * test/harness/db-helpers.ts
 *
 * Test-database utilities. Every test suite that needs a real Postgres
 * connection should:
 *
 *   const db = await createTestDb()
 *   // use db.sql for raw queries
 *   // use db.seedUser(), db.seedApiKey(), db.seedProvider(), etc.
 *   afterAll(() => db.cleanup())
 *
 * The helpers use the TEST_DATABASE_URL env var. Its role must be allowed to
 * CREATE DATABASE: every suite runs in its own database named "test_<random>",
 * dropped afterwards. A schema per suite is not enough, because extensions and
 * the information_schema checks in some migrations are database-wide.
 *
 * IMPORTANT: do NOT use the default sql pool from src/lib/db.ts here — that
 * pool uses the production DATABASE_URL. Instead we create a fresh connection
 * so tests can point at a separate database.
 */

import postgres from "postgres"
import { runMigrations } from "../../src/lib/migrate"
import { generateApiKey } from "../../src/lib/apikeys"
import { hashPassword } from "../../src/lib/password"

export interface SeedUser {
  id: string
  email: string
  rawApiKey: string
}

export interface SeedProvider {
  id: string
  baseUrl: string
}

export interface TestDb {
  /** Raw postgres.js connection — use for assertions / setup */
  sql: ReturnType<typeof postgres>
  /** Connection string of this suite's private database (e.g. for a spawned gateway) */
  url: string
  /** Seed a test user with credits and an API key. Returns the raw key. */
  seedUser(opts?: {
    email?: string
    password?: string
    creditsDt?: number
    role?: "user" | "admin"
  }): Promise<SeedUser>
  /** Seed a provider pointing at fakeUpstreamUrl */
  seedProvider(opts: {
    fakeUpstreamUrl: string
    name?: string
    providerType?: "openai-compatible" | "anthropic-compatible"
  }): Promise<SeedProvider>
  /** Seed a model on a provider and register it in tier_routes */
  seedModel(opts: {
    providerId: string
    modelId?: string
    label?: string
    tier?: "trivial" | "simple" | "medium" | "complex"
    contextWindow?: number
    supportsTools?: boolean
    inputPricePer1M?: number
    outputPricePer1M?: number
    qualityScore?: number
    maxOutputTokens?: number
  }): Promise<string> // returns model row id
  /** Users whose enforced balance differs from the sum of their ledger. Must be empty. */
  drift(): Promise<Array<{ user_id: string; balance: number; ledger: number }>>
  /** Wait until no request of this user is still being billed. */
  settled(userId: string, debits?: number): Promise<Array<{ amount_dt: number; request_id: string | null }>>
  /** Drop the test database and close the connection */
  cleanup(): Promise<void>
}

/** A new database without any table. */
export async function createEmptyDb(): Promise<{ sql: ReturnType<typeof postgres>; url: string; cleanup(): Promise<void> }> {
  const dbUrl = process.env.TEST_DATABASE_URL
  if (!dbUrl) {
    throw new Error("TEST_DATABASE_URL must be set to run database integration tests.")
  }

  const name = `test_${Math.random().toString(36).slice(2, 10)}`
  const root = postgres(dbUrl, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => {} })
  try {
    await root.unsafe(`CREATE DATABASE "${name}" TEMPLATE template0`)
  } finally {
    await root.end({ timeout: 5 })
  }
  const target = new URL(dbUrl)
  target.pathname = `/${name}`
  const url = target.toString()

  const sql = postgres(url, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => {} })
  return {
    sql,
    url,
    async cleanup() {
      await sql.end({ timeout: 3 })
      const admin = postgres(dbUrl, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => {} })
      try {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      } finally {
        await admin.end({ timeout: 5 })
      }
    },
  }
}

export async function createTestDb(): Promise<TestDb> {
  // Suites change routes and accounts with plain SQL, which the gateway cannot
  // notice. test/gateway/speed.test.ts switches the memory on and tests it.
  process.env.ROUTE_CACHE_MS ??= "0"
  const empty = await createEmptyDb()
  const url = empty.url

  // 1. Run all migrations, with the runner that production uses.
  const migrationSql = postgres(url, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => {} })
  try {
    await runMigrations(migrationSql)
    // Migrations seed real public providers. Tests must never contact them.
    await migrationSql`UPDATE providers SET enabled = false`
  } finally {
    await migrationSql.end({ timeout: 5 })
  }

  // 2. Open pooled connection for test queries and assertions
  const sql = postgres(url, {
    max: 10,
    idle_timeout: 10,
    max_lifetime: 60,
    connect_timeout: 10,
    prepare: false,
    onnotice: () => {},
    transform: { undefined: null },
  })

  async function seedUser(opts: {
    email?: string
    password?: string
    creditsDt?: number
    role?: "user" | "admin"
  } = {}): Promise<SeedUser> {
    const email = opts.email ?? `test-${Math.random().toString(36).slice(2)}@example.com`
    const password = opts.password ?? "testpassword123"
    const role = opts.role ?? "user"
    const hash = await hashPassword(password)
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO users (email, password_hash, role) VALUES (${email}, ${hash}, ${role}) RETURNING id
    `
    const userId = row.id

    // Ensure credits row exists
    await sql`
      INSERT INTO user_credits (user_id, balance_dt) VALUES (${userId}, 0)
      ON CONFLICT (user_id) DO NOTHING
    `

    // Grant credits if requested
    if ((opts.creditsDt ?? 100) > 0) {
      // Direct INSERT into credit_transactions rather than going through addCredits
      // (which uses the global sql pool, not our test schema)
      const dt = opts.creditsDt ?? 100
      await sql`
        INSERT INTO credit_transactions (user_id, amount_dt, type, status)
        VALUES (${userId}, ${dt}, 'admin_grant', 'completed')
      `
      await sql`
        INSERT INTO user_credits (user_id, balance_dt)
        VALUES (${userId}, ${dt})
        ON CONFLICT (user_id) DO UPDATE SET balance_dt = user_credits.balance_dt + ${dt}
      `
    }

    // Generate API key
    const { raw, hash: keyHash, prefix } = generateApiKey()
    await sql`
      INSERT INTO api_keys (user_id, key_hash, key_prefix) VALUES (${userId}, ${keyHash}, ${prefix})
    `

    return { id: userId, email, rawApiKey: raw }
  }

  async function seedProvider(opts: {
    fakeUpstreamUrl: string
    name?: string
    providerType?: "openai-compatible" | "anthropic-compatible"
  }): Promise<SeedProvider> {
    const name = opts.name ?? `fake-provider-${Math.random().toString(36).slice(2)}`
    const providerType = opts.providerType ?? "openai-compatible"
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO providers (name, base_url, api_key, enabled, healthy, provider_type)
      VALUES (${name}, ${opts.fakeUpstreamUrl + "/v1"}, 'fake-key', true, true, ${providerType})
      RETURNING id
    `
    return { id: row.id, baseUrl: opts.fakeUpstreamUrl + "/v1" }
  }

  async function seedModel(opts: {
    providerId: string
    modelId?: string
    label?: string
    tier?: "trivial" | "simple" | "medium" | "complex"
    contextWindow?: number
    supportsTools?: boolean
    inputPricePer1M?: number
    outputPricePer1M?: number
    qualityScore?: number
    maxOutputTokens?: number
  }): Promise<string> {
    const modelId = opts.modelId ?? "fake/ok"
    const label = opts.label ?? `fake/${modelId}`
    const tier = opts.tier ?? "simple"
    const contextWindow = opts.contextWindow ?? 128000
    const supportsTools = opts.supportsTools ?? true
    const inputPricePer1M = opts.inputPricePer1M ?? 0.001
    const outputPricePer1M = opts.outputPricePer1M ?? 0.001

    const [row] = await sql<{ id: string }[]>`
      INSERT INTO models (provider_id, model_id, label, context_window, supports_tools, supports_vision, supports_json_mode, input_price_per_1m, output_price_per_1m, enabled, quality_score, max_output_tokens)
      VALUES (${opts.providerId}, ${modelId}, ${label}, ${contextWindow}, ${supportsTools}, true, true, ${inputPricePer1M}, ${outputPricePer1M}, true, ${opts.qualityScore ?? null}, ${opts.maxOutputTokens ?? null})
      ON CONFLICT (provider_id, model_id) DO UPDATE SET enabled = true
      RETURNING id
    `
    const modelRowId = row.id

    await sql`
      INSERT INTO tier_routes (tier, model_id, weight)
      VALUES (${tier}, ${modelRowId}, 1)
      ON CONFLICT (tier, model_id) DO NOTHING
    `

    return modelRowId
  }

  async function drift() {
    const rows = await sql`
      SELECT c.user_id, c.balance_dt AS balance, COALESCE(SUM(t.amount_dt), 0) AS ledger
      FROM user_credits c
      LEFT JOIN credit_transactions t ON t.user_id = c.user_id AND t.status = 'completed'
      GROUP BY c.user_id, c.balance_dt
      HAVING c.balance_dt <> COALESCE(SUM(t.amount_dt), 0)
    `
    return rows.map((row) => ({ user_id: String(row.user_id), balance: Number(row.balance), ledger: Number(row.ledger) }))
  }

  async function settled(userId: string, debits = 0) {
    const [table] = await sql`SELECT to_regclass('credit_reservations') IS NOT NULL AS present`
    const deadline = Date.now() + 2500
    while (true) {
      const rows = await sql`
        SELECT amount_dt, request_id FROM credit_transactions
        WHERE user_id = ${userId} AND type = 'usage' ORDER BY created_at
      `
      const [open] = table?.present
        ? await sql`SELECT count(*)::int AS n FROM credit_reservations WHERE user_id = ${userId} AND status = 'active'`
        : [{ n: 0 }]
      if ((rows.length >= debits && open?.n === 0) || Date.now() > deadline) {
        return rows.map((row) => ({ amount_dt: Number(row.amount_dt), request_id: row.request_id }))
      }
      await Bun.sleep(25)
    }
  }

  async function cleanup(): Promise<void> {
    await sql.end({ timeout: 3 })
    await empty.cleanup()
  }

  return { sql, url, seedUser, seedProvider, seedModel, drift, settled, cleanup }
}
