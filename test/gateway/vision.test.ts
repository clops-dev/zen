import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { setSql } from "../../src/lib/db"
import app from "../../src/server"

// Which model answers stays hidden, and screenshots never stop an agent.

let db: TestDb
let customer: SeedUser
let admin: SeedUser
let sent = ""

const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    sent = await req.text()
    const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({
      id: "x", object: "chat.completion.chunk", created: 1, model: "secret-model",
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 } } : {}),
    })}\n\n`
    if (JSON.parse(sent).stream) return new Response(chunk({ content: "hello" }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    return Response.json({
      id: "x", object: "chat.completion", created: 1, model: "secret-model",
      choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
    })
  },
})

beforeAll(async () => {
  db = await createTestDb()
  setSql(db.sql as any)
  const provider = await db.seedProvider({ fakeUpstreamUrl: `http://127.0.0.1:${upstream.port}/v1`, name: "secret-provider" })
  await db.seedModel({ providerId: provider.id, modelId: "secret-model" })
  customer = await db.seedUser({ creditsDt: 10 })
  admin = await db.seedUser({ creditsDt: 10 })
  await db.sql`UPDATE users SET email_verified = true`
  await db.sql`UPDATE users SET role = 'admin' WHERE id = ${admin.id}`
})
afterAll(async () => {
  upstream.stop(true)
  await db.cleanup()
})

const TOOL = { type: "function", function: { name: "read", description: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

async function ask(opts: { user?: SeedUser; stream?: boolean; tools?: boolean; picture?: boolean }) {
  const res = await app.request("/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${(opts.user ?? customer).rawApiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "nezcode/auto", stream: opts.stream ?? true, ...(opts.tools === false ? {} : { tools: [TOOL] }),
      messages: [{ role: "user", content: [{ type: "text", text: crypto.randomUUID() }, ...(opts.picture ? [{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } }] : [])] }],
    }),
  })
  return { status: res.status, headers: res.headers, text: await res.text() }
}
const everything = (out: Awaited<ReturnType<typeof ask>>) => out.text + JSON.stringify([...out.headers])

describe("the model behind nezcode/auto", () => {
  for (const stream of [true, false]) {
    test(`is hidden from a customer and shown to an administrator (stream ${stream})`, async () => {
      const out = await ask({ stream })
      expect(out.status).toBe(200)
      expect(everything(out)).not.toContain("secret")
      expect(out.headers.get("x-zen-model")).toBe("nezcode/auto")
      expect(out.text).toContain('"model":"nezcode/auto"')
      expect((await ask({ stream, user: admin })).headers.get("x-zen-model")).toBe("secret-provider/secret-model")
    })
  }
})

describe("pictures", () => {
  test("reach a model that sees, and the answer says that it does", async () => {
    const out = await ask({ picture: true })
    expect(out.status).toBe(200)
    expect(out.headers.get("x-nezcode-vision")).toBe("1")
    expect(sent).toContain(PNG)
  })

  test("are replaced by a note when no model sees, so the agent goes on", async () => {
    await db.sql`UPDATE models SET supports_vision = false`
    const out = await ask({ picture: true })
    await db.sql`UPDATE models SET supports_vision = true`
    expect(out.status).toBe(200)
    expect(out.headers.get("x-nezcode-vision")).toBe("0")
    expect(sent).not.toContain(PNG)
    expect(sent).toContain("[A picture that cannot be shown here]")
  })

  test("in a normal chat are never dropped silently", async () => {
    await db.sql`UPDATE models SET supports_vision = false`
    const out = await ask({ picture: true, tools: false })
    await db.sql`UPDATE models SET supports_vision = true`
    expect(out.status).toBeGreaterThanOrEqual(400)
  })
})
