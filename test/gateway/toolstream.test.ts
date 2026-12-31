import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { setSql } from "../../src/lib/db"
import { getAffinityStore } from "../../src/lib/affinity"
import { pickFor } from "../../src/lib/routing"
import app from "../../src/server"

// What the customer sees while the AI is writing a tool call.

const piece = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({
    id: "x", object: "chat.completion.chunk", created: 1, model: "m",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } } : {}),
  })}\n\n`
const call = (args: string, name?: string) =>
  piece({ tool_calls: [{ index: 0, ...(name ? { id: "t1", type: "function" } : {}), function: { ...(name ? { name } : {}), arguments: args } }] })

const tool = (name: string, properties: object) => ({ type: "function", function: { name, description: name, parameters: { type: "object", properties } } })
const WRITE = tool("write", { path: { type: "string" }, content: { type: "string" } })
const TODO = tool("todo", { items: { type: "array", items: { type: "string" } }, note: { type: "string" } })

let db: TestDb
let user: SeedUser
let calls = 0
let lastModel = ""
let script: { pieces: string[]; gap: number } = { pieces: [], gap: 0 }

const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    lastModel = JSON.parse(await req.text()).model
    calls++
    const now = script
    let open = true
    return new Response(new ReadableStream({
      async start(out) {
        for (const text of now.pieces) {
          if (!open) return
          out.enqueue(text)
          await Bun.sleep(now.gap)
        }
        if (open) out.close()
      },
      cancel() { open = false },
    }), { headers: { "content-type": "text/event-stream" } })
  },
})

beforeAll(async () => {
  db = await createTestDb()
  setSql(db.sql as any)
  const provider = await db.seedProvider({ fakeUpstreamUrl: `http://127.0.0.1:${upstream.port}/v1`, name: "fake" })
  await db.seedModel({ providerId: provider.id, modelId: "m" })
  await db.seedModel({ providerId: provider.id, modelId: "m2" })
  user = await db.seedUser({ creditsDt: 10 })
  await db.sql`UPDATE users SET email_verified = true`
})
afterAll(async () => {
  upstream.stop(true)
  await db.cleanup()
})

async function ask(tools: object[], next: typeof script) {
  script = next
  calls = 0
  const began = performance.now()
  const res = await app.request("/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${user.rawApiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "nezcode/auto", stream: true, tools, messages: [{ role: "user", content: crypto.randomUUID() }] }),
  })
  const seen: Array<{ at: number; args: string }> = []
  let name = ""
  let text = ""
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    const part = new TextDecoder().decode(bytes)
    text += part
    for (const line of part.split("\n")) {
      if (!line.startsWith("data: {")) continue
      for (const item of JSON.parse(line.slice(6)).choices?.[0]?.delta?.tool_calls ?? []) {
        name += item.function.name ?? ""
        seen.push({ at: performance.now() - began, args: item.function.arguments ?? "" })
      }
    }
  }
  return { status: res.status, text, name, seen, args: seen.map((item) => item.args).join(""), took: performance.now() - began }
}

const slow = (count: number) => [call('{"path":"a.ts","content":"', "write"), ...Array.from({ length: count }, () => call("line ")), call('"}'), piece({}, "tool_calls"), "data: [DONE]\n\n"]

