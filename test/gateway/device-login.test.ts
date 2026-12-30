/** The device login contract (docs/device-login.md), over HTTP, against its fixtures. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { createTestDb, type TestDb } from "../harness/db-helpers"
import { startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeUpstream, type FakeUpstream } from "../harness/fake-upstream"
import { setSql, resetSql } from "../../src/lib/db"

const PASSWORD = "correct horse battery"
const BASE = "https://zencode.example.com"

/** Values that differ on every run. Their type and format are still checked. */
const VOLATILE: Record<string, RegExp> = {
  device_code: /^[A-Za-z0-9_-]{43}$/,
  user_code: /^[A-Z0-9]{4}-[A-Z0-9]{4}$/,
  verification_uri_complete: /^https:\/\/zencode\.example\.com\/device\?user_code=[A-Z0-9]{4}-[A-Z0-9]{4}$/,
  api_key: /^zen_[A-Za-z0-9_-]{20,}$/,
  email: /^\S+@\S+$/,
  at: /^\d{4}-\d\d-\d\dT[\d:.]+Z$/,
}

function mask(value: unknown, name = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => mask(item))
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item, key)]))
  if (name === "cost_dt") return typeof value
  const format = VOLATILE[name]
  return format ? (format.test(String(value)) ? `<${name}>` : `<bad ${name}: ${value}>`) : value
}

