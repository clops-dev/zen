import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type TestDb } from "../harness/db-helpers"
import { resetSql, setSql } from "../../src/lib/db"
import { cleanUp, retentionDays } from "../../src/lib/retention"

describe.skipIf(!process.env.TEST_DATABASE_URL)("retention", () => {
  let db: TestDb
  beforeAll(async () => { db = await createTestDb(); setSql(db.sql) })
  afterAll(async () => { resetSql(); await db?.cleanup() })

  const count = async (table: string) => (await db.sql`SELECT count(*)::int AS n FROM ${db.sql(table)}`)[0]!.n

  test("keeps money and recent rows, and deletes old records only when asked", async () => {
    const user = await db.seedUser({ creditsDt: 10 })
    for (const age of ["100 days", "10 days"]) {
      const [request] = await db.sql`INSERT INTO ai_requests (user_id, model_label, status, created_at) VALUES (${user.id}, 'm', 'success', now() - ${age}::interval) RETURNING id`
      await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status, request_id, created_at) VALUES (${user.id}, -1, 'usage', 'completed', ${request!.id}, now() - ${age}::interval)`
      await db.sql`UPDATE user_credits SET balance_dt = balance_dt - 1 WHERE user_id = ${user.id}`
      await db.sql`INSERT INTO credit_reservations (user_id, model_label, reserved_dt, status, expires_at, closed_at, ai_request_id) VALUES (${user.id}, 'm', 1, 'settled', now(), now() - ${age}::interval, ${request!.id})`
      await db.sql`INSERT INTO audit_logs (action, resource, created_at) VALUES ('a', 'r', now() - ${age}::interval)`
      await db.sql`INSERT INTO rate_limits (key, window_start) VALUES (${age}, now() - ${age}::interval)`
    }
    await db.sql`INSERT INTO credit_reservations (user_id, model_label, reserved_dt, status, expires_at, created_at) VALUES (${user.id}, 'm', 1, 'active', now(), now() - interval '100 days')`

    await cleanUp(0)
    expect([await count("ai_requests"), await count("credit_reservations"), await count("audit_logs"), await count("rate_limits")]).toEqual([2, 3, 2, 0])

    await cleanUp(90)
    expect([await count("ai_requests"), await count("credit_reservations"), await count("audit_logs")]).toEqual([1, 2, 1])
    expect(await db.sql`SELECT 1 FROM credit_transactions WHERE user_id = ${user.id} AND type = 'usage'`).toHaveLength(2)
    expect(await db.drift()).toEqual([])
  })

  test("is off by default and never shorter than the usage a customer sees", () => {
    const before = process.env.RETENTION_DAYS
    delete process.env.RETENTION_DAYS
    expect(retentionDays()).toBe(0)
    process.env.RETENTION_DAYS = "7"
    expect(retentionDays()).toBe(31)
    process.env.RETENTION_DAYS = "oops"
    expect(retentionDays()).toBe(0)
    if (before === undefined) delete process.env.RETENTION_DAYS
    else process.env.RETENTION_DAYS = before
  })
})