describe("a tool call that takes long to write", () => {
  test("reaches the customer while it is written", async () => {
    const out = await ask([WRITE], { pieces: slow(20), gap: 30 })
    expect(out.status).toBe(200)
    expect(out.seen.length).toBeGreaterThan(10)
    expect(out.seen[0]!.at).toBeLessThan(out.took / 2)
    expect(out.name).toBe("write")
    expect(JSON.parse(out.args)).toEqual({ path: "a.ts", content: "line ".repeat(20) })
    expect(out.text).toContain('"finish_reason":"tool_calls"')
  })

  test("is not stopped by the limit for the first word, nor started again", async () => {
    // Longer than UPSTREAM_FIRST_TOKEN_TIMEOUT_MS of the tests (300 ms).
    for (const tools of [[WRITE], [WRITE, TODO]]) {
      const out = await ask(tools, { pieces: slow(20), gap: 40 })
      expect(out.status).toBe(200)
      expect(calls).toBe(1)
    }
    const pieces = [call('{"items":["', "todo"), ...Array.from({ length: 20 }, () => call("a")), call('"]}'), piece({}, "tool_calls"), "data: [DONE]\n\n"]
    const out = await ask([TODO], { pieces, gap: 40 })
    expect(out.status).toBe(200)
    expect(calls).toBe(1)
    expect(JSON.parse(out.args)).toEqual({ items: ["a".repeat(20)] })
  })

  test("says so when the AI stops in the middle", async () => {
    const out = await ask([WRITE], { pieces: slow(5).slice(0, 4), gap: 5 })
    expect(out.text).toContain("stream_interrupted")
    expect(calls).toBe(1)
  })
})

describe("arguments of a tool call", () => {
  const whole = (name: string, args: string) => ({ pieces: [call(args, name), piece({}, "tool_calls"), "data: [DONE]\n\n"], gap: 0 })

  test("a JSON file stays text", async () => {
    const args = { path: "package.json", content: JSON.stringify({ name: "demo", scripts: { test: "bun test" } }) }
    expect(JSON.parse((await ask([WRITE], whole("write", JSON.stringify(args)))).args)).toEqual(args)
    const note = { items: ["a"], note: '{"keep":"as text"}' }
    expect(JSON.parse((await ask([TODO], whole("todo", JSON.stringify(note)))).args)).toEqual(note)
  })

  test("a list that the model sent as text becomes a list", async () => {
    expect(JSON.parse((await ask([TODO], whole("todo", JSON.stringify({ items: '["a","b"]' })))).args)).toEqual({ items: ["a", "b"] })
  })

  test("a call without arguments is an empty object", async () => {
    expect(JSON.parse((await ask([WRITE], whole("write", ""))).args)).toEqual({})
  })
})

describe("one conversation", () => {
  const say = async (session: string, model: string, text: string) => {
    script = { pieces: [piece({ content: "ok" }), piece({}, "stop"), "data: [DONE]\n\n"], gap: 0 }
    await (await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${user.rawApiKey}`, "content-type": "application/json", "x-session-affinity": session },
      body: JSON.stringify({ model, stream: true, tools: [WRITE], messages: [{ role: "user", content: text }] }),
    })).text()
    return lastModel
  }

  test("stays on its model when its messages change, as after a compaction", async () => {
    const before = process.env.DETERMINISTIC_ROUTING
    delete process.env.DETERMINISTIC_ROUTING
    const first = await say("chat-a", "nezcode/auto", "start")
    const later: string[] = []
    for (let i = 0; i < 12; i++) {
      // Half of the time as another process, which has not seen this conversation.
      if (i % 2) await getAffinityStore().clear()
      later.push(await say("chat-a", "nezcode/auto", `another beginning ${i}`))
    }
    process.env.DETERMINISTIC_ROUTING = before
    expect(new Set([first, ...later]).size).toBe(1)
  })

  test("is spread by weight, and only the conversations of a lost model move", () => {
    const items = [{ model_row_id: "a", weight: 3 }, { model_row_id: "b", weight: 1 }, { model_row_id: "c", weight: 0 }]
    const chats = Array.from({ length: 4000 }, (_, i) => `chat-${i}`)
    const before = chats.map((chat) => pickFor(items, chat)!.model_row_id)
    const share = before.filter((id) => id === "a").length / chats.length
    expect(share).toBeGreaterThan(0.71)
    expect(share).toBeLessThan(0.79)
    expect(before).not.toContain("c")
    const more = [...items, { model_row_id: "d", weight: 1 }]
    chats.forEach((chat, i) => expect([before[i]!, "d"]).toContain(pickFor(more, chat)!.model_row_id))
  })
})
