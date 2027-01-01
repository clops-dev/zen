/**
 * Crash recovery, provider keys, payments and limits, end to end.
 * Nothing here imports the fixed modules, so it also runs on older code.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { bearerHeader, startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeUpstream, type FakeUpstream } from "../harness/fake-upstream"
import { resetSql, setSql } from "../../src/lib/db"
import { addCredits, confirmPaymentDemand, rejectPaymentDemand } from "../../src/lib/credits"
import { issueSession } from "../../src/lib/session"

describe.skipIf(!process.env.TEST_DATABASE_URL)("operations", () => {
  let db: TestDb
  let fake: FakeUpstream
  let server: TestServer
  let cookie: string
  let admin: SeedUser

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    fake = await startFakeUpstream()
    server = await startTestServer()
    admin = await db.seedUser({ role: "admin", creditsDt: 100 })
    cookie = `zen_session=${(await issueSession(admin.id, "admin", { mfa: true } as object)).token}`
  })

  afterAll(async () => {
    resetSql()
    await server?.stop()
    await fake?.stop()
    await db?.cleanup()
  })

  const chat = (url: string, user: SeedUser, body: Record<string, unknown> = {}, signal?: AbortSignal) =>
    fetch(url + "/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { ...bearerHeader(user.rawApiKey), "Content-Type": "application/json" },
      body: JSON.stringify({ model: "nezcode/auto", messages: [{ role: "user", content: "hello" }], max_tokens: 1000, ...body }),
    })

  const adminPost = (path: string, body: unknown) =>
    fetch(server.url + path, {
      method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
    })

  async function only(modelId: string, extra: { contextWindow?: number; maxOutputTokens?: number } = {}) {
    await db.sql`DELETE FROM providers WHERE name LIKE 'fake-provider-%' OR name LIKE 'panel-%'`
    fake.reset()
    const provider = await db.seedProvider({ fakeUpstreamUrl: fake.url })
    await db.seedModel({ providerId: provider.id, modelId, tier: "trivial", inputPricePer1M: 1000, outputPricePer1M: 110, ...extra })
  }

  // -------------------------------------------------------------------------
  // Gate 11
  // -------------------------------------------------------------------------

  test("gate 11: a provider added in the admin panel serves requests with its real key", async () => {
    await db.sql`DELETE FROM providers WHERE name LIKE 'fake-provider-%'`
    fake.reset()
    const key = `test-key-${crypto.randomUUID()}`
    const provider = await adminPost("/admin-api/providers", {
      name: `panel-${Date.now()}`, base_url: `${fake.url}/v1`, api_key: key, provider_type: "openai-compatible", enabled: true,
    })
    expect(provider.status).toBe(200)
    const { id } = (await provider.json()) as { id: string }
    const model = await adminPost("/admin-api/models", { provider_id: id, model_id: "metered", output_price_per_1m: 1, enabled: true })
    expect(model.status).toBe(200)

    const [row] = await db.sql`SELECT api_key FROM providers WHERE id = ${id}`
    expect(row!.api_key).toStartWith("enc:v1:")

    const user = await db.seedUser({ creditsDt: 10 })
    const res = await chat(server.url, user)
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(fake.lastRequest()!.headers["authorization"]).toBe(`Bearer ${key}`)
    expect(text).not.toContain(key)

    // A plain text row from before encryption keeps working.
    await db.sql`UPDATE providers SET api_key = ${key} WHERE id = ${id}`
    expect((await chat(server.url, user)).status).toBe(200)
    expect(fake.lastRequest()!.headers["authorization"]).toBe(`Bearer ${key}`)
  })

  // -------------------------------------------------------------------------
  // Gate 13 and G-15
  // -------------------------------------------------------------------------

  test("gate 13: concurrent confirm and reject never both apply, 25 times", async () => {
    const user = await db.seedUser({ creditsDt: 0 })
    let confirmed = 0
    for (let i = 0; i < 25; i++) {
      const { transaction_id } = await addCredits(user.id, 5, "purchase", "pending")
      const results = await Promise.allSettled([
        confirmPaymentDemand(transaction_id, admin.id),
        rejectPaymentDemand(transaction_id, admin.id),
        confirmPaymentDemand(transaction_id, admin.id),
      ].sort(() => (i % 2 ? 1 : -1)))
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      const [row] = await db.sql`SELECT status FROM credit_transactions WHERE id = ${transaction_id}`
      if (row!.status === "completed") confirmed++
      const [credits] = await db.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`
      expect(Number(credits!.balance_dt)).toBe(confirmed * 5)
    }
  })

  test("G-15: a failure at any statement of addCredits changes nothing", async () => {
    for (let fail = 1; fail <= 4; fail++) {
      const user = await db.seedUser({ creditsDt: 0 })
      let count = 0
      const wrap = (target: any): any => new Proxy(target, {
        apply(fn, self, args) {
          if (++count === fail) return Promise.reject(new Error("injected failure"))
          return Reflect.apply(fn, self, args)
        },
        get(object, prop) {
          if (prop === "begin") return (run: (tx: any) => unknown) => object.begin((tx: any) => run(wrap(tx)))
          return object[prop]
        },
      })
      setSql(wrap(db.sql))
      await addCredits(user.id, 5, "admin_grant").catch(() => {})
      setSql(db.sql)
      const [row] = await db.sql`
        SELECT (SELECT COALESCE(SUM(amount_dt), 0) FROM credit_transactions WHERE user_id = ${user.id}) AS ledger,
               (SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}) AS balance
      `
      expect(Number(row!.ledger)).toBe(Number(row!.balance))
    }
  })

  test("G-15: a commit whose answer is lost is retried and credited once", async () => {
    const user = await db.seedUser({ creditsDt: 0 })
    let lost = 0
    // The connection drops after the first write (or transaction) succeeded.
    setSql(new Proxy(db.sql, {
      get(object: any, prop) {
        if (prop !== "begin") return object[prop]
        return async (run: any) => {
          const result = await object.begin(run)
          if (lost++ === 0) throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
          return result
        }
      },
      apply(fn: any, self, args) {
        const query = Reflect.apply(fn, self, args)
        if (!String(args[0]?.join?.("") ?? "").includes("INSERT INTO credit_transactions") || lost++ > 0) return query
        return query.then(() => { throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" }) })
      },
    }) as any)
    await addCredits(user.id, 5, "admin_grant")
    setSql(db.sql)
    expect(lost).toBeGreaterThan(1)
    const rows = await db.sql`SELECT amount_dt FROM credit_transactions WHERE user_id = ${user.id}`
    expect(rows).toHaveLength(1)
    const [credits] = await db.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`
    expect(Number(credits!.balance_dt)).toBe(5)
  })

  test("G-15: the same idempotency key credits once", async () => {
    const user = await db.seedUser({ creditsDt: 0 })
    const idempotencyKey = crypto.randomUUID()
    const options = { idempotencyKey } as object
    const results = await Promise.all(Array.from({ length: 5 }, () => addCredits(user.id, 5, "admin_grant", "completed", options)))
    expect(new Set(results.map((r) => r.transaction_id)).size).toBe(1)
    const [credits] = await db.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`
    expect(Number(credits!.balance_dt)).toBe(5)
  })

  // -------------------------------------------------------------------------
  // G-11
  // -------------------------------------------------------------------------

  test("G-11: customers can call only our models and see only nezcode/ names, administrators everything", async () => {
    await only("metered")
    const user = await db.seedUser({ creditsDt: 100 })
    for (const model of ["metered", "openai/gpt-4o", "zen/metered", "nezcode/metered", "default"]) {
      const res = await chat(server.url, user, { model })
      expect(res.status).toBe(404)
      expect(((await res.json()) as any).error.code).toBe("model_not_found")
    }
    for (const model of ["nezcode/auto", "NezCode/Auto", "auto", "zen/auto", "ZEN/Auto", undefined]) {
      expect((await chat(server.url, user, { model })).status).toBe(200)
    }
    // Everything but the automatic choice belongs to the paid plan, see customer-models.test.ts.
    for (const model of ["nezcode/fast", "zen/fast"]) expect((await chat(server.url, user, { model })).status).toBe(403)
    await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status) VALUES (${user.id}, 1, 'purchase', 'completed')`
    await db.sql`UPDATE user_credits SET balance_dt = balance_dt + 1 WHERE user_id = ${user.id}`
    for (const model of ["nezcode/fast", "zen/fast"]) expect((await chat(server.url, user, { model })).status).toBe(200)
    expect((await chat(server.url, admin, { model: "metered" })).status).toBe(200)

    const list = async (who: SeedUser) => {
      const res = await fetch(server.url + "/v1/models", { headers: bearerHeader(who.rawApiKey) })
      return ((await res.json()) as any).data.map((m: any) => m.id) as string[]
    }
    const ids = await list(user)
    expect(ids).toContain("nezcode/auto")
    expect(ids.filter((id) => !id.startsWith("nezcode/"))).toEqual([])
    expect((await list(admin)).some((id) => id.endsWith("/metered"))).toBe(true)
  })

  test("G-11: max_tokens is capped per model", async () => {
    const user = await db.seedUser({ creditsDt: 1000 })
    const asked = async () => {
      expect((await chat(server.url, user, { max_tokens: 5_000_000 })).status).toBe(200)
      return (fake.lastRequest()!.body as any).max_tokens
    }
    await only("metered", { contextWindow: 128_000 })
    expect(await asked()).toBe(32_000)
    await only("metered", { contextWindow: 20_000 })
    expect(await asked()).toBe(10_000)
    await only("metered", { contextWindow: 128_000, maxOutputTokens: 700 })
    expect(await asked()).toBe(700)
  })

  test("G-11: 32 parallel streams are served, a flood is not", async () => {
    await only("slow_first_token")
    const user = await db.seedUser({ creditsDt: 1000 })
    const many = await Promise.all(Array.from({ length: 32 }, () => chat(server.url, user, { stream: true })))
    await Promise.all(many.map((r) => r.text()))
    expect(many.filter((r) => r.status === 429)).toHaveLength(0)

    const flood = await Promise.all(Array.from({ length: 700 }, () =>
      chat(server.url, user, { messages: "invalid" }).then((r) => r.status)))
    expect(flood).toContain(429)
    expect(flood.filter((s) => s !== 429).length).toBeGreaterThan(500)
  })

  // -------------------------------------------------------------------------
  // Gate 10
  // -------------------------------------------------------------------------

  test("gate 10: a gateway killed before settlement is resolved after the restart, and logged", async () => {
    await only("endless")
    const user = await db.seedUser({ creditsDt: 10 })
    const root = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")

    async function boot() {
      const free = Bun.serve({ port: 0, fetch: () => new Response() })
      const port = free.port
      await free.stop(true)
      const child = Bun.spawn([process.execPath, "src/index.ts"], {
        cwd: root,
        env: { ...process.env, DATABASE_URL: db.url, PORT: String(port), RESERVATION_LEASE_MS: "1200", UPSTREAM_MAX_STREAM_DURATION_MS: "20000" },
        stdout: "pipe", stderr: "pipe",
      })
      const logs = { text: "" }
      for (const pipe of [child.stdout, child.stderr]) {
        void (async () => { for await (const part of pipe) logs.text += new TextDecoder().decode(part) })()
      }
      const url = `http://127.0.0.1:${port}`
      for (let i = 0; i < 200; i++) {
        if (await fetch(url + "/healthz").then((r) => r.ok, () => false)) return { child, url, logs }
        await Bun.sleep(100)
      }
      child.kill(9)
      throw new Error("gateway did not start: " + logs.text.slice(-1500))
    }

    const first = await boot()
    const stop = new AbortController()
    try {
      const res = await chat(first.url, user, { stream: true }, stop.signal)
      expect(res.status).toBe(200)
      const reader = res.body!.getReader()
      const until = Date.now() + 600
      while (Date.now() < until) await reader.read()
    } finally {
      first.child.kill(9)
      await first.child.exited
      stop.abort()
    }
    // Killed with the answer delivered and nothing billed.
    expect(await db.sql`SELECT id FROM credit_transactions WHERE user_id = ${user.id} AND type = 'usage'`).toHaveLength(0)

    const second = await boot()
    try {
      let debits: any[] = []
      for (let i = 0; i < 60 && debits.length === 0; i++) {
        await Bun.sleep(100)
        debits = await db.sql`SELECT amount_dt FROM credit_transactions WHERE user_id = ${user.id} AND type = 'usage'`
      }
      expect(debits).toHaveLength(1)
      expect(Number(debits[0].amount_dt)).toBeLessThan(0)
      expect(second.logs.text).toContain("credit reservation recovered: settled")
      const [row] = await db.sql`SELECT usage_estimated, output_tokens FROM ai_requests WHERE user_id = ${user.id}`
      expect(row!.usage_estimated).toBe(true)
      expect(row!.output_tokens).toBeGreaterThan(0)
    } finally {
      second.child.kill(9)
      await second.child.exited
    }
  }, 60_000)

  test("gate 14: every ledger equals its balance", async () => {
    expect(await db.drift()).toEqual([])
  })
})
