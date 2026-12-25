#!/usr/bin/env bun
/**
 * Compare models on agent tasks, through the gateway, with a spending cap.
 *
 *   BENCH_API_KEY=... bun run bench:models --url https://your-gateway --models provider/model-a,provider/model-b --max-usd 2
 *
 * The key must belong to an admin: customers can only call the zen/ names.
 * It is read from the environment only, and is never printed or saved.
 *
 * The code that a model writes is executed on this computer, in a temporary
 * folder and without your environment variables. It is not a sandbox: run the
 * bench on a machine without anything precious, or in a container.
 */
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"
import { AGENT_TASKS, type AgentTask, type Project } from "../../bench/agent-tasks"
import { CREDIT_PACKAGES, DT_PER_USD } from "../../src/lib/credit-packs"

const MAX_TURNS = 15
const MAX_TOKENS = 4096

interface Price { input: number; output: number; cached: number }
interface Call { id: string; type: "function"; function: { name: string; arguments: string } }
interface Attempt { task: string; kind: string; passed: boolean; problem?: string; turns: number; tool_calls: number; tool_errors: number; seconds: number; first_token_ms: number; usd: number }

class CapReached extends Error {}

const tool = (name: string, description: string, properties: Record<string, string>) => ({
  type: "function",
  function: {
    name, description,
    parameters: { type: "object", properties: Object.fromEntries(Object.entries(properties).map(([key, text]) => [key, { type: "string", description: text }])), required: Object.keys(properties), additionalProperties: false },
  },
})

const TOOLS = [
  tool("list_files", "List every file of the project", {}),
  tool("read_file", "Read a file", { path: "Path from the project root" }),
  tool("write_file", "Create a file or replace all of its content", { path: "Path from the project root", content: "The whole content" }),
  tool("edit_file", "Replace a text that occurs exactly once in a file", { path: "Path from the project root", old_text: "The text to replace", new_text: "The text to put there" }),
  tool("run_tests", "Run the tests of the project", {}),
]

const SYSTEM = "You are a coding agent. Work on the project with the tools. Look at the files before you change them. When the job is done, answer in one short sentence, or with exactly what was asked."

/** Runs Bun in the project with an environment that holds nothing private. */
async function bun(dir: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  const keep = ["PATH", "Path", "SystemRoot", "TEMP", "TMP"]
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 20_000,
    env: Object.fromEntries(keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : []))),
  })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { ok: (await child.exited) === 0, output: (out + err).slice(-4000) }
}

function open(dir: string): Project & { use(call: Call): Promise<string> } {
  const inside = (file: unknown) => {
    if (typeof file !== "string" || !file) throw new Error("path is missing")
    const full = path.resolve(dir, file)
    if (!full.startsWith(dir + path.sep)) throw new Error("this path is outside the project")
    return full
  }
  const read = (file: string) => (existsSync(inside(file)) ? readFileSync(inside(file), "utf8") : "")
  return {
    read,
    async run(code) {
      const file = `.check-${crypto.randomUUID()}.ts`
      await writeFile(path.join(dir, file), code)
      const { ok } = await bun(dir, ["run", file])
      await rm(path.join(dir, file))
      return ok
    },
    async use(call) {
      const args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>
      const text = (name: string) => {
        if (typeof args[name] !== "string") throw new Error(`${name} is missing`)
        return args[name] as string
      }
      switch (call.function.name) {
        case "list_files":
          return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((item) => item.isFile()).map((item) => path.relative(dir, path.join(item.parentPath, item.name)).replaceAll("\\", "/")).sort().join("\n")
        case "read_file":
          if (!existsSync(inside(args.path))) throw new Error("this file does not exist")
          return read(text("path"))
        case "write_file":
          await mkdir(path.dirname(inside(args.path)), { recursive: true })
          await writeFile(inside(args.path), text("content"))
          return "written"
        case "edit_file": {
          const before = read(text("path"))
          const count = before.split(text("old_text")).length - 1
          if (count !== 1) throw new Error(`old_text occurs ${count} times, it must occur once`)
          await writeFile(inside(args.path), before.replace(text("old_text"), () => text("new_text")))
          return "edited"
        }
        case "run_tests": {
          const { ok, output } = await bun(dir, ["test"])
          return `${ok ? "The tests pass." : "The tests fail."}\n${output}`
        }
        default:
          throw new Error(`there is no tool named ${call.function.name}`)
      }
    },
  }
}

export interface BenchOptions { url: string; key: string; models: string[]; maxUsd: number; tasks?: AgentTask[]; print?: (line: string) => void }

