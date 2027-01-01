import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { setSql } from "../../src/lib/db"
import app from "../../src/server"

// Azure hosts are asked in the Responses format first. This one is as strict as the real one: a message with
// fields of the other format is refused, and the other format refuses thinking together with tools.

let db: TestDb
let user: SeedUser
let responses = true
const seen: { path: string; body: any }[] = []
const bad = (message: string) => Response.json({ error: { message, type: "invalid_request_error" } }, { status: 400 })

const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname.split("/v1/")[1]!
    const body = (await req.json()) as any
    seen.push({ path, body })
    if (path === "responses") {
      if (!responses) return bad("The requested operation is unsupported.")
      for (const [i, item] of body.input.entries()) {
        if ("tool_calls" in item || "reasoning_content" in item || "tool_call_id" in item) return bad(`Unknown parameter: 'input[${i}]'.`)
        if (item.role === "tool" || ("role" in item && item.content == null)) return bad(`Invalid value: 'input[${i}]'.`)
      }
      const calls = body.input.filter((item: any) => item.type === "function_call").map((item: any) => item.call_id)
      const results = body.input.filter((item: any) => item.type === "function_call_output").map((item: any) => item.call_id)
      if (calls.join() !== results.join()) return bad("No tool output found for function call.")
      const call = { type: "function_call", id: "fc_9", call_id: "call_9", name: "read", arguments: '{"a":1}' }
      const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15, output_tokens_details: { reasoning_tokens: 3 } }
      if (!body.stream) return Response.json({ id: "r", object: "response", model: "m", output: [{ type: "reasoning" }, call], usage })
      const events = [
        { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
        { type: "response.function_call_arguments.delta", output_index: 1, delta: call.arguments },
        { type: "response.completed", response: { id: "r", usage } },
      ]
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
    }
    if (body.reasoning_effort && body.tools) return bad("Function tools with this option are not supported here.")
    const chunk = { id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content: "hello" }, finish_reason: "stop" }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
  },
})

beforeAll(async () => {
  db = await createTestDb()
  setSql(db.sql as any)
  const provider = await db.seedProvider({ fakeUpstreamUrl: `http://127.0.0.1:${upstream.port}/openai.azure.com/openai` })
  const model = await db.seedModel({ providerId: provider.id })
  await db.sql`UPDATE models SET supports_reasoning = true WHERE id = ${model}`
  user = await db.seedUser({ creditsDt: 10 })
  await db.sql`UPDATE users SET email_verified = true`
})
afterAll(async () => {
  upstream.stop(true)
  await db.cleanup()
})
beforeEach(() => {
  seen.length = 0
  responses = true
})

const call = (id: string) => ({ id, type: "function", function: { name: "read", arguments: "{}" } })
const ask = async (stream: boolean) => {
  const res = await app.request("/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${user.rawApiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "nezcode/auto", stream, reasoning_effort: "medium",
      tools: [{ type: "function", function: { name: "read", description: "read", parameters: { type: "object", properties: {} } } }],
      messages: [
        { role: "system", content: "You help." },
        { role: "user", content: crypto.randomUUID() },
        { role: "assistant", content: "I look.", reasoning_content: "first", tool_calls: [call("c1"), call("c2")] },
        { role: "tool", tool_call_id: "c1", content: "one" },
        { role: "tool", tool_call_id: "c2", content: "two" },
      ],
    }),
  })
  return { status: res.status, text: await res.text() }
}

for (const stream of [true, false]) {
  test(`a conversation with tool calls goes on, with thinking and in one request (stream ${stream})`, async () => {
    const out = await ask(stream)
    expect(out.status).toBe(200)
    expect(seen.map((item) => item.path)).toEqual(["responses"])
    expect(seen[0]!.body.reasoning).toEqual({ effort: "medium" })
    expect(seen[0]!.body.store).toBe(false)
    expect(seen[0]!.body.input.slice(2)).toEqual([
      { role: "assistant", content: "I look." },
      { type: "function_call", call_id: "c1", name: "read", arguments: "{}" },
      { type: "function_call", call_id: "c2", name: "read", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "one" },
      { type: "function_call_output", call_id: "c2", output: "two" },
    ])
    expect(out.text).toContain("call_9")
    expect(out.text).toContain('"finish_reason":"tool_calls"')
    expect(out.text).toContain('"reasoning_tokens":3')
  })
}

test("a deployment without Responses answers without thinking instead of failing", async () => {
  responses = false
  const out = await ask(true)
  expect(out.status).toBe(200)
  expect(out.text).toContain("hello")
  expect(seen.map((item) => item.path)).toEqual(["responses", "chat/completions", "chat/completions"])
  expect(seen.at(-1)!.body.reasoning_effort).toBeUndefined()
  expect(seen.at(-1)!.body.messages[2].tool_calls).toHaveLength(2)
})
