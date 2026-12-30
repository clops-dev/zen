/** G-08, G-12: every row of docs/api-errors.md, for JSON and for streaming clients. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { bearerHeader, startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeUpstream, type FakeUpstream } from "../harness/fake-upstream"
import { setSql, resetSql } from "../../src/lib/db"
import { modelHealthCache } from "../../src/lib/routing"
import { invalidateActiveUserCache } from "../../src/lib/active-user"

describe("error contract", () => {
  let db: TestDb
  let fake: FakeUpstream
  let server: TestServer
  let provider: { id: string }

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    fake = await startFakeUpstream()
    server = await startTestServer()
    provider = await db.seedProvider({ fakeUpstreamUrl: fake.url })
    for (const tier of ["trivial", "simple", "medium", "complex"] as const) {
      await db.seedModel({ providerId: provider.id, modelId: "fake/ok", tier, contextWindow: 100_000 })
    }
  })

  afterAll(async () => {
    resetSql()
    await server?.stop()
    await fake?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    fake.use("ok_nonstream")
    modelHealthCache.clear()
    await db.sql`DELETE FROM model_health`
    await db.sql`UPDATE providers SET healthy = true, health_state = 'HEALTHY', consecutive_failures = 0, cooldown_until = NULL WHERE id = ${provider.id}`
  })

  const chat = (key: string, stream: boolean, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    fetch(server.url + "/v1/chat/completions", {
      method: "POST",
      headers: { ...bearerHeader(key), "Content-Type": "application/json", ...(stream ? { Accept: "text/event-stream" } : {}), ...headers },
      body: JSON.stringify({ model: "nezcode/auto", messages: [{ role: "user", content: "hello" }], stream, ...body }),
    })

  async function check(res: Response, status: number, code: string) {
    expect(res.headers.get("content-type")).toContain("application/json")
    const body = (await res.json()) as { error: Record<string, unknown> }
    expect({ status: res.status, code: body.error.code }).toEqual({ status, code })
    expect(typeof body.error.message).toBe("string")
    expect(typeof body.error.type).toBe("string")
    if (status === 429 || status === 503) expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1)
    if (status === 402) expect(body.error.top_up_url).toMatch(/^https?:\/\/.+\/nezcode\/app\/credits$/)
    return body.error
  }

  for (const stream of [false, true]) {
    describe(stream ? "streaming client" : "JSON client", () => {
      test("invalid or revoked key", async () => {
        await check(await chat("zen_wrong", stream), 401, "invalid_api_key")
        await check(await chat("", stream, {}, { Authorization: "" }), 401, "invalid_api_key")
        const user = await db.seedUser()
        await db.sql`UPDATE api_keys SET revoked = true WHERE user_id = ${user.id}`
        await check(await chat(user.rawApiKey, stream), 401, "invalid_api_key")
      })

      test("balance used up, never paid", async () => {
        const user = await db.seedUser({ creditsDt: 0 })
        const error = await check(await chat(user.rawApiKey, stream), 402, "trial_finished")
        expect(JSON.stringify(error)).not.toMatch(/DT|\$/)
      })

      test("balance used up, paying customer", async () => {
        const user = await db.seedUser({ creditsDt: 0 })
        await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status) VALUES (${user.id}, 15, 'purchase', 'completed'), (${user.id}, -15, 'usage', 'completed')`
        await check(await chat(user.rawApiKey, stream), 402, "insufficient_credits")
      })

      test("a balance too small for the request is also a 402", async () => {
        const user = await db.seedUser({ creditsDt: 0.0004 })
        await db.sql`UPDATE models SET output_price_per_1m = 1000 WHERE provider_id = ${provider.id}`
        await check(await chat(user.rawApiKey, stream), 402, "trial_finished")
        await db.sql`UPDATE models SET output_price_per_1m = 0.001 WHERE provider_id = ${provider.id}`
      })

      test("email not verified", async () => {
        const user = await db.seedUser()
        await db.sql`UPDATE users SET verification_required = true WHERE id = ${user.id}`
        const error = await check(await chat(user.rawApiKey, stream), 403, "email_not_verified")
        expect(error.verify_url).toEndWith("/verify-email")
        await db.sql`UPDATE users SET email_verified = true WHERE id = ${user.id}`
        fake.use(stream ? "ok_stream" : "ok_nonstream")
        expect((await chat(user.rawApiKey, stream)).status).toBe(200)
      })

      test("too many requests", async () => {
        const user = await db.seedUser()
        const saved = process.env.GATEWAY_RATE_LIMIT_RPM_FREE
        process.env.GATEWAY_RATE_LIMIT_RPM_FREE = "2"
        try {
          const all = await Promise.all(Array.from({ length: 4 }, () => chat(user.rawApiKey, stream)))
          const refused = all.filter((res) => res.status === 429)
          expect(refused).toHaveLength(2)
          for (const res of refused) await check(res, 429, "rate_limited")
        } finally {
          if (saved === undefined) delete process.env.GATEWAY_RATE_LIMIT_RPM_FREE
          else process.env.GATEWAY_RATE_LIMIT_RPM_FREE = saved
        }
      })

      test("upstreams unavailable, without internal details", async () => {
        const user = await db.seedUser()
        for (const scenario of ["server_error_500", "rate_limited_429", "payment_required_402"]) {
          fake.use(scenario)
          const error = await check(await chat(user.rawApiKey, stream), 503, "upstream_unavailable")
          expect(JSON.stringify(error)).not.toMatch(/fake|admin|provider_name|401/)
          modelHealthCache.clear()
          await db.sql`DELETE FROM model_health`
        }
      })

      test("an outage of the only large model is not a 413", async () => {
        const user = await db.seedUser()
        const small = await db.seedModel({ providerId: provider.id, modelId: "fake/small", tier: "simple", contextWindow: 9_000, supportsTools: false })
        const long = { messages: [{ role: "user", content: "word ".repeat(20_000) }] }
        try {
          await db.sql`UPDATE models SET enabled = true WHERE id = ${small}`
          await db.sql`
            INSERT INTO model_health (model_id, healthy, health_state, consecutive_failures, last_failure_at, cooldown_until)
            SELECT id, false, 'DOWN', 1, now(), now() + interval '60 seconds' FROM models WHERE model_id = 'fake/ok' AND provider_id = ${provider.id}`
          await check(await chat(user.rawApiKey, stream, long), 503, "upstream_unavailable")
          const tools = [{ type: "function", function: { name: "read", parameters: { type: "object", properties: {} } } }]
          await check(await chat(user.rawApiKey, stream, { tools }), 503, "upstream_unavailable")
        } finally {
          await db.sql`UPDATE models SET enabled = false WHERE id = ${small}`
        }
      })

      test("conversation really too long", async () => {
        const user = await db.seedUser()
        await check(await chat(user.rawApiKey, stream, { messages: [{ role: "user", content: "word ".repeat(150_000) }] }), 413, "context_length_exceeded")
        fake.use("context_too_long_400")
        await check(await chat(user.rawApiKey, stream), 413, "context_length_exceeded")
      })

      test("other refusals keep the same shape", async () => {
        const user = await db.seedUser()
        await check(await chat(user.rawApiKey, stream, { messages: [] }), 400, "invalid_payload")
        await check(await chat(user.rawApiKey, stream, { model: "nope" }), 404, "model_not_found")
        fake.use("bad_request_400")
        await check(await chat(user.rawApiKey, stream), 400, "upstream_rejected_request")
        await db.sql`UPDATE users SET credits_frozen = true WHERE id = ${user.id}`
        await check(await chat(user.rawApiKey, stream), 403, "credits_frozen")
      })
    })
  }

  test("G-20: embeddings are refused instead of invented", async () => {
    const user = await db.seedUser()
    const res = await fetch(server.url + "/v1/embeddings", {
      method: "POST", headers: { ...bearerHeader(user.rawApiKey), "Content-Type": "application/json" }, body: JSON.stringify({ input: "hello" }),
    })
    await check(res, 501, "not_implemented")
    const list = await fetch(server.url + "/v1/embedding-models", { headers: bearerHeader(user.rawApiKey) })
    expect(((await list.json()) as any).models).toEqual([])
  })

  test("a database error is not reported as a bad key", async () => {
    const user: SeedUser = await db.seedUser()
    invalidateActiveUserCache()
    await db.sql`ALTER TABLE subscriptions RENAME TO subscriptions_away`
    try {
      await check(await chat(user.rawApiKey, false), 503, "account_unavailable")
    } finally {
      await db.sql`ALTER TABLE subscriptions_away RENAME TO subscriptions`
      invalidateActiveUserCache()
    }
  })

  test("a picture inside the request reaches the provider, a link to one is refused", async () => {
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    const ask = (url: string) => ({ messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url } }] }] })
    const user = await db.seedUser()
    for (const stream of [false, true]) {
      fake.use(stream ? "ok_stream" : "ok_nonstream")
      const res = await chat(user.rawApiKey, stream, ask(`data:image/png;base64,${pixel}`))
      await res.text()
      expect(res.status).toBe(200)
      const sent = fake.lastRequest()!.body as { messages: { content: unknown }[] }
      expect(sent.messages.at(-1)!.content).toEqual([
        { type: "text", text: "what is this" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${pixel}` } },
      ])
      const before = fake.requests.length
      // The gateway must never open an address chosen by a customer
      for (const url of ["http://169.254.169.254/latest/meta-data", "https://example.com/a.png", "file:///etc/passwd", "data:text/html;base64,AAAA"]) {
        await check(await chat(user.rawApiKey, stream, ask(url)), 400, "invalid_image")
      }
      expect(fake.requests.length).toBe(before)
    }
  })

  test("G-23: images fit, larger bodies are refused before they are read", async () => {
    const user = await db.seedUser()
    const image = (bytes: number) => ({
      messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url: `data:image/png;base64,${"A".repeat(bytes)}` } }] }],
    })
    expect((await chat(user.rawApiKey, false, image(5 * 1024 * 1024))).status).not.toBe(413)
    const error = await check(await chat(user.rawApiKey, false, image(26 * 1024 * 1024)), 413, "request_too_large")
    expect(error.limit_bytes).toBe(25 * 1024 * 1024)
    const login = await fetch(server.url + "/v1/auth/login", { method: "POST", body: "x".repeat(2 * 1024 * 1024) })
    expect(login.status).toBe(413)
    // Without a Content-Length the size is counted while reading.
    const body = new ReadableStream({ start(ctrl) { for (let i = 0; i < 30; i++) ctrl.enqueue(new Uint8Array(1024 * 1024)); ctrl.close() } })
    const res = await fetch(server.url + "/v1/chat/completions", { method: "POST", headers: bearerHeader(user.rawApiKey), body, duplex: "half", keepalive: false } as RequestInit)
    expect(res.status).toBe(413)
  })

  test("G-23: metrics need the token", async () => {
    const saved = process.env.METRICS_BEARER_TOKEN
    const get = (token?: string) => fetch(server.url + "/metrics", { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    try {
      delete process.env.METRICS_BEARER_TOKEN
      expect((await get("undefined")).status).toBe(404)
      process.env.METRICS_BEARER_TOKEN = "metrics-token"
      expect((await get()).status).toBe(401)
      expect((await get("wrong")).status).toBe(401)
      const ok = await get("metrics-token")
      expect(ok.status).toBe(200)
      expect(await ok.text()).toContain("# TYPE")
    } finally {
      if (saved === undefined) delete process.env.METRICS_BEARER_TOKEN
      else process.env.METRICS_BEARER_TOKEN = saved
    }
  })

  test("a stream may last longer than the request deadline", async () => {
    const user = await db.seedUser()
    const saved = process.env.REQUEST_DEADLINE_MS
    process.env.REQUEST_DEADLINE_MS = "500"
    fake.use("steady_1500")
    try {
      const text = await (await chat(user.rawApiKey, true)).text()
      expect(text).not.toContain("stream_interrupted")
      expect(text.match(/"content":" tick"/g)).toHaveLength(15)
      expect(text.trim()).toEndWith("data: [DONE]")
    } finally {
      if (saved === undefined) delete process.env.REQUEST_DEADLINE_MS
      else process.env.REQUEST_DEADLINE_MS = saved
    }
  })
})