export async function compareModels(options: BenchOptions) {
  const print = options.print ?? console.log
  const auth = { Authorization: `Bearer ${options.key}`, "Content-Type": "application/json" }
  const base = options.url.replace(/\/$/, "")
  const listed = await fetch(`${base}/v1/models`, { headers: auth })
  if (!listed.ok) throw new Error(`The gateway answered HTTP ${listed.status} to /v1/models. Check the address and the key.`)
  const known = ((await listed.json()) as { data: Array<{ id: string; pricing?: Price }> }).data
  const prices = new Map(options.models.map((id) => {
    const model = known.find((item) => item.id === id)
    if (!model) throw new Error(`${id} is not an enabled model. With an admin key, the choice is: ${known.filter((item) => item.pricing).map((item) => item.id).join(", ") || "none"}`)
    if (!model.pricing || (model.pricing.input <= 0 && model.pricing.output <= 0)) throw new Error(`${id} has no price in the admin panel, so its cost cannot be measured or capped.`)
    return [id, model.pricing] as const
  }))
  let spent = 0

  /** One answer of the model. Refuses to start a request that could pass the cap. */
  async function ask(model: string, session: string, messages: unknown[]) {
    const price = prices.get(model)!
    const body = JSON.stringify({ model, messages, tools: TOOLS, max_tokens: MAX_TOKENS, stream: true, stream_options: { include_usage: true } })
    // Two characters per token is more than any tokenizer needs for this text.
    const worst = ((body.length / 2) * price.input + MAX_TOKENS * price.output) / 1e6
    if (spent + worst > options.maxUsd) throw new CapReached()
    const start = performance.now()
    // Without its own session, the same prompt would stay with the first model that got it.
    const headers = { ...auth, "x-session-id": session }
    let res = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers, body, signal: AbortSignal.timeout(300_000) })
    for (let i = 0; i < 3 && (res.status === 429 || res.status === 503); i++) {
      await res.body?.cancel()
      await Bun.sleep(Math.min(30, Number(res.headers.get("retry-after")) || 5) * 1000)
      res = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers, body, signal: AbortSignal.timeout(300_000) })
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${((await res.json().catch(() => null)) as any)?.error?.code ?? ""}`.trim())
    let content = "", first = 0, buffer = "", failure = ""
    let usage: any
    const calls: Call[] = []
    const decoder = new TextDecoder()
    try {
      for await (const chunk of res.body! as unknown as AsyncIterable<Uint8Array>) {
        first ||= performance.now() - start
        buffer += decoder.decode(chunk, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop()!
        for (const line of lines) {
          if (!line.startsWith("data: ") || line.includes("[DONE]")) continue
          const data = JSON.parse(line.slice(6))
          if (data.error) failure = data.error.code ?? data.error.message ?? "stream error"
          if (data.usage) usage = data.usage
          const delta = data.choices?.[0]?.delta
          if (delta?.content) content += delta.content
          for (const part of delta?.tool_calls ?? []) {
            const call = (calls[part.index ?? 0] ??= { id: "", type: "function", function: { name: "", arguments: "" } })
            if (part.id) call.id = part.id
            if (part.function?.name) call.function.name += part.function.name
            if (part.function?.arguments) call.function.arguments += part.function.arguments
          }
        }
      }
    } finally {
      // Without a usage report, count the worst case rather than nothing.
      const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0
      spent += usage ? ((usage.prompt_tokens - cached) * price.input + cached * price.cached + usage.completion_tokens * price.output) / 1e6 : worst
    }
    if (failure) throw new Error(failure)
    if (res.headers.get("x-zen-model-substituted") === "true") throw new Error(`answered by ${res.headers.get("x-zen-model")}`)
    return { content, calls: calls.filter(Boolean), first: first || performance.now() - start }
  }

  async function attempt(model: string, task: AgentTask): Promise<Attempt> {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "zen-bench-")))
    const start = performance.now(), before = spent, session = `bench-${crypto.randomUUID()}`
    const result: Attempt = { task: task.id, kind: task.kind, passed: false, turns: 0, tool_calls: 0, tool_errors: 0, seconds: 0, first_token_ms: 0, usd: 0 }
    try {
      for (const [file, content] of Object.entries(task.files)) {
        await mkdir(path.dirname(path.join(dir, file)), { recursive: true })
        await writeFile(path.join(dir, file), content)
      }
      const project = open(dir)
      const messages: unknown[] = [{ role: "system", content: SYSTEM }, { role: "user", content: task.prompt }]
      let answer: string | undefined
      while (answer === undefined && result.turns < MAX_TURNS) {
        const reply = await ask(model, session, messages)
        result.turns++
        result.first_token_ms += reply.first
        messages.push({ role: "assistant", content: reply.content || null, ...(reply.calls.length ? { tool_calls: reply.calls } : {}) })
        if (!reply.calls.length) answer = reply.content
        for (const call of reply.calls) {
          result.tool_calls++
          const content = await project.use(call).catch((err: Error) => {
            result.tool_errors++
            return `Error: ${err instanceof SyntaxError ? "the arguments are not valid JSON" : err.message}`
          })
          messages.push({ role: "tool", tool_call_id: call.id, content })
        }
      }
      result.passed = answer !== undefined && (await task.check(project, answer))
      if (!result.passed) result.problem = answer === undefined ? `not finished after ${MAX_TURNS} turns` : "wrong result"
    } catch (err) {
      if (err instanceof CapReached) throw err
      result.problem = err instanceof Error ? err.message : String(err)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
    result.seconds = (performance.now() - start) / 1000
    result.first_token_ms = Math.round(result.first_token_ms / Math.max(1, result.turns))
    result.usd = spent - before
    return result
  }

  const tasks = options.tasks ?? AGENT_TASKS
  const results = new Map<string, Attempt[]>(options.models.map((model) => [model, []]))
  let capped = false
  // Task by task, so that a cap cuts every model at about the same place.
  run: for (const task of tasks) {
    for (const model of options.models) {
      try {
        const result = await attempt(model, task)
        results.get(model)!.push(result)
        print(`${result.passed ? "PASS" : "FAIL"} ${task.id} ${model} ${result.seconds.toFixed(1)} s $${result.usd.toFixed(5)}${result.problem ? ` (${result.problem})` : ""}`)
      } catch (err) {
        if (!(err instanceof CapReached)) throw err
        capped = true
        break run
      }
    }
  }

  const average = (list: number[]) => (list.length ? list.reduce((sum, item) => sum + item, 0) / list.length : 0)
  const summary = [...results].map(([model, list]) => {
    const usd = average(list.map((item) => item.usd))
    const calls = list.reduce((sum, item) => sum + item.tool_calls, 0)
    const errors = list.reduce((sum, item) => sum + item.tool_errors, 0)
    return {
      model, tasks: list.length,
      success_rate: average(list.map((item) => Number(item.passed))),
      tool_calls: calls, tool_errors: errors,
      seconds_per_task: average(list.map((item) => item.seconds)),
      first_token_ms: Math.round(average(list.map((item) => item.first_token_ms))),
      usd_per_task: usd, dt_per_task: usd * DT_PER_USD,
      tasks_per_pack: Object.fromEntries(CREDIT_PACKAGES.map((pack) => [`${pack.dt} DT`, usd ? Math.floor(pack.dt / (usd * DT_PER_USD)) : null])),
    }
  })
  return { capped, spent_usd: spent, max_usd: options.maxUsd, planned_tasks: tasks.length, summary, results: Object.fromEntries(results) }
}

export function table(report: Awaited<ReturnType<typeof compareModels>>): string {
  const packs = CREDIT_PACKAGES.map((pack) => `${pack.dt} DT`)
  return [
    `| Model | Tasks | Success | Tool errors | First token | Time per task | USD per task | DT per task | ${packs.map((pack) => `Tasks for ${pack}`).join(" | ")} |`,
    `|${"---|".repeat(8 + packs.length)}`,
    ...report.summary.map((row) => `| ${[
      row.model, `${row.tasks}/${report.planned_tasks}`, `${Math.round(row.success_rate * 100)}%`, `${row.tool_errors}/${row.tool_calls}`, `${row.first_token_ms} ms`,
      `${row.seconds_per_task.toFixed(1)} s`, row.usd_per_task.toFixed(5), row.dt_per_task.toFixed(5), ...packs.map((pack) => row.tasks_per_pack[pack] ?? "-"),
    ].join(" | ")} |`),
  ].join("\n")
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { url: { type: "string" }, models: { type: "string" }, "max-usd": { type: "string" }, out: { type: "string", default: "bench-results.json" } } })
    const maxUsd = Number(values["max-usd"]), key = process.env.BENCH_API_KEY
    if (!values.url || !values.models || !(maxUsd > 0) || !key) {
      throw new Error("Usage: BENCH_API_KEY=... bun run bench:models --url <gateway> --models <provider/model,...> --max-usd <amount> [--out <file>]")
    }
    const report = await compareModels({ url: values.url, key, models: values.models.split(",").map((item) => item.trim()).filter(Boolean), maxUsd })
    await writeFile(values.out!, JSON.stringify({ date: new Date().toISOString(), ...report }, null, 2))
    console.log(`\n${table(report)}\n\nSpent $${report.spent_usd.toFixed(4)} of $${maxUsd}. Details: ${values.out}`)
    if (report.capped) console.log("The spending cap stopped the bench: compare the models only on the tasks that they all did.")
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
