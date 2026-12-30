/** G-09: signup, verification and password recovery, through the pages a customer uses. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createTestDb, type TestDb } from "../harness/db-helpers"
import { startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeMail, type FakeMail } from "../harness/fake-mail"
import { setSql, resetSql } from "../../src/lib/db"
import { generateTotpCode } from "../../src/lib/totp"
import { TERMS_VERSION } from "../../src/lib/terms"

describe("account pages", () => {
  let db: TestDb
  let server: TestServer
  let mail: FakeMail
  const logged: string[] = []
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error }
  const saved = { ...process.env }

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    mail = startFakeMail()
    server = await startTestServer()
    Object.assign(process.env, { RESEND_API_URL: mail.url, RESEND_API_KEY: "test-key", MAIL_FROM: "NezCode <no-reply@example.com>", WEB_URL: server.url, HIBP_ENABLED: "false" })
    for (const name of ["log", "info", "warn", "error"] as const) {
      console[name] = (...args: unknown[]) => void logged.push(args.map(String).join(" "))
    }
  })

  afterAll(async () => {
    Object.assign(console, original)
    for (const name of ["RESEND_API_URL", "RESEND_API_KEY", "MAIL_FROM", "WEB_URL", "HIBP_ENABLED"]) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
    resetSql()
    await server?.stop()
    await mail?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    mail.fail.status = 200
    await db.sql`DELETE FROM auth_rate_limits`
  })

  const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(server.url + path, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers })
  const cookieOf = (res: Response) => res.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ")
  const fresh = () => `person-${crypto.randomUUID().slice(0, 8)}@example.com`
  const signup = (email: string, headers: Record<string, string> = {}, password = "correct horse battery") =>
    form("/signup", { email, password, terms: TERMS_VERSION }, headers)
  const balance = async (email: string) =>
    Number((await db.sql`SELECT COALESCE(SUM(balance_dt), 0) AS n FROM user_credits c JOIN users u ON u.id = c.user_id WHERE u.email = ${email}`)[0]!.n)

  test("sign up, verify, log in, reset the password", async () => {
    const email = fresh()
    const created = await signup(email, { "accept-language": "fr-FR,fr;q=0.9" })
    expect(created.status).toBe(200)
    expect(await created.text()).toContain("Consultez votre boîte mail")
    expect(await balance(email)).toBe(0)
    const [user] = await db.sql`SELECT email_verified, verification_required, terms_version, terms_accepted_at, locale FROM users WHERE email = ${email}`
    expect(user).toMatchObject({ email_verified: false, verification_required: true, terms_version: TERMS_VERSION, locale: "fr" })
    expect(Date.now() - new Date(user!.terms_accepted_at).getTime()).toBeLessThan(60_000)
    expect(mail.inbox.at(-1)!.subject).toBe("Confirmez votre adresse email")

    // A mail scanner opens the link twice; the customer can still use it.
    const link = mail.link(email)
    expect(link).toStartWith(`${server.url}/verify-email?token=`)
    await fetch(link)
    expect((await fetch(link)).status).toBe(200)
    expect(await balance(email)).toBe(0)
    const token = new URL(link).searchParams.get("token")!
    expect((await form("/verify-email", { token })).status).toBe(200)
    expect(await balance(email)).toBe(1.5)
    expect((await form("/verify-email", { token })).status).toBe(400)
    expect(await balance(email)).toBe(1.5)

    const login = await form("/login", { email, password: "correct horse battery" })
    expect(login.status).toBe(303)
    expect(login.headers.get("location")).toBe("/nezcode/app/dashboard")
    const cookie = cookieOf(login)
    expect((await fetch(server.url + "/user-api/me", { headers: { cookie } })).status).toBe(200)

    expect((await form("/forgot-password", { email }, { "accept-language": "en" })).status).toBe(200)
    expect(mail.inbox.at(-1)!.subject).toBe("Reset your password")
    const reset = mail.link(email)
    expect(await (await fetch(reset)).text()).toContain("Choose a new password")
    const secret = new URL(reset).searchParams.get("token")!
    expect((await form("/reset-password", { token: secret, password: "short" })).status).toBe(400)
    const done = await form("/reset-password", { token: secret, password: "another long password" })
    expect(await done.text()).toContain("Your password is changed")
    expect((await form("/reset-password", { token: secret, password: "a third long password" })).status).toBe(400)

    // The old password and the old session are gone.
    expect((await fetch(server.url + "/user-api/me", { headers: { cookie } })).status).toBe(401)
    expect((await form("/login", { email, password: "correct horse battery" })).status).toBe(401)
    expect((await form("/login", { email, password: "another long password" })).status).toBe(303)

    const all = logged.join("\n")
    for (const value of [token, secret, "verify-email?token", "reset-password?token"]) expect(all).not.toContain(value)
  })

  test("the signup form cannot be used to collect welcome credits", async () => {
    const email = fresh()
    await signup(email)
    expect(await balance(email)).toBe(0)
    expect((await signup(`x-${Date.now()}@mailinator.com`)).status).toBe(400)
    expect((await form("/signup", { email: fresh(), password: "correct horse battery" })).status).toBe(400)
  })

  test("when sending fails the customer is told, and can resend within a limit", async () => {
    const email = fresh()
    mail.fail.status = 500
    const page = await (await signup(email, { "accept-language": "en" })).text()
    expect(page).toContain("We could not send the email")
    const failed = await form("/verify-email/resend", { email }, { "accept-language": "en" })
    expect(failed.status).toBe(503)
    // An unknown address gets the same answer, so it reveals nothing.
    expect((await form("/verify-email/resend", { email: fresh() })).status).toBe(503)
    expect((await form("/forgot-password", { email: fresh() })).status).toBe(503)

    mail.fail.status = 200
    await db.sql`DELETE FROM auth_rate_limits`
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) statuses.push((await form("/verify-email/resend", { email })).status)
    expect(statuses[0]).toBe(200)
    expect(statuses.at(-1)).toBe(429)
    const token = new URL(mail.link(email)).searchParams.get("token")!
    expect((await form("/verify-email", { token })).status).toBe(200)
  })

  test("a customer with a second factor is asked for it", async () => {
    const user = await db.seedUser({ password: "correct horse battery" })
    const login = await form("/login", { email: user.email, password: "correct horse battery" })
    const cookie = cookieOf(login)
    const post = (path: string, body: unknown) =>
      fetch(server.url + path, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) })
    const { secret } = (await (await post("/user-api/mfa/setup", {})).json()) as { secret: string }
    expect((await post("/user-api/mfa/enable", { code: generateTotpCode(secret) })).status).toBe(200)

    const second = await form("/login", { email: user.email, password: "correct horse battery", redirect: "/device?user_code=ABCD" })
    expect(second.headers.getSetCookie()).toEqual([])
    const ticket = (await second.text()).match(/name="ticket" value="([^"]+)"/)![1]!
    expect((await form("/login/code", { ticket, code: "abc" })).status).toBe(401)
    const done = await form("/login/code", { ticket, code: generateTotpCode(secret, Date.now() + 30_000), redirect: "/device?user_code=ABCD" })
    expect(done.status).toBe(303)
    expect(done.headers.get("location")).toBe("/device?user_code=ABCD")
  })

  test("G-21: a new API key is shown once and never in an address", async () => {
    const user = await db.seedUser({ password: "correct horse battery" })
    const cookie = cookieOf(await form("/login", { email: user.email, password: "correct horse battery" }))
    const res = await form("/dashboard/api-keys", { label: "laptop" }, { cookie })
    expect(res.status).toBe(200)
    expect(res.headers.get("location")).toBeNull()
    expect(res.headers.get("cache-control")).toBe("no-store")
    const key = (await res.text()).match(/zen_[A-Za-z0-9_-]{20,}/)![0]
    expect((await fetch(server.url + "/v1/models", { headers: { Authorization: `Bearer ${key}` } })).status).toBe(200)
    const again = await (await fetch(server.url + "/dashboard?new_key=zen_planted", { headers: { cookie } })).text()
    expect(again).not.toContain(key)
    expect(again).not.toContain("zen_planted")
  })

  test("login never redirects to another site", async () => {
    const user = await db.seedUser({ password: "correct horse battery" })
    for (const redirect of ["//evil.example", "/\\evil.example", "https://evil.example", "/\t/evil.example"]) {
      const res = await form("/login", { email: user.email, password: "correct horse battery", redirect })
      expect(res.headers.get("location")).toBe("/nezcode/app/dashboard")
    }
  })
})
