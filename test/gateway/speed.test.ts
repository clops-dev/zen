/**
 * How many trips to the database a chat waits for, and that what is kept in
 * memory never lets a revoked key, a frozen account or an old route through.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import postgres from "postgres"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { bearerHeader, startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeUpstream, type FakeUpstream } from "../harness/fake-upstream"
import { resetSql, setSql } from "../../src/lib/db"
import { env } from "../../src/lib/env"
import { catalog, owners } from "../../src/lib/memo"
import { Reservation } from "../../src/lib/reservations"
import { issueSession } from "../../src/lib/session"
import { acquireStreamSlot, releaseStreamSlot } from "../../src/middleware/rate-limit"
import type { RouteTarget } from "../../src/lib/routing"

describe.skipIf(!process.env.TEST_DATABASE_URL)("speed", () => {
  let db: TestDb
  let pool: ReturnType<typeof postgres>
  let fake: FakeUpstream
  let server: TestServer
  let model: string
  const queries: string[] = []
  const memory = process.env.ROUTE_CACHE_MS

  beforeAll(async () => {
    db = await createTestDb()
    pool = postgres(db.url, {
      max: 10, prepare: true, onnotice: () => {}, transform: { undefined: null },
      debug: (_id, text) => { queries.push(text) },
    })
    setSql(pool as any)
    fake = await startFakeUpstream()
    server = await startTestServer()
    const provider = await db.seedProvider({ fakeUpstreamUrl: fake.url })
    model = await db.seedModel({ providerId: provider.id, modelId: "ok_stream", tier: "trivial" })
  })
  beforeEach(() => {
    process.env.ROUTE_CACHE_MS = "5000"
    catalog.clear()
    owners.clear()
  })
  afterAll(async () => {
    if (memory === undefined) delete process.env.ROUTE_CACHE_MS
    else process.env.ROUTE_CACHE_MS = memory
    resetSql()
    await server?.stop()
    await fake?.stop()
    await pool?.end({ timeout: 3 })
    await db?.cleanup()
  })

  const chat = async (user: SeedUser) => {
    const res = await fetch(server.url + "/v1/chat/completions", {
      method: "POST",
      headers: { ...bearerHeader(user.rawApiKey), "Content-Type": "application/json" },
      body: JSON.stringify({ model: "nezcode/auto", stream: true, messages: [{ role: "user", content: "hello" }], max_tokens: 100 }),
    })
    await res.text()
    return res.status
  }

  for (const backend of ["memory", "postgres"] as const) {
    test(`a chat waits for at most 5 queries before the AI is called (${backend} limits)`, async () => {
      const before = env.RATE_LIMIT_BACKEND
      env.RATE_LIMIT_BACKEND = backend
      try {
        const user = await db.seedUser({ creditsDt: 100 })
        const waits = async (turn: number) => {
          await db.settled(user.id, turn)
          await Bun.sleep(100)
          queries.length = 0
          expect(await chat(user)).toBe(200)
          // Holding the credits is the last thing before the call.
          const held = queries.findIndex((query) => query.includes("hold_credits"))
          expect(held).toBeGreaterThanOrEqual(0)
          return held + 1
        }
        expect(await chat(user)).toBe(200)
        // The second message looks up the model of the conversation once.
        expect(await waits(1)).toBeLessThanOrEqual(5)
        expect(await waits(2)).toBeLessThanOrEqual(backend === "memory" ? 2 : 4)
      } finally {
        env.RATE_LIMIT_BACKEND = before
      }
    })
  }

  test("a revoked key, a suspended account and frozen credits stop the very next chat", async () => {
    const revoked = await db.seedUser({ creditsDt: 10 })
    expect(await chat(revoked)).toBe(200)
    await db.sql`UPDATE api_keys SET revoked = true WHERE user_id = ${revoked.id}`
    expect(await chat(revoked)).toBe(401)

    const suspended = await db.seedUser({ creditsDt: 10 })
    expect(await chat(suspended)).toBe(200)
    await db.sql`UPDATE users SET status = 'suspended' WHERE id = ${suspended.id}`
    expect(await chat(suspended)).toBe(401)

    const frozen = await db.seedUser({ creditsDt: 10 })
    expect(await chat(frozen)).toBe(200)
    await db.sql`UPDATE users SET credits_frozen = true WHERE id = ${frozen.id}`
    expect(await chat(frozen)).toBe(403)

    const spent = await db.seedUser({ creditsDt: 10 })
    expect(await chat(spent)).toBe(200)
    await db.sql`UPDATE user_credits SET balance_dt = 0 WHERE user_id = ${spent.id}`
    expect(await chat(spent)).toBe(402)
  })

  test("a deleted key or account is refused, not trusted from memory", async () => {
    const user = await db.seedUser({ creditsDt: 10 })
    expect(await chat(user)).toBe(200)
    await db.settled(user.id, 1)
    await db.sql`DELETE FROM api_keys WHERE user_id = ${user.id}`
    expect(await chat(user)).toBe(401)
  })

  test("a model switched off by an administrator is not used by the next chat", async () => {
    const user = await db.seedUser({ creditsDt: 10 })
    const admin = await db.seedUser({ role: "admin" })
    const cookie = `zen_session=${(await issueSession(admin.id, "admin", { mfa: true } as object)).token}`
    const toggle = () => fetch(`${server.url}/admin-api/models/${model}/toggle`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" })
    expect(await chat(user)).toBe(200)
    expect((await toggle()).status).toBe(200)
    expect(await chat(user)).toBe(503)
    expect((await toggle()).status).toBe(200)
    expect(await chat(user)).toBe(200)
  })

  test("40 holds at once never exceed the balance", async () => {
    const user = await db.seedUser({ creditsDt: 3 })
    const target = {
      modelRowId: "m", providerId: "p", providerName: "fake", baseUrl: "", apiKey: "", modelId: "m", label: "fake/m",
      inputPricePer1M: 0, outputPricePer1M: 100, contextWindow: null,
      supportsTools: true, supportsVision: true, supportsJsonMode: true, providerType: "openai-compatible",
    } satisfies RouteTarget
    // 1000 output tokens cost 0.3 DT: exactly ten fit, and no smaller answer may slip in.
    const all = Array.from({ length: 40 }, (_, i) => new Reservation(user.id, `r${i}`))
    const results = await Promise.all(all.map((one) => one.hold(target, 0, 1000)))
    const [row] = await db.sql`SELECT count(*)::int AS n, sum(reserved_dt) AS dt FROM credit_reservations WHERE user_id = ${user.id} AND status = 'active'`
    expect(Number(row!.dt)).toBeLessThanOrEqual(3)
    expect(results.filter((one) => one.ok)).toHaveLength(row!.n)
    expect(row!.n).toBe(10)

    // All settled at once: every debit counted, none lost.
    await Promise.all(all.map((one, i) => results[i]!.ok
      ? one.settle({ modelLabel: "fake/m", inputTokens: 0, outputTokens: 500, costUsd: 0.05, estimated: false, status: "success" })
      : one.release()))
    const [left] = await db.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`
    expect(Number(left!.balance_dt)).toBe(1.5)
    expect((await db.drift()).filter((one) => one.user_id === user.id)).toEqual([])
  })

  test("Postgres stream-slot acquisition is atomic under a simultaneous burst", async () => {
    const before = env.RATE_LIMIT_BACKEND
    env.RATE_LIMIT_BACKEND = "postgres"
    try {
      const burst = await Promise.all(Array.from({ length: 20 }, () => acquireStreamSlot("burst-user", 1)))
      const taken = burst.filter((one) => one.acquired)
      expect(taken).toHaveLength(1)
      expect((await db.sql`SELECT 1 FROM active_stream_slots WHERE key = 'user:burst-user'`).length).toBe(1)
      await releaseStreamSlot("burst-user", taken[0]!.slotId)
      expect((await acquireStreamSlot("burst-user", 1)).acquired).toBe(true)
    } finally {
      env.RATE_LIMIT_BACKEND = before
    }
  })
})
