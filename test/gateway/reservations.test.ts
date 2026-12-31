/**
 * Reservations against Postgres, with database failures and two replicas.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { resetSql, setSql } from "../../src/lib/db"
import { recoverReservations, Reservation, type Outcome } from "../../src/lib/reservations"
import type { RouteTarget } from "../../src/lib/routing"

const target = {
  modelRowId: "m", providerId: "p", providerName: "fake", baseUrl: "http://127.0.0.1", apiKey: "", modelId: "m", label: "fake/m",
  inputPricePer1M: 0, outputPricePer1M: 100, contextWindow: null,
  supportsTools: true, supportsVision: true, supportsJsonMode: true, providerType: "openai-compatible",
} satisfies RouteTarget
/** 1000 output tokens: $0.10, 0.3 DT. */
const outcome: Outcome = { modelLabel: "fake/m", inputTokens: 10, outputTokens: 1000, costUsd: 0.1, estimated: false, status: "success" }

describe.skipIf(!process.env.TEST_DATABASE_URL)("reservations", () => {
  let db: TestDb
  const lease = process.env.RESERVATION_LEASE_MS

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
  })
  afterEach(() => {
    setSql(db.sql)
    if (lease === undefined) delete process.env.RESERVATION_LEASE_MS
    else process.env.RESERVATION_LEASE_MS = lease
  })
  afterAll(async () => {
    resetSql()
    await db?.cleanup()
  })

  const read = async (user: SeedUser) => {
    const [row] = await db.sql`
      SELECT (SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}) AS balance,
             (SELECT count(*)::int FROM credit_transactions WHERE user_id = ${user.id} AND type = 'usage') AS debits,
             (SELECT count(*)::int FROM ai_requests WHERE user_id = ${user.id}) AS requests,
             (SELECT string_agg(status, ',') FROM credit_reservations WHERE user_id = ${user.id}) AS statuses
    `
    return { balance: Number(row!.balance), debits: row!.debits, requests: row!.requests, statuses: row!.statuses }
  }
  const expire = (user: SeedUser) =>
    db.sql`UPDATE credit_reservations SET expires_at = now() - interval '1 second' WHERE user_id = ${user.id} AND status = 'active'`

  /** Let the settlement fail `times` times, before or after its commit. */
  function failing(times: number, when: "before" | "after") {
    const state = { left: times }
    setSql(new Proxy(db.sql, {
      apply(run: any, _self, args) {
        if (!args[0]?.raw || !args[0].join("").includes("settle_credits")) return run(...args)
        return (async () => {
          const error = Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
          if (state.left > 0 && when === "before") { state.left--; throw error }
          const result = await run(...args)
          if (state.left > 0) { state.left--; throw error }
          return result
        })()
      },
    }) as any)
    return state
  }

  test("holding does not change the balance, and moves with the target", async () => {
    const user = await db.seedUser({ creditsDt: 1 })
    const one = new Reservation(user.id, "r")
    expect(await one.hold(target, 0, 1000)).toEqual({ ok: true, maxOutputTokens: 1000 })
    expect(await one.hold({ ...target, outputPricePer1M: 200 }, 0, 1000)).toEqual({ ok: true, maxOutputTokens: 1000 })
    expect(await read(user)).toMatchObject({ balance: 1, statuses: "active" })
    const [row] = await db.sql`SELECT reserved_dt FROM credit_reservations WHERE user_id = ${user.id}`
    expect(Number(row!.reserved_dt)).toBe(0.6)
    await one.release()
    expect(await read(user)).toEqual({ balance: 1, debits: 0, requests: 0, statuses: "released" })
  })

  test("a request blocked only by a parallel one waits for it, then runs", async () => {
    const user = await db.seedUser({ creditsDt: 0.65 })
    const first = new Reservation(user.id, "a")
    const second = new Reservation(user.id, "b")
    await first.hold({ ...target, outputPricePer1M: 200 }, 0, 1000)
    const waiting = second.hold(target, 0, 1000)
    await Bun.sleep(300)
    await first.settle(outcome)
    expect(await waiting).toEqual({ ok: true, maxOutputTokens: 1000 })
    await second.settle(outcome)
    expect(await read(user)).toMatchObject({ balance: 0.05, debits: 2 })
  })

  test.each(["before", "after"] as const)("a database error %s the settlement commit still bills exactly once", async (when) => {
    const user = await db.seedUser({ creditsDt: 1 })
    const one = new Reservation(user.id, "r")
    await one.hold(target, 0, 1000)
    const state = failing(2, when)
    await one.settle(outcome)
    expect(state.left).toBeLessThan(2)
    expect(await read(user)).toEqual({ balance: 0.7, debits: 1, requests: 1, statuses: "settled" })
  })

  test("a longer outage is settled in the background", async () => {
    const user = await db.seedUser({ creditsDt: 1 })
    const one = new Reservation(user.id, "r")
    await one.hold(target, 0, 1000)
    failing(3, "before")
    await one.settle(outcome)
    await one.release() // the request handler's cleanup must not undo it
    expect(await read(user)).toMatchObject({ balance: 1, statuses: "active" })
    expect(await db.settled(user.id, 1)).toHaveLength(1)
    expect(await read(user)).toEqual({ balance: 0.7, debits: 1, requests: 1, statuses: "settled" })
  })

  test("recovery on two replicas at once bills recorded output once and returns the rest", async () => {
    const user = await db.seedUser({ creditsDt: 10 })
    process.env.RESERVATION_LEASE_MS = "3600000"
    for (let i = 0; i < 10; i++) {
      const one = new Reservation(user.id, `r${i}`)
      await one.hold(target, 0, 1000)
      if (i < 5) one.track(() => ({ inputTokens: 10, outputTokens: 500, costUsd: 0.05 }))
    }
    for (let i = 0; i < 40; i++) {
      const [row] = await db.sql`SELECT count(*)::int AS n FROM credit_reservations WHERE user_id = ${user.id} AND cost_usd IS NOT NULL`
      if (row!.n === 5) break
      await Bun.sleep(25)
    }
    await expire(user)
    const runs = await Promise.all([recoverReservations(), recoverReservations()])
    expect(runs[0].settled + runs[1].settled).toBe(5)
    expect(runs[0].expired + runs[1].expired).toBe(5)
    expect(await read(user)).toMatchObject({ balance: 9.25, debits: 5, requests: 5 })
    expect(await recoverReservations()).toEqual({ settled: 0, expired: 0 })
  })

  test("a live request is renewed and never recovered under its owner", async () => {
    const user = await db.seedUser({ creditsDt: 1 })
    process.env.RESERVATION_LEASE_MS = "400"
    const one = new Reservation(user.id, "r")
    await one.hold(target, 0, 1000)
    await Bun.sleep(900)
    expect(await recoverReservations()).toEqual({ settled: 0, expired: 0 })
    await one.settle(outcome)
    expect(await read(user)).toMatchObject({ balance: 0.7, debits: 1 })
  })

  test("an owner that was only slow still bills after its reservation expired, once", async () => {
    const user = await db.seedUser({ creditsDt: 1 })
    const one = new Reservation(user.id, "r")
    await one.hold(target, 0, 1000)
    await expire(user)
    expect(await recoverReservations()).toEqual({ settled: 0, expired: 1 })
    await one.settle(outcome)
    await one.settle(outcome)
    expect(await read(user)).toEqual({ balance: 0.7, debits: 1, requests: 1, statuses: "settled" })
  })

  test("a cost above the balance takes what is left, records the rest and never goes negative", async () => {
    const user = await db.seedUser({ creditsDt: 0.5 })
    const other = new Reservation(user.id, "other")
    await other.hold(target, 0, 1000)
    const one = new Reservation(user.id, "r")
    expect((await one.hold(target, 0, 1000)).ok).toBe(true)
    await one.settle({ ...outcome, costUsd: 5 })
    const [row] = await db.sql`SELECT final_dt, shortfall_dt FROM credit_reservations WHERE user_id = ${user.id} AND status = 'settled'`
    expect({ final: Number(row!.final_dt), short: Number(row!.shortfall_dt) }).toEqual({ final: 0.2, short: 14.8 })
    // The other request's money was not touched.
    await other.settle(outcome)
    expect(await read(user)).toMatchObject({ balance: 0, debits: 2 })
  })

  test("ledger equals balance", async () => {
    expect(await db.drift()).toEqual([])
  })
})
