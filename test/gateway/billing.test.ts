/**
 * The money path end to end: gateway, Postgres and a fake upstream.
 *
 * Price used throughout: a full "metered" answer is 1000 output tokens at
 * $110 per million, so $0.11, so 0.33 DT.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { bearerHeader, startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeUpstream, type FakeUpstream } from "../harness/fake-upstream"
import { getAffinityStore } from "../../src/lib/affinity"
import { resetSql, setSql } from "../../src/lib/db"

const PRICE = 110
const TOKEN_DT = (PRICE / 1_000_000) * 3
const ANSWER_DT = 0.33

describe.skipIf(!process.env.TEST_DATABASE_URL)("billing", () => {
  let db: TestDb
  let fake: FakeUpstream
  let server: TestServer

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    fake = await startFakeUpstream()
    server = await startTestServer()
  })

  afterAll(async () => {
    resetSql()
    await server?.stop()
    await fake?.stop()
    await db?.cleanup()
  })

  /** Route everything to these scenarios, first one first. */
  async function route(...models: Array<string | { id: string; input?: number; output?: number; max?: number }>) {
    await db.sql`DELETE FROM providers WHERE name LIKE 'fake-provider-%'`
    fake.reset()
    for (const [i, item] of models.entries()) {
      const model = typeof item === "string" ? { id: item } : item
      const provider = await db.seedProvider({ fakeUpstreamUrl: fake.url })
      for (const tier of ["trivial", "simple", "medium", "complex"] as const) {
        await db.seedModel({
          providerId: provider.id, modelId: model.id, tier, qualityScore: 9 - i,
          inputPricePer1M: model.input ?? 0, outputPricePer1M: model.output ?? PRICE, maxOutputTokens: model.max,
        })
      }
    }
  }

  function chat(user: SeedUser, body: Record<string, unknown> = {}, init: RequestInit = {}) {
    return fetch(server.url + "/v1/chat/completions", {
      method: "POST",
      headers: { ...bearerHeader(user.rawApiKey), "Content-Type": "application/json" },
      body: JSON.stringify({ model: "nezcode/auto", messages: [{ role: "user", content: "hello" }], max_tokens: 1000, ...body }),
      ...init,
    })
  }

  const balance = async (user: SeedUser) =>
    Number((await db.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`)[0]!.balance_dt)
  const sum = (rows: Array<{ amount_dt: number }>) => -rows.reduce((total, row) => total + row.amount_dt, 0)
  const log = (user: SeedUser) => db.sql`SELECT * FROM ai_requests WHERE user_id = ${user.id} ORDER BY created_at`

  test("gate 1: five answers the balance cannot pay for are not delivered free", async () => {
    await route("metered")
    const user = await db.seedUser({ creditsDt: 0.05 })
    const tokens: number[] = []
    for (let i = 0; i < 5; i++) {
      const res = await chat(user)
      if (res.status === 200) tokens.push(((await res.json()) as any).usage.completion_tokens)
      else expect(res.status).toBe(402)
    }
    const debits = await db.settled(user.id, tokens.length)
    expect(sum(debits)).toBeCloseTo(tokens.reduce((a, b) => a + b, 0) * TOKEN_DT, 3)
    expect(debits).toHaveLength(tokens.length)
  })

  test("a balance that covers part of the answer lowers max_tokens instead of giving credit", async () => {
    await route("metered")
    const user = await db.seedUser({ creditsDt: 0.2 })
    const res = await chat(user)
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.usage.completion_tokens).toBeLessThan(1000)
    expect(body.usage.completion_tokens).toBeGreaterThan(400)
    expect(body.choices[0].finish_reason).toBe("length")
    const debits = await db.settled(user.id, 1)
    expect(sum(debits)).toBeCloseTo(body.usage.completion_tokens * TOKEN_DT, 3)
    expect(await balance(user)).toBeGreaterThanOrEqual(0)
    expect((await chat(user)).status).toBe(402)
  })

  test.each([true, false])("gate 2: ten parallel requests on a balance for one (stream: %p)", async (stream) => {
    await route("metered")
    const user = await db.seedUser({ creditsDt: 0.35 })
    const results = await Promise.all(Array.from({ length: 10 }, async () => {
      const res = await chat(user, { stream })
      const text = await res.text()
      return { status: res.status, tokens: (text.match(/ token/g) ?? []).length }
    }))
    const paid = results.filter((r) => r.status === 200)
    const tokens = paid.reduce((total, r) => total + r.tokens, 0)
    const debits = await db.settled(user.id, paid.length)
    console.log(`[gate 2] stream=${stream} delivered=${paid.length} debits=${debits.length} billed=${sum(debits)}`)
    expect(paid.length).toBeGreaterThan(0)
    expect(debits).toHaveLength(paid.length)
    expect(sum(debits)).toBeCloseTo(tokens * TOKEN_DT, 3)
    expect(results.every((r) => [200, 402, 429].includes(r.status))).toBe(true)
    expect(await balance(user)).toBeGreaterThanOrEqual(0)
  })

  test("gate 3: a funded user's five parallel requests all succeed and are billed once each", async () => {
    await route("metered")
    const user = await db.seedUser({ creditsDt: 10 })
    const res = await Promise.all(Array.from({ length: 5 }, (_, i) => chat(user, { stream: i % 2 === 0 })))
    expect(res.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
    await Promise.all(res.map((r) => r.text()))
    const debits = await db.settled(user.id, 5)
    expect(debits.map((d) => d.amount_dt)).toEqual(Array(5).fill(-ANSWER_DT))
    expect(new Set(debits.map((d) => d.request_id)).size).toBe(5)
    expect(await balance(user)).toBeCloseTo(10 - 5 * ANSWER_DT, 4)
  })

  test("gate 4: a client that disconnects after the first chunk pays, and the upstream is aborted", async () => {
    await route({ id: "endless", input: 1000 })
    const user = await db.seedUser({ creditsDt: 10 })
    const stop = new AbortController()
    const res = await chat(user, { stream: true }, { signal: stop.signal })
    const reader = res.body!.getReader()
    await reader.read()
    stop.abort()
    await reader.cancel().catch(() => {})
    const debits = await db.settled(user.id, 1)
    expect(debits).toHaveLength(1)
    expect(sum(debits)).toBeGreaterThan(0)
    for (let i = 0; i < 40 && !fake.lastRequest()!.clientAborted; i++) await Bun.sleep(25)
    expect(fake.lastRequest()!.clientAborted).toBe(true)
    const [row] = await log(user)
    expect(row).toMatchObject({ status: "failure", reject_reason: "client_cancelled" })
  })

  test("gate 5: an idle timeout mid-stream bills what was delivered and tells the client", async () => {
    await route("stall_mid_stream")
    const user = await db.seedUser({ creditsDt: 10 })
    const text = await (await chat(user, { stream: true })).text().catch(() => "connection error")
    const debits = await db.settled(user.id, 1)
    expect(debits).toHaveLength(1)
    expect(sum(debits)).toBeGreaterThan(0)
    expect(sum(debits)).toBeLessThan(0.01)
    expect(text).toContain('"code":"stream_interrupted"')
    for (let i = 0; i < 40 && !fake.lastRequest()!.clientAborted; i++) await Bun.sleep(25)
    expect(fake.lastRequest()!.clientAborted).toBe(true)
  })

  test("gate 6: missing usage is requested, then estimated and marked", async () => {
    await route("usage_missing")
    const user = await db.seedUser({ creditsDt: 10 })
    await (await chat(user, { stream: true })).text()
    const debits = await db.settled(user.id, 1)
    const [row] = await log(user)
    expect(row!.output_tokens).toBeGreaterThan(0)
    expect(row!.usage_estimated).toBe(true)
    expect(sum(debits)).toBeGreaterThan(0)
    expect((fake.lastRequest()!.body as any).stream_options).toEqual({ include_usage: true })

    await route("usage_missing_nonstream")
    expect((await chat(user)).status).toBe(200)
    expect(await db.settled(user.id, 2)).toHaveLength(2)
    expect((await log(user))[1]).toMatchObject({ usage_estimated: true, status: "success" })
  })

  test("reported usage is used as is and not marked as estimated", async () => {
    await route({ id: "metered", input: 1000 })
    const user = await db.seedUser({ creditsDt: 10 })
    await (await chat(user, { stream: true })).text()
    await db.settled(user.id, 1)
    expect((await log(user))[0]).toMatchObject({ input_tokens: 10, output_tokens: 1000, usage_estimated: false, status: "success" })
  })

  test.each(["disconnect_mid_stream", "error_mid_stream"])("gate 7: %s is a failure the client can see", async (scenario) => {
    await route(scenario)
    const user = await db.seedUser({ creditsDt: 10 })
    const res = await chat(user, { stream: true })
    const text = await res.text().catch(() => "connection error")
    const debits = await db.settled(user.id, 1)
    const [row] = await log(user)
    expect(row!.status).toBe("failure")
    expect(row!.output_tokens).toBeGreaterThan(0)
    expect(text).toContain("first")
    expect(text).toContain('"code":"stream_interrupted"')
    expect(text).not.toContain('"finish_reason":"stop"')
    expect(debits).toHaveLength(1)
    expect(sum(debits)).toBeLessThan(0.01)
  })

  test.each([true, false])("gate 8: nothing is debited or held when every upstream fails (stream: %p)", async (stream) => {
    await route("server_error_500", "rate_limited_429")
    const user = await db.seedUser({ creditsDt: 1 })
    const res = await chat(user, { stream })
    expect(await res.text()).toContain("upstream_unavailable")
    expect(await db.settled(user.id)).toHaveLength(0)
    expect(await balance(user)).toBe(1)
    // Nothing is still held: the full balance is spendable at once.
    await route("metered")
    expect((await chat(user, { max_tokens: 1000 })).status).toBe(200)
    await db.settled(user.id, 1)
  })

  test.each([true, false])("gate 9: a 429 followed by a working fallback is billed once (stream: %p)", async (stream) => {
    await route("rate_limited_429", "metered")
    const user = await db.seedUser({ creditsDt: 10 })
    const res = await chat(user, { stream })
    expect(res.status).toBe(200)
    await res.text()
    const debits = await db.settled(user.id, 1)
    expect(fake.requests).toHaveLength(2)
    expect(debits.map((d) => d.amount_dt)).toEqual([-ANSWER_DT])
  })

  test("G-18: tiny requests are never free", async () => {
    await route({ id: "ok_nonstream", output: 0.01 })
    const user = await db.seedUser({ creditsDt: 1 })
    for (let i = 0; i < 20; i++) expect((await chat(user)).status).toBe(200)
    const debits = await db.settled(user.id, 20)
    expect(debits).toHaveLength(20)
    expect(debits.every((d) => d.amount_dt < 0)).toBe(true)
  })

  test("G-19: the portal shows the enforced balance to customers and nothing to free users", async () => {
    const { issueSession } = await import("../../src/lib/session")
    await route("metered")
    const read = async (user: SeedUser) => {
      const cookie = `zen_session=${(await issueSession(user.id, "user")).token}`
      const get = async (path: string) => (await fetch(server.url + path, { headers: { Cookie: cookie } })).text()
      return { me: JSON.parse(await get("/user-api/me")), all: await get("/user-api/me") + await get("/user-api/credits") + await get("/user-api/billing/summary") }
    }
    const free = await db.seedUser({ creditsDt: 7.7777 })
    const hidden = await read(free)
    expect(hidden.all).not.toContain("7.7777")
    expect(hidden.me.remaining_credits_dt).toBeUndefined()
    expect(hidden.me.balance_visible).toBe(false)

    const customer = await db.seedUser({ creditsDt: 5 })
    await db.sql`UPDATE credit_transactions SET type = 'purchase' WHERE user_id = ${customer.id}`
    expect((await chat(customer)).status).toBe(200)
    await db.settled(customer.id, 1)
    // A usage row that was never debited must not change what is shown.
    await db.sql`INSERT INTO ai_requests (user_id, model_label, cost_usd, status) VALUES (${customer.id}, 'x', 1, 'success')`
    const shown = (await read(customer)).me
    expect(shown.remaining_credits_dt).toBe(await balance(customer))
    expect(shown.credit_balance_dt).toBe(await balance(customer))
    expect(shown.remaining_credits).toBeCloseTo((await balance(customer)) / 3, 5)
  })

  test.each([true, false])("a failure after settlement does not lose the answer or bill twice (stream: %p)", async (stream) => {
    await route("metered")
    const user = await db.seedUser({ creditsDt: 10 })
    const store = getAffinityStore()
    const set = store.set
    store.set = async () => { throw new Error("injected: affinity store down") }
    try {
      const res = await chat(user, { stream }, { headers: { ...bearerHeader(user.rawApiKey), "Content-Type": "application/json", "x-session-id": crypto.randomUUID() } })
      expect(res.status).toBe(200)
      expect(await res.text()).toContain("token")
    } finally {
      store.set = set
    }
    expect(await db.settled(user.id, 1)).toHaveLength(1)
    expect(await db.sql`SELECT id FROM credit_reservations WHERE user_id = ${user.id} AND status = 'active'`).toHaveLength(0)
  })

  test("parallel tool calls keep separate indexes in the stream", async () => {
    await route("two_tools")
    const user = await db.seedUser({ creditsDt: 10 })
    const text = await (await chat(user, {
      stream: true,
      tools: ["read", "list"].map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } })),
    })).text()
    const calls = text.split("\n").filter((line) => line.startsWith("data: {"))
      .flatMap((line) => JSON.parse(line.slice(6)).choices?.[0]?.delta?.tool_calls ?? [])
    expect(calls.map((call: any) => [call.index, call.function.name])).toEqual([[0, "read"], [1, "list"]])
    await db.settled(user.id, 1)
  })

  for (const stream of [false, true]) {
    test(`G-17: cached input is recorded, and billed at the cached price when there is one (stream=${stream})`, async () => {
      await route({ id: "cached_input", input: 100, output: 100 })
      const run = async () => {
        const user = await db.seedUser({ creditsDt: 10 })
        const text = await (await chat(user, { stream })).text()
        expect(text).toContain('"cached_tokens":800')
        const [debit] = await db.settled(user.id, 1)
        const [row] = await log(user)
        expect([row!.input_tokens, row!.cached_tokens, row!.output_tokens]).toEqual([1000, 800, 100])
        const [month] = await db.sql`SELECT total_cached_tokens FROM monthly_usage WHERE user_id = ${user.id}`
        expect(Number(month!.total_cached_tokens)).toBe(800)
        expect(-debit!.amount_dt).toBeCloseTo(Number(row!.cost_usd) * 3, 4)
        return Number(row!.cost_usd)
      }
      // No cached price: the normal price, (1000 + 100) tokens at $100 per million.
      expect(await run()).toBeCloseTo(0.11, 8)
      await db.sql`UPDATE models SET input_cache_read_price_per_1m = 10 WHERE model_id = 'cached_input'`
      expect(await run()).toBeCloseTo((200 * 100 + 800 * 10 + 100 * 100) / 1e6, 8)
    })
  }

  test("gate 14: every ledger equals its balance and no balance is negative", async () => {
    expect(await db.drift()).toEqual([])
    expect(await db.sql`SELECT user_id FROM user_credits WHERE balance_dt < 0`).toHaveLength(0)
  })
})