describe("device login", () => {
  let db: TestDb
  let server: TestServer
  let fake: FakeUpstream
  const saved = process.env.WEB_URL

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    server = await startTestServer()
    fake = await startFakeUpstream()
    fake.use("ok_nonstream")
    process.env.WEB_URL = BASE
    const provider = await db.seedProvider({ fakeUpstreamUrl: fake.url })
    for (const tier of ["trivial", "simple", "medium", "complex"] as const) {
      await db.seedModel({ providerId: provider.id, tier, inputPricePer1M: 100, outputPricePer1M: 100 })
    }
  })

  afterAll(async () => {
    if (saved === undefined) delete process.env.WEB_URL
    else process.env.WEB_URL = saved
    resetSql()
    await server?.stop()
    await fake?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    await db.sql`DELETE FROM device_auth_requests`
  })

  async function matches(name: string, res: Response) {
    const file = path.join(import.meta.dir, "../../docs/fixtures/device-login", `${name}.json`)
    const fixture = JSON.parse(await readFile(file, "utf8")) as { status: number; headers?: Record<string, string>; body: Record<string, any> }
    const body = (await res.json()) as Record<string, any>
    expect({ status: res.status, body: mask(body) }).toEqual({ status: fixture.status, body: mask(fixture.body) })
    for (const [key, value] of Object.entries(fixture.headers ?? {})) expect(res.headers.get(key)).toBe(value)
    return body
  }

  const start = () => fetch(server.url + "/v1/auth/device/start", { method: "POST" })
  const poll = (code: string) => fetch(`${server.url}/v1/auth/device/poll?device_code=${encodeURIComponent(code)}`)
  const form = (route: string, fields: Record<string, string>, cookie = "") =>
    fetch(server.url + route, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { cookie } })
  const cookies = (res: Response) => res.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ")
  /** Pretend that the last poll was long ago. */
  const wait = (code: string, seconds: number) =>
    db.sql`UPDATE device_auth_requests SET last_polled_at = last_polled_at - ${seconds} * interval '1 second' WHERE device_code = ${code}`

  /** What the person does in the browser, from the link in the terminal. */
  async function answer(userCode: string, decision: "approve" | "deny", user: { email: string }) {
    const link = `/device?user_code=${userCode}`
    const redirected = await fetch(server.url + link, { redirect: "manual" })
    const target = new URL(redirected.headers.get("location")!, server.url).searchParams.get("redirect")!
    const login = await form("/login", { email: user.email, password: PASSWORD, redirect: target })
    expect(login.headers.get("location")).toBe(link)
    const session = cookies(login)
    const page = await fetch(server.url + link, { headers: { cookie: session } })
    const csrf = (await page.text()).match(/name="csrf_token" value="([^"]+)"/)![1]!
    return form("/device/approve", { user_code: userCode, csrf_token: csrf, decision }, `${session}; ${cookies(page)}`)
  }

  test("start, pending, approve, read the account, revoke the key", async () => {
    const user = await db.seedUser({ password: PASSWORD, creditsDt: 1.5 })
    const started = await matches("start", await start())
    await matches("poll-pending", await poll(started.device_code))
    expect((await answer(started.user_code, "approve", user)).status).toBe(200)
    // The answer is ready, so it is given even to a client that polls early.
    const { api_key, email } = await matches("poll-approved", await poll(started.device_code))
    expect(email).toBe(user.email)
    await matches("poll-already-claimed", await poll(started.device_code))

    const auth = { Authorization: `Bearer ${api_key}` }
    const get = (route: string) => fetch(server.url + route, { headers: auth })
    const chat = () => fetch(server.url + "/v1/chat/completions", {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "nezcode/auto", messages: [{ role: "user", content: "hello" }] }),
    })
    expect((await chat()).status).toBe(200)
    await db.settled(user.id, 1)
    const trial = await matches("account-trial", await get("/v1/account"))
    expect(JSON.stringify(trial)).not.toContain("cost")

    await db.sql`UPDATE user_credits SET balance_dt = 0 WHERE user_id = ${user.id}`
    expect(await (await get("/v1/account")).json()).toMatchObject({ state: "trial_finished", label: "Trial finished", balance: null })
    await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status) VALUES (${user.id}, 15, 'purchase', 'completed')`
    expect(await (await get("/v1/account")).json()).toMatchObject({ state: "out_of_credits", balance: { dt: 0 } })
    await db.sql`UPDATE user_credits SET balance_dt = 15 WHERE user_id = ${user.id}`
    await matches("account-paid", await get("/v1/account"))

    await matches("logout-key", await fetch(server.url + "/v1/auth/logout-key", { method: "POST", headers: auth }))
    const gone = await get("/v1/account")
    expect(gone.status).toBe(401)
    expect(((await gone.json()) as any).error.code).toBe("invalid_api_key")
    // Only that key: the one seeded with the user still works.
    expect((await fetch(server.url + "/v1/account", { headers: { Authorization: `Bearer ${user.rawApiKey}` } })).status).toBe(200)
  })

  test("a person can refuse, and an approval cannot follow", async () => {
    const user = await db.seedUser({ password: PASSWORD })
    const started = await matches("start", await start())
    expect(await (await answer(started.user_code, "deny", user)).text()).toContain("Device refused")
    await matches("poll-denied", await poll(started.device_code))
    const page = await fetch(`${server.url}/device?user_code=${started.user_code}`, {
      headers: { cookie: cookies(await form("/login", { email: user.email, password: PASSWORD })) },
    })
    expect(await page.text()).not.toContain("csrf_token")
    expect(await db.sql`SELECT id FROM api_keys WHERE user_id = ${user.id} AND label LIKE '%device flow%'`).toHaveLength(0)
  })

  test("slow_down raises the interval by 5 seconds a time, up to 30, and a client that waits recovers", async () => {
    const { device_code } = (await (await start()).json()) as any
    await matches("poll-pending", await poll(device_code))
    await matches("poll-slow-down", await poll(device_code))
    const seen: number[] = []
    for (let i = 0; i < 6; i++) seen.push(((await (await poll(device_code)).json()) as any).interval)
    expect(seen).toEqual([15, 20, 25, 30, 30, 30])
    await wait(device_code, 30)
    expect(await (await poll(device_code)).json()).toMatchObject({ status: "pending", interval: 30 })
  })

  test("a client that respects the interval is never slowed down", async () => {
    const { device_code } = (await (await start()).json()) as any
    for (let i = 0; i < 5; i++) {
      expect(await (await poll(device_code)).json()).toMatchObject({ status: "pending", interval: 5 })
      await wait(device_code, 5)
    }
  })

  test("expired, unknown and missing codes", async () => {
    const { device_code } = (await (await start()).json()) as any
    await db.sql`UPDATE device_auth_requests SET expires_at = now() - interval '1 second'`
    await matches("poll-expired", await poll(device_code))
    await matches("poll-expired", await poll(device_code))
    await matches("poll-expired", await poll("unknown"))
    await matches("poll-invalid", await poll(""))
  })

  test("too many waiting logins from one address", async () => {
    await db.sql`DELETE FROM auth_rate_limits`
    for (let i = 0; i < 5; i++) expect((await start()).status).toBe(200)
    await matches("start-rate-limited", await start())
  })
})
