/** Manual payment: pick a pack, send the reference, an admin decides, the customer is told. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createTestDb, type SeedUser, type TestDb } from "../harness/db-helpers"
import { startTestServer, type TestServer } from "../harness/app-helpers"
import { startFakeMail, type FakeMail } from "../harness/fake-mail"
import { setSql, resetSql } from "../../src/lib/db"
import { issueSession, SESSION_COOKIE } from "../../src/lib/session"

describe("purchase", () => {
  let db: TestDb
  let server: TestServer
  let mail: FakeMail
  let admin: string
  const names = ["RESEND_API_URL", "RESEND_API_KEY", "MAIL_FROM", "WEB_URL", "HIBP_ENABLED"]
  const saved = { ...process.env }

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    mail = startFakeMail()
    server = await startTestServer()
    Object.assign(process.env, { RESEND_API_URL: mail.url, RESEND_API_KEY: "test-key", MAIL_FROM: "NezCode <no-reply@example.com>", WEB_URL: server.url, HIBP_ENABLED: "false" })
    admin = await session(await db.seedUser({ role: "admin" }), "admin")
  })

  afterAll(async () => {
    for (const name of names) {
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
    mail.inbox.length = 0
    await put("Transfer to account 123.\nWrite your email as the reason.")
  })

  const session = async (user: SeedUser, role: "user" | "admin" = "user") =>
    `${SESSION_COOKIE}=${(await issueSession(user.id, role, { mfa: true })).token}`
  const call = (cookie: string, route: string, body?: unknown, method = body === undefined ? "GET" : "POST") =>
    fetch(server.url + route, { method, headers: { cookie, "Content-Type": "application/json", origin: server.url }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any
  const put = (instructions: string) => call(admin, "/admin-api/payments/instructions", { instructions }, "PUT")
  const buy = (cookie: string, amount_dt: number, reference: string) => call(cookie, "/user-api/credits/purchase", { amount_dt, reference })
  const decide = (id: string, verb: "confirm" | "reject", body: object = {}) => call(admin, `/admin-api/payments/demands/${id}/${verb}`, body)
  const balance = async (user: SeedUser) => Number((await db.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`)[0]!.balance_dt)

  test("gate 4: reference, confirmation, one credit and one email", async () => {
    const user = await db.seedUser({ creditsDt: 1.5 })
    const cookie = await session(user)
    const options = await json(call(cookie, "/user-api/credits/options"))
    expect(options.instructions).toContain("account 123")
    expect(options.packages.map((pack: any) => pack.dt)).toEqual([15, 30, 45, 60, 150])

    // A double click records one purchase.
    const sent = await Promise.all([buy(cookie, 30, " VIR  2026-001 "), buy(cookie, 30, "vir 2026-001")])
    expect(sent.map((res) => res.status)).toEqual([201, 201])
    const [first, second] = await Promise.all(sent.map((res) => json(res)))
    expect(first.transaction_id).toBe(second.transaction_id)
    expect(await balance(user)).toBe(1.5)
    const waiting = await json(call(cookie, "/user-api/credits/history"))
    expect(waiting).toMatchObject({ trial_status: "Trial active", transactions: [{ status: "pending", amount_dt: 30 }] })
    expect(waiting.transactions).toHaveLength(1)

    const { demands } = await json(call(admin, "/admin-api/payments/demands"))
    const demand = demands.find((item: any) => item.id === first.transaction_id)
    expect(demand.payment_ref.toLowerCase()).toBe("vir 2026-001")
    expect(demand).toMatchObject({ email: user.email, amount_dt: 30, reference_reused: 0 })

    const answers = await Promise.all([decide(demand.id, "confirm"), decide(demand.id, "confirm")])
    expect(answers.map((res) => res.status).sort()).toEqual([200, 409])
    expect(await json(answers.find((res) => res.status === 200)!)).toMatchObject({ email_sent: true, new_balance_dt: 31.5 })
    expect((await decide(demand.id, "reject", { reason: "too late" })).status).toBe(409)
    expect(await balance(user)).toBe(31.5)
    expect(mail.inbox).toHaveLength(1)
    expect(mail.inbox[0]).toMatchObject({ subject: "Votre achat est confirmé" })
    expect(JSON.stringify(mail.inbox[0])).toContain(user.email)
    expect(await db.drift()).toEqual([])
    // The same payment cannot be used twice.
    expect(await json(buy(cookie, 30, "VIR 2026-001"))).toMatchObject({ error: "reference_already_used" })
  })

  test("the back office does not count gifts and waiting payments as paid", async () => {
    const overview = () => json(call(admin, "/admin-api/billing"))
    const before = await overview()
    const user = await db.seedUser({ creditsDt: 45 })
    const cookie = await session(user)
    expect((await buy(cookie, 30, "PAID-1")).ok).toBe(true)
    expect((await overview()).paid_dt).toBe(before.paid_dt)
    const [row] = await db.sql`SELECT id FROM credit_transactions WHERE payment_ref = 'PAID-1'`
    expect((await decide(row!.id, "confirm")).status).toBe(200)
    const after = await overview()
    expect(after.paid_dt).toBe(before.paid_dt + 30)
    expect(after.total_credit_sales_dt).toBe(before.total_credit_sales_dt + 75)
  })

  test("a rejection needs a reason, which the customer reads in the mail and on the site", async () => {
    const user = await db.seedUser({ creditsDt: 1.5 })
    await db.sql`UPDATE users SET locale = 'en' WHERE id = ${user.id}`
    const cookie = await session(user)
    const { transaction_id } = await json(buy(cookie, 15, "D17-77"))
    expect((await decide(transaction_id, "reject")).status).toBe(400)
    expect(await json(decide(transaction_id, "reject", { reason: "No payment <found>" }))).toMatchObject({ ok: true, email_sent: true })
    expect(await balance(user)).toBe(1.5)
    expect(mail.inbox).toHaveLength(1)
    expect(mail.inbox[0]!.text).toContain("No payment <found>")
    expect(JSON.stringify(mail.inbox[0])).toContain("&lt;found&gt;")
    const { transactions } = await json(call(cookie, "/user-api/credits/history"))
    expect(transactions).toMatchObject([{ status: "failed", reason: "No payment <found>", payment_ref: "D17-77" }])
    expect(transactions[0].admin_note).toBeUndefined()
    // The payment arrived later: the same reference can be sent again.
    expect((await buy(cookie, 15, "D17-77")).status).toBe(201)
  })

  test("a mail outage does not lose the credit, and the admin is told", async () => {
    const user = await db.seedUser({ creditsDt: 0 })
    const { transaction_id } = await json(buy(await session(user), 15, "outage-1"))
    mail.fail.status = 500
    expect(await json(decide(transaction_id, "confirm"))).toMatchObject({ ok: true, email_sent: false })
    expect(await balance(user)).toBe(15)
  })

  test("what is refused", async () => {
    const user = await db.seedUser()
    const cookie = await session(user)
    expect(await json(buy(cookie, 5, "ref-1"))).toMatchObject({ error: "invalid_amount" })
    expect(await json(buy(cookie, 15, "  "))).toMatchObject({ error: "invalid_reference" })
    expect((await buy("", 15, "ref-1")).status).toBe(401)
    expect((await decide(crypto.randomUUID(), "confirm")).status).toBe(404)
    // A customer cannot confirm, nor write the instructions.
    const { transaction_id } = await json(buy(cookie, 15, "ref-1"))
    expect((await call(cookie, `/admin-api/payments/demands/${transaction_id}/confirm`, {})).status).toBe(403)
    expect((await call(cookie, "/admin-api/payments/instructions", { instructions: "pay me" }, "PUT")).status).toBe(403)
    // Another account that sends the same reference is shown to the admin.
    await buy(await session(await db.seedUser()), 15, "REF-1")
    const { demands } = await json(call(admin, "/admin-api/payments/demands"))
    expect(demands.filter((item: any) => item.payment_ref?.toLowerCase() === "ref-1").map((item: any) => item.reference_reused)).toEqual([1, 1])
    for (let i = 2; i <= 5; i++) expect((await buy(cookie, 15, `ref-${i}`)).status).toBe(201)
    expect(await json(buy(cookie, 15, "ref-6"))).toMatchObject({ error: "too_many_pending" })
    // Without instructions nobody can know how to pay.
    await put("")
    expect(await json(buy(await session(await db.seedUser()), 15, "ref-9"))).toMatchObject({ error: "purchases_closed" })
  })

  test("changing the password", async () => {
    const user = await db.seedUser({ password: "correct horse battery" })
    const cookie = await session(user)
    const change = (current_password: string, new_password: string) => call(cookie, "/user-api/change-password", { current_password, new_password })
    expect(await json(change("wrong", "another good password"))).toMatchObject({ error: "invalid_current_password" })
    expect(await json(change("correct horse battery", "ninechars"))).toMatchObject({ error: "weak_password" })
    expect((await change("correct horse battery", "another good password")).status).toBe(200)
    expect((await call(cookie, "/user-api/me")).status).toBe(401)
    const google = await db.seedUser()
    await db.sql`UPDATE users SET password_hash = NULL, google_id = 'google-only' WHERE id = ${google.id}`
    expect(await json(call(await session(google), "/user-api/change-password", { current_password: "x", new_password: "another good password" }))).toMatchObject({ error: "no_password" })
  })
})
