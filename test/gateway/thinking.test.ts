import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { setSql } from "../../src/lib/db"
import { catalog } from "../../src/lib/memo"
import app from "../../src/server"

// The thinking of a model: asked for, reported, and given back to it between two tool calls.

let db: TestDb
let user: SeedUser
let model = ""
let refuse = false
const sent: any[] = []

const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as any
    sent.push(body)
    if (refuse && (body.reasoning_effort || body.messages.some((m: any) => m.reasoning_content)))
      return Response.json({ error: { message: "Unsupported parameter: 'reasoning_effort'" } }, { status: 400 })
    const usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, completion_tokens_details: { reasoning_tokens: 40 } }
    if (!body.stream)
      return Response.json({
        id: "x", object: "chat.completion", created: 1, model: "m", usage,
        choices: [{ index: 0, message: { role: "assistant", reasoning_content: "hmm", content: "hello" }, finish_reason: "stop" }],
      })
    const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({
      id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage } : {}),
    })}\n\n`
    return new Response(chunk({ reasoning_content: "hmm" }, null) + chunk({ content: "hello" }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    })
  },
})

beforeAll(async () => {
  db = await createTestDb()
  setSql(db.sql as any)
  const provider = await db.seedProvider({ fakeUpstreamUrl: `http://127.0.0.1:${upstream.port}/v1` })
  model = await db.seedModel({ providerId: provider.id })
  user = await db.seedUser({ creditsDt: 10 })
  await db.sql`UPDATE users SET email_verified = true`
})
afterAll(async () => {
  upstream.stop(true)
  await db.cleanup()
})
beforeEach(() => {
  sent.length = 0
  refuse = false
})

const thinks = async (value: boolean) => {
  await db.sql`UPDATE models SET supports_reasoning = ${value} WHERE id = ${model}`
  catalog.clear()
}
const TOOL = { type: "function", function: { name: "read", description: "read", parameters: { type: "object", properties: {} } } }
const ask = async (extra: object = {}) => {
  const res = await app.request("/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${user.rawApiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "nezcode/auto", stream: true, tools: [TOOL], reasoning_effort: "high",
      messages: [
        { role: "user", content: crypto.randomUUID() },
        { role: "assistant", content: null, reasoning_content: "the file first", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "text" },
      ],
      ...extra,
    }),
  })
  return { status: res.status, text: await res.text() }
}

describe("thinking", () => {
  for (const stream of [true, false]) {
    test(`is asked for, given back and counted (stream ${stream})`, async () => {
      await thinks(true)
      const out = await ask({ stream })
      expect(out.status).toBe(200)
      expect(sent[0].reasoning_effort).toBe("high")
      expect(sent[0].messages[1].reasoning_content).toBe("the file first")
      expect(out.text).toContain('"reasoning_tokens":40')
      expect(out.text).toContain('"reasoning_content":"hmm"')
    })
  }

  test("is not asked of a model that does not think", async () => {
    await thinks(false)
    expect((await ask()).status).toBe(200)
    expect(sent[0].reasoning_effort).toBeUndefined()
    expect(sent[0].messages[1].reasoning_content).toBeUndefined()
  })

  test("an unknown level is ignored instead of refused", async () => {
    await thinks(true)
    expect((await ask({ reasoning_effort: "enormous" })).status).toBe(200)
    expect(sent[0].reasoning_effort).toBeUndefined()
  })

  test("a provider that refuses the field gets the same request without it", async () => {
    await thinks(true)
    refuse = true
    const out = await ask()
    expect(out.status).toBe(200)
    expect(sent).toHaveLength(2)
    expect(sent[1].reasoning_effort).toBeUndefined()
    expect(sent[1].messages[1].reasoning_content).toBeUndefined()
    expect(sent[1].messages[1].tool_calls).toHaveLength(1)
  })
})
