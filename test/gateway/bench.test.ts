/** The model bench against the real gateway and a scripted upstream: no real model is called. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { startTestServer, type TestServer } from "../harness/app-helpers"
import { setSql, resetSql } from "../../src/lib/db"
import { AGENT_TASKS } from "../../bench/agent-tasks"
import { compareModels, table } from "../../scripts/bench/compare-models"

type Step = [name: string, args: Record<string, string>]
const write = (path: string, content: string): Step => ["write_file", { path, content }]
const edit = (path: string, old_text: string, new_text: string): Step => ["edit_file", { path, old_text, new_text }]

/** What a model that knows its job does for each task. */
const SOLUTIONS: Record<string, { steps: Step[]; answer?: string }> = {
  "read-config": { steps: [["list_files", {}], ["read_file", { path: "src/defaults.ts" }]], answer: "4173" },
  "read-trace": { steps: [["read_file", { path: "src/weight.ts" }]], answer: "34" },
  "edit-json": { steps: [edit("config.json", `"timeoutMs": 5000`, `"timeoutMs": 30000`)] },
  "edit-feature": { steps: [write("src/slug.ts", `export const slugify = (text: string) => text.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")\n`)] },
  "multi-rename": { steps: [edit("src/user.ts", "getUser", "findUser"), edit("src/greet.ts", "import { getUser }", "import { findUser }"), edit("src/greet.ts", "getUser(id)", "findUser(id)"), edit("src/index.ts", "import { getUser }", "import { findUser }"), edit("src/index.ts", "getUser(id)", "findUser(id)")] },
  "multi-option": { steps: [edit("src/types.ts", "price: number", "price: number\n  currency?: string"), edit("src/format.ts", " DT`", ` \${order.currency ?? "DT"}\``), edit("src/report.ts", ` + " DT"`, ` + " " + (order.currency ?? "DT")`)] },
  "test-boundary": { steps: [["run_tests", {}], edit("src/page.ts", "number * size", "(number - 1) * size"), edit("src/page.ts", "start + size - 1", "start + size"), ["run_tests", {}]] },
  "test-two-causes": { steps: [write("src/parse.ts", `export function parse(line: string): Record<string, string> {\n  const out: Record<string, string> = {}\n  for (const part of line.split(";")) {\n    const at = part.indexOf("=")\n    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim()\n  }\n  return out\n}\n`), edit("src/merge.ts", "...b, ...a", "...a, ...b"), ["run_tests", {}]] },
  "tools-search": { steps: [["list_files", {}], ["read_file", { path: "logs/east.log" }], write("answer.txt", "east.log\n")] },
  "tools-create": { steps: [["read_file", { path: "SPEC.md" }], write("src/queue.ts", `export class Queue<T> {\n  private items: T[] = []\n  constructor(private max: number) {}\n  push(item: T) {\n    if (this.items.length >= this.max) throw new RangeError("full")\n    return this.items.push(item)\n  }\n  shift() { return this.items.shift() }\n}\n`), ["run_tests", {}]] },
}

