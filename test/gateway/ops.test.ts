/** Backup, restore, model audit and alerts, with the scripts of the runbook. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createEmptyDb, createTestDb, type TestDb } from "../harness/db-helpers"
import { startFakeMail, type FakeMail } from "../harness/fake-mail"
import { setSql, resetSql } from "../../src/lib/db"
import { sendAlerts } from "../../src/ops/alerts"

const root = path.join(import.meta.dir, "../..")
const bash = Bun.which("bash"), tools = ["psql", "pg_dump", "pg_restore"].every((name) => Bun.which(name))
/** CI must run these; a computer without the PostgreSQL tools may skip them. */
const withTools = bash && tools ? test : process.env.CI ? test : test.skip

async function script(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([bash!, ...args], { cwd: root, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code: await child.exited, out, err }
}

describe("operations", () => {
  let db: TestDb
  let mail: FakeMail
  const dir = mkdtempSync(path.join(tmpdir(), "zen-ops-"))
  const names = ["RESEND_API_URL", "RESEND_API_KEY", "MAIL_FROM"]
  const saved = { ...process.env }

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    mail = startFakeMail()
    Object.assign(process.env, { RESEND_API_URL: mail.url, RESEND_API_KEY: "test-key", MAIL_FROM: "NezCode <no-reply@example.com>" })
  })

  afterAll(async () => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
    rmSync(dir, { recursive: true, force: true })
    resetSql()
    await mail?.stop()
    await db?.cleanup()
  })

  withTools("gate 11: a backup restored into an empty database has every row", async () => {
    const user = await db.seedUser({ creditsDt: 12.3456 })
    for (let i = 0; i < 50; i++) await db.seedUser()
    // Text that looks like the end of a table in the dump format.
    await db.sql`INSERT INTO app_settings (key, value, updated_by) VALUES ('payment_instructions', ${"line 1\n\\.\nCOPY public.users (\tété"}, ${user.id})`
    const backup = await script(["scripts/db-backup.sh", dir], { DATABASE_URL: db.url })
    expect(backup).toMatchObject({ code: 0 })
    const file = backup.out.trim()
    const count = async (sql: TestDb["sql"]) => {
      const tables = await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`
      return Object.fromEntries(await Promise.all(tables.map(async ({ tablename }) => [tablename, Number((await sql`SELECT count(*) AS n FROM ${sql(tablename)}`)[0]!.n)])))
    }
    const target = await createEmptyDb()
    try {
      const restore = await script(["scripts/db-restore.sh", file], { TARGET_DATABASE_URL: target.url })
      expect(restore).toMatchObject({ code: 0, err: "" })
      expect(restore.out).toContain("every row count matches")
      const rows = await count(target.sql)
      expect(rows).toEqual(await count(db.sql))
      expect(rows.users).toBe(51)
      expect((await target.sql`SELECT balance_dt FROM user_credits WHERE user_id = ${user.id}`)[0]!.balance_dt).toBe("12.3456")
      // A second restore must not touch a database in use.
      const again = await script(["scripts/db-restore.sh", file], { TARGET_DATABASE_URL: target.url })
      expect(again.code).toBe(1)
      expect(again.err).toContain("not empty")
    } finally {
      await target.cleanup()
    }
    // A failed backup leaves no file that looks complete.
    expect((await script(["scripts/db-backup.sh", dir], { DATABASE_URL: "postgresql://zen_test@127.0.0.1:1/none" })).code).not.toBe(0)
    expect(readdirSync(dir)).toHaveLength(1)
  }, 30_000)

  withTools("the model audit flags free and unpriced models", async () => {
    const provider = await db.seedProvider({ fakeUpstreamUrl: "http://127.0.0.1:1", name: "audited" })
    await db.seedModel({ providerId: provider.id, modelId: "vendor/gift:free", tier: "simple", inputPricePer1M: 0, outputPricePer1M: 0 })
    await db.seedModel({ providerId: provider.id, modelId: "vendor/paid", tier: "complex", inputPricePer1M: 1, outputPricePer1M: 2 })
    const child = Bun.spawn(["psql", db.url, "--no-psqlrc", "--set=ON_ERROR_STOP=1", "-f", "scripts/audit-models.sql"], { cwd: root, stdout: "pipe", stderr: "pipe" })
    const lines = (await new Response(child.stdout).text()).split(/\r?\n/)
    expect(await child.exited).toBe(0)
    expect(lines.find((line) => line.includes("vendor/gift:free"))).toMatch(/simple x\d+.*FREE MODEL.*NO PRICE/)
    expect(lines.find((line) => line.includes("vendor/paid"))).not.toMatch(/FREE|NO PRICE/)
    const empty = lines.slice(lines.indexOf("== Tiers without any model"), lines.findIndex((line) => line.startsWith("== zen/")))
    expect(empty.join("\n")).toMatch(/trivial[\s\S]*medium/)
    expect(empty.join("\n")).not.toMatch(/complex/)
  }, 15_000)

  test("alerts: once per problem, and again only if the mail did not leave", async () => {
    expect(await sendAlerts("admin@example.com")).toEqual([])
    const user = await db.seedUser()
    await db.sql`INSERT INTO ai_requests (user_id, model_label, status, cost_usd) SELECT ${user.id}, 'm', 'success', 0.5 FROM generate_series(1, 20)`
    mail.fail.status = 500
    expect(await sendAlerts("admin@example.com").then(() => "sent", () => "failed")).toBe("failed")
    mail.fail.status = 200
    expect(await sendAlerts("admin@example.com")).toEqual(["hourly_spend"])
    expect(mail.inbox.at(-1)!.text).toContain("$10.00 of AI in the last hour")
    expect(await sendAlerts("admin@example.com")).toEqual([])
    await db.sql`INSERT INTO ai_requests (user_id, model_label, status) SELECT ${user.id}, 'm', 'failure' FROM generate_series(1, 10)`
    await db.sql`UPDATE providers SET health_state = 'DOWN', enabled = true WHERE name = 'openrouter'`
    await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status, created_at) VALUES (${user.id}, 15, 'purchase', 'pending', now() - interval '2 days')`
    expect((await sendAlerts("admin@example.com")).sort()).toEqual(["errors", "provider_down", "purchases"])
  })
})
