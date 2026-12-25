/**
 * Administrator second factor, end to end against Postgres (G-05, G-16).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { startTestServer, type TestServer } from "../harness/app-helpers"
import { resetSql, setSql } from "../../src/lib/db"
import { env } from "../../src/lib/env"
import { issueSession } from "../../src/lib/session"
import { invalidateActiveUserCache } from "../../src/lib/active-user"
import { generateTotpCode, generateTotpSecret, hashRecoveryCode } from "../../src/lib/totp"
import app from "../../src/server"

const PASSWORD = "Password123!"

describe.skipIf(!process.env.TEST_DATABASE_URL)("administrator MFA", () => {
  let db: TestDb
  let server: TestServer
  const required = env.ADMIN_MFA_REQUIRED

  beforeAll(async () => {
    ;(env as { ADMIN_MFA_REQUIRED: boolean }).ADMIN_MFA_REQUIRED = true
    db = await createTestDb()
    setSql(db.sql)
    server = await startTestServer()
  })

  afterAll(async () => {
    ;(env as { ADMIN_MFA_REQUIRED: boolean }).ADMIN_MFA_REQUIRED = required
    resetSql()
    await server?.stop()
    await db?.cleanup()
  })

  async function post(path: string, body: unknown, cookie?: string) {
    return fetch(server.url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    })
  }

  const cookieOf = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? ""
  const me = (cookie: string) => fetch(server.url + "/admin-api/me", { headers: { Cookie: cookie } })

  /** An administrator who already uses a second factor. */
  async function enrolled(): Promise<SeedUser & { secret: string }> {
    const user = await db.seedUser({ role: "admin", password: PASSWORD, creditsDt: 0 })
    const secret = generateTotpSecret()
    await db.sql`INSERT INTO user_mfa (user_id, totp_secret, enabled) VALUES (${user.id}, ${secret}, true)`
    return { ...user, secret }
  }

  async function ticket(user: SeedUser): Promise<string> {
    const res = await post("/v1/auth/login", { email: user.email, password: PASSWORD })
    const body = (await res.json()) as any
    expect(body.mfa_ticket).toBeString()
    expect(res.headers.get("set-cookie")).toBeNull()
    return body.mfa_ticket
  }

  test("G-05: setup with only the password does not touch an enrolled account", async () => {
    const admin = await enrolled()
    const mfa_ticket = await ticket(admin)
    const res = await post("/v1/auth/mfa/setup", { mfa_ticket })
    const body = (await res.json()) as any
    expect(res.status).toBe(403)
    expect(body.secret).toBeUndefined()

    const [row] = await db.sql`SELECT totp_secret, enabled FROM user_mfa WHERE user_id = ${admin.id}`
    expect(row).toMatchObject({ totp_secret: admin.secret, enabled: true })
  })

  test("G-05: the full bypass (setup, then enable) reaches no admin session", async () => {
    const admin = await enrolled()
    const mfa_ticket = await ticket(admin)
    const setup = (await (await post("/v1/auth/mfa/setup", { mfa_ticket })).json()) as any
    const code = generateTotpCode(setup.secret ?? generateTotpSecret())
    const enable = await post("/v1/auth/mfa/enable", { mfa_ticket, code })
    expect(enable.status).toBeGreaterThanOrEqual(400)
    expect(enable.headers.get("set-cookie")).toBeNull()
  })

  test("G-05: enable cannot stand in for verify on an enrolled account", async () => {
    const admin = await enrolled()
    const mfa_ticket = await ticket(admin)
    const res = await post("/v1/auth/mfa/enable", { mfa_ticket, code: generateTotpCode(admin.secret) })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  test("G-05: re-enrolment with the current code keeps the old factor until the new one is proven", async () => {
    const admin = await enrolled()
    const mfa_ticket = await ticket(admin)
    const current_code = generateTotpCode(admin.secret)
    const setup = await post("/v1/auth/mfa/setup", { mfa_ticket, current_code })
    expect(setup.status).toBe(200)
    const next = (await setup.json()) as any

    // Abandoned here, the account must still be protected by the old secret.
    const [before] = await db.sql`SELECT totp_secret, enabled FROM user_mfa WHERE user_id = ${admin.id}`
    expect(before).toMatchObject({ totp_secret: admin.secret, enabled: true })

    const code = generateTotpCode(next.secret)
    expect((await post("/v1/auth/mfa/enable", { mfa_ticket, code })).status).toBe(403)
    const enable = await post("/v1/auth/mfa/enable", { mfa_ticket, code, current_code })
    expect(enable.status).toBe(200)
    expect((await me(cookieOf(enable))).status).toBe(200)

    const [after] = await db.sql`SELECT totp_secret, enabled FROM user_mfa WHERE user_id = ${admin.id}`
    expect(after).toMatchObject({ totp_secret: next.secret, enabled: true })
    const codes = await db.sql`SELECT code_hash FROM user_mfa_recovery_codes WHERE user_id = ${admin.id}`
    expect(codes.map((row) => row.code_hash).sort()).toEqual(next.recovery_codes.map(hashRecoveryCode).sort())
  })

  test("first enrolment still works and leads to the panel", async () => {
    const admin = await db.seedUser({ role: "admin", password: PASSWORD, creditsDt: 0 })
    const mfa_ticket = await ticket(admin)
    const setup = (await (await post("/v1/auth/mfa/setup", { mfa_ticket })).json()) as any
    const enable = await post("/v1/auth/mfa/enable", { mfa_ticket, code: generateTotpCode(setup.secret) })
    expect(enable.status).toBe(200)
    expect((await me(cookieOf(enable))).status).toBe(200)
  })

  test("the customer portal cannot replace an enrolled factor without its code either", async () => {
    const user = await db.seedUser({ password: PASSWORD, creditsDt: 0 })
    const secret = generateTotpSecret()
    await db.sql`INSERT INTO user_mfa (user_id, totp_secret, enabled) VALUES (${user.id}, ${secret}, true)`
    const cookie = `zen_session=${(await issueSession(user.id, "user")).token}`
    expect((await post("/user-api/mfa/setup", {}, cookie)).status).toBe(403)
    expect((await post("/user-api/mfa/setup", { current_code: generateTotpCode(secret) }, cookie)).status).toBe(200)
    const [row] = await db.sql`SELECT totp_secret, enabled FROM user_mfa WHERE user_id = ${user.id}`
    expect(row).toMatchObject({ totp_secret: secret, enabled: true })
  })

  test("a session that never proved a second factor reaches no admin route", async () => {
    // A live customer session whose owner is promoted, or a Google sign-in on
    // an administrator account, both end up in this state.
    const user = await db.seedUser({ password: PASSWORD, creditsDt: 0 })
    const cookie = `zen_session=${(await issueSession(user.id, "user")).token}`
    await db.sql`UPDATE users SET role = 'admin' WHERE id = ${user.id}`
    invalidateActiveUserCache(user.id)

    const routes = [...new Map(app.routes
      .filter((r) => r.path.startsWith("/admin-api/") && r.method !== "ALL" && !r.path.includes("*"))
      .map((r) => [`${r.method} ${r.path}`, r])).values()]
    expect(routes.length).toBeGreaterThan(50)

    const open: string[] = []
    for (const r of routes) {
      const path = r.path.replace(/:\w+/g, "00000000-0000-0000-0000-000000000000")
      const res = await fetch(server.url + path, {
        method: r.method,
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        ...(r.method === "GET" ? {} : { body: "{}" }),
      })
      if (res.status !== 401 && res.status !== 403) open.push(`${r.method} ${r.path} -> ${res.status}`)
    }
    expect(open).toEqual([])
  })

  test("the login form refuses an administrator", async () => {
    const admin = await enrolled()
    const res = await fetch(server.url + "/login", {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({ email: admin.email, password: PASSWORD }),
    })
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  const wrong = (secret: string, n: number) => {
    const near = [-60_000, -30_000, 0, 30_000, 60_000].map((d) => generateTotpCode(secret, Date.now() + d))
    const code = String(n).padStart(6, "0")
    return near.includes(code) ? "999999" : code
  }

  test("G-16: guesses are limited per ticket, even when sent in parallel", async () => {
    const admin = await enrolled()
    const mfa_ticket = await ticket(admin)
    const res = await Promise.all(
      Array.from({ length: 20 }, (_, i) => post("/v1/auth/mfa/verify", { mfa_ticket, totp_code: wrong(admin.secret, i) })),
    )
    const codes = res.map((r) => r.status)
    expect(codes.filter((s) => s === 401).length).toBeLessThanOrEqual(5)
    expect(codes.filter((s) => s === 429).length).toBeGreaterThanOrEqual(15)

    // The right code no longer helps on a burnt ticket, but a new ticket does.
    expect((await post("/v1/auth/mfa/verify", { mfa_ticket, totp_code: generateTotpCode(admin.secret) })).status).toBe(429)
    const fresh = await post("/v1/auth/mfa/verify", { mfa_ticket: await ticket(admin), totp_code: generateTotpCode(admin.secret) })
    expect(fresh.status).toBe(200)
  })

  test("G-16: guesses are limited per user across tickets and across endpoints", async () => {
    const admin = await enrolled()
    let checked = 0
    for (let i = 0; i < 6; i++) {
      const mfa_ticket = await ticket(admin)
      for (let j = 0; j < 4; j++) {
        const res = await post("/v1/auth/mfa/verify", { mfa_ticket, totp_code: wrong(admin.secret, i * 10 + j) })
        if (res.status === 401) checked++
      }
    }
    for (let i = 0; i < 5; i++) {
      const res = await post("/v1/auth/login", { email: admin.email, password: PASSWORD, totp_code: wrong(admin.secret, 500 + i) })
      if (res.status === 401) checked++
    }
    expect(checked).toBeLessThanOrEqual(10)
    const res = await post("/v1/auth/mfa/verify", { mfa_ticket: await ticket(admin), totp_code: generateTotpCode(admin.secret) })
    expect(res.status).toBe(429)
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0)
  })
})