describe("model bench", () => {
  let db: TestDb
  let server: TestServer
  let admin: SeedUser
  let upstream: ReturnType<typeof Bun.serve>
  const provider = "bench"
  let requests = 0

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    server = await startTestServer()
    upstream = Bun.serve({
      port: 0,
      async fetch(req) {
        requests++
        const body = (await req.json()) as any
        const task = AGENT_TASKS.find((item) => body.messages.some((message: any) => JSON.stringify(message.content ?? "").includes(JSON.stringify(item.prompt).slice(1, -1))))!
        const turn = body.messages.filter((message: any) => message.role === "assistant").length
        const good = body.model === "good"
        const step = good ? SOLUTIONS[task.id]!.steps[turn] : turn === 0 ? (["read_file", { path: "../../secret" }] as Step) : undefined
        const chunk = (delta: object, finish: string | null = null) =>
          `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 } } : {}) })}\n\n`
        const out = step
          ? chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${turn}`, type: "function", function: { name: step[0], arguments: JSON.stringify(step[1]) } }] }) + chunk({}, "tool_calls")
          : chunk({ role: "assistant", content: good ? (SOLUTIONS[task.id]!.answer ?? "Done.") : "Everything works now." }) + chunk({}, "stop")
        return new Response(out + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } })
      },
    })
    const { id } = await db.seedProvider({ fakeUpstreamUrl: `http://127.0.0.1:${upstream.port}/v1`, name: provider })
    await db.seedModel({ providerId: id, modelId: "good", inputPricePer1M: 1, outputPricePer1M: 5 })
    await db.seedModel({ providerId: id, modelId: "bad", inputPricePer1M: 1, outputPricePer1M: 5 })
    await db.seedModel({ providerId: id, modelId: "unpriced", inputPricePer1M: 0, outputPricePer1M: 0 })
    admin = await db.seedUser({ role: "admin", creditsDt: 1000 })
    process.env.GATEWAY_RATE_LIMIT_RPM = "0"
    process.env.GATEWAY_RATE_LIMIT_RPM_ADMIN = "0"
  })

  afterAll(async () => {
    delete process.env.GATEWAY_RATE_LIMIT_RPM
    delete process.env.GATEWAY_RATE_LIMIT_RPM_ADMIN
    resetSql()
    await server?.stop()
    await upstream?.stop(true)
    await db?.cleanup()
  })

  const run = (models: string[], maxUsd: number, key = admin.rawApiKey) =>
    compareModels({ url: server.url, key, models: models.map((model) => `${provider}/${model}`), maxUsd, print: () => {} })

  test("a good model solves every task, a bluffing one none, and the costs are those of the gateway", async () => {
    const report = await run(["good", "bad"], 5)
    const [good, bad] = report.summary
    expect(report.results[`${provider}/good`]!.filter((item) => !item.passed)).toEqual([])
    expect(good).toMatchObject({ tasks: 10, success_rate: 1, tool_errors: 0 })
    // Claims of success count for nothing, and reading outside the project is refused.
    expect(bad).toMatchObject({ tasks: 10, success_rate: 0, tool_calls: 10, tool_errors: 10 })
    // Two requests of 1000 + 100 tokens: 2 x (0.001 + 0.0005) USD.
    expect(bad!.usd_per_task).toBeCloseTo(0.003, 8)
    expect(bad!.tasks_per_pack["15 DT"]).toBe(1666)
    const [billed] = await db.sql`SELECT sum(cost_usd)::float AS usd FROM ai_requests WHERE user_id = ${admin.id}`
    expect(report.spent_usd).toBeCloseTo(billed!.usd, 5)
    expect(table(report)).toContain("| bench/good | 10/10 | 100% |")
    expect(JSON.stringify(report) + table(report)).not.toContain(admin.rawApiKey)
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith("zen-bench-"))).toEqual([])
  }, 60_000)

  test("the cap stops before the request that could pass it", async () => {
    const before = requests
    const none = await run(["good"], 0.001)
    expect(none).toMatchObject({ capped: true, spent_usd: 0 })
    expect(requests).toBe(before)
    const some = await run(["good"], 0.04)
    expect(some.capped).toBe(true)
    expect(some.summary[0]!.tasks).toBeGreaterThan(0)
    expect(some.spent_usd).toBeLessThanOrEqual(0.04)
  }, 60_000)

  test("models that cannot be measured are refused before anything is spent", async () => {
    const refusal = (models: string[], key?: string) => run(models, 1, key).then(() => "accepted", (err: Error) => err.message)
    expect(await refusal(["unpriced"])).toContain("no price")
    expect(await refusal(["missing"])).toContain("bench/good")
    // A customer key does not see the models behind nezcode/auto.
    expect(await refusal(["good"], (await db.seedUser()).rawApiKey)).toContain("not an enabled model")
  })

  test("the untouched projects fail their check", async () => {
    const report = await compareModels({
      url: server.url, key: admin.rawApiKey, models: [`${provider}/bad`], maxUsd: 1, print: () => {},
      tasks: AGENT_TASKS,
    })
    expect(report.results[`${provider}/bad`]!.every((item) => !item.passed && item.problem === "wrong result")).toBe(true)
  }, 60_000)
})
