/** Which models a customer sees and may use: decided by the admin and the plan, checked on every request. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { startFakeUpstream, type FakeUpstream } from "../harness/fake-upstream"
import { bearerHeader, startTestServer, type TestServer } from "../harness/app-helpers"
import { resetSql, setSql } from "../../src/lib/db"
import { issueSession } from "../../src/lib/session"
import { catalog } from "../../src/lib/memo"

describe.skipIf(!process.env.TEST_DATABASE_URL)("models that customers choose", () => {
  let db: TestDb
  let fake: FakeUpstream
  let server: TestServer
  let free: SeedUser
  let paid: SeedUser
  let admin: SeedUser
  let auto: string
  let picked: string
  let cookie: string

  const list = async (who: SeedUser) =>
    (await (await fetch(server.url + "/v1/models", { headers: bearerHeader(who.rawApiKey) })).json()) as any
  const chat = (who: SeedUser, model: string | undefined, extra: Record<string, unknown> = {}) =>
    fetch(server.url + "/v1/chat/completions", {
      method: "POST",
      headers: { ...bearerHeader(who.rawApiKey), "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], ...extra }),
    })
  const code = async (res: Response) => ((await res.json()) as any).error.code
  const patch = (body: unknown) =>
    fetch(`${server.url}/admin-api/models/${picked}`, {
      method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
    })

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    fake = await startFakeUpstream()
    server = await startTestServer()
    free = await db.seedUser({ creditsDt: 1000 })
    paid = await db.seedUser({ creditsDt: 1000 })
    admin = await db.seedUser({ creditsDt: 1000, role: "admin" })
    await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status) VALUES (${paid.id}, 15, 'purchase', 'completed')`
    await db.sql`UPDATE user_credits SET balance_dt = balance_dt + 15 WHERE user_id = ${paid.id}`
    const provider = await db.seedProvider({ fakeUpstreamUrl: fake.url, name: "secret-supplier" })
    auto = await db.seedModel({ providerId: provider.id, modelId: "fake/auto", tier: "trivial", supportsTools: true })
    picked = await db.seedModel({ providerId: provider.id, modelId: "maker/strong-1", label: "Strong 1", tier: "complex", supportsTools: true, inputPricePer1M: 3, outputPricePer1M: 9 })
    await db.sql`DELETE FROM tier_routes WHERE model_id = ${picked}`
    cookie = `zen_session=${(await issueSession(admin.id, "admin", { mfa: true } as object)).token}`
  })

  beforeEach(async () => {
    await db.sql`UPDATE models SET enabled = true, customer_visible = (id = ${picked})`
    await db.sql`UPDATE providers SET enabled = true, healthy = true, health_state = 'HEALTHY', cooldown_until = NULL`
    await db.sql`DELETE FROM model_health`
    catalog.clear()
    fake.use("ok_nonstream")
  })

  afterAll(async () => {
    resetSql()
    await server?.stop()
    await fake?.stop()
    await db?.cleanup()
  })

  test("the list has the name and the maker, never the supplier, and is locked on the free plan", async () => {
    for (const [who, plan] of [[free, "free"], [paid, "paid"]] as const) {
      const body = await list(who)
      expect(body.plan).toBe(plan)
      const models = body.data.filter((item: any) => item.selectable)
      expect(models).toHaveLength(1)
      expect(models[0]).toMatchObject({ id: `nezcode/${picked}`, name: "Strong 1", provider: "maker", locked: plan === "free" })
      expect(JSON.stringify(body)).not.toContain("secret-supplier")
    }
  })

  test("a model is hidden until the admin offers it", async () => {
    await db.sql`UPDATE models SET customer_visible = false`
    expect((await list(paid)).data.some((item: any) => item.selectable)).toBe(false)
    expect(await code(await chat(paid, `nezcode/${picked}`))).toBe("model_not_found")
  })

  test("a paying customer gets exactly the chosen model, and its real name stays hidden", async () => {
    const res = await chat(paid, `nezcode/${picked}`)
    expect(res.status).toBe(200)
    expect((fake.lastRequest()!.body as any).model).toBe("maker/strong-1")
    const text = JSON.stringify([...res.headers]) + (await res.text())
    expect(text).not.toContain("secret-supplier")
    expect(text).not.toContain("maker/strong-1")
    expect((await chat(paid, "nezcode/auto")).status).toBe(200)
    expect((fake.lastRequest()!.body as any).model).toBe("fake/auto")
  })

  test("the free plan cannot get around the app", async () => {
    const before = fake.requests.length
    for (const model of [`nezcode/${picked}`, `NEZCODE/${picked.toUpperCase()}`, `zen/${picked}`, "nezcode/smart", "nezcode/fast", "zen/reasoning"]) {
      const res = await chat(free, model)
      expect(res.status).toBe(403)
      expect(await code(res)).toBe("plan_required")
    }
    expect(fake.requests.length).toBe(before)
    for (const model of ["nezcode/auto", "auto", "zen/auto", undefined]) expect((await chat(free, model)).status).toBe(200)
  })

  test("a purchase that is not completed does not open the choice", async () => {
    const user = await db.seedUser({ creditsDt: 100 })
    const [row] = await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status) VALUES (${user.id}, 15, 'purchase', 'pending') RETURNING id`
    expect((await chat(user, `nezcode/${picked}`)).status).toBe(403)
    await db.sql`UPDATE credit_transactions SET status = 'completed' WHERE id = ${row!.id}`
    expect((await chat(user, `nezcode/${picked}`)).status).toBe(200)
  })

  test("a model that is switched off stops at once", async () => {
    expect((await chat(paid, `nezcode/${picked}`)).status).toBe(200)
    await db.sql`UPDATE models SET enabled = false WHERE id = ${picked}`
    expect(await code(await chat(paid, `nezcode/${picked}`))).toBe("model_not_found")
    await db.sql`UPDATE models SET enabled = true`
    await db.sql`UPDATE providers SET enabled = false`
    expect(await code(await chat(paid, `nezcode/${picked}`))).toBe("model_not_found")
  })

  test("a chosen model that is down is never replaced by another", async () => {
    for (const stream of [false, true]) {
      await db.sql`DELETE FROM model_health`
      await db.sql`UPDATE providers SET healthy = true, health_state = 'HEALTHY', cooldown_until = NULL`
      catalog.clear()
      fake.reset()
      fake.use("server_error_500")
      const res = await chat(paid, `nezcode/${picked}`, { stream })
      expect(res.status).toBe(503)
      expect(await code(res)).toBe("model_unavailable")
      expect(fake.requests.every((item) => (item.body as any).model === "maker/strong-1")).toBe(true)
    }
  })

  test("the admin offers and withdraws a model without touching the rest", async () => {
    expect((await patch({ customer_visible: false })).status).toBe(200)
    const [row] = await db.sql`SELECT * FROM models WHERE id = ${picked}`
    expect(row).toMatchObject({ customer_visible: false, label: "Strong 1", enabled: true, supports_tools: true })
    expect(Number(row!.input_price_per_1m)).toBe(3)
    expect((await patch({ customer_visible: true })).status).toBe(200)
    expect((await list(paid)).data.some((item: any) => item.id === `nezcode/${picked}`)).toBe(true)
    expect((await patch({ label: "Strong 1" })).status).toBe(200)
    expect((await list(paid)).data.some((item: any) => item.id === `nezcode/${picked}`)).toBe(true)
  })
})
