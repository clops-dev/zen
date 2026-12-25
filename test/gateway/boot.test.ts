/** G-07: the real entry point against real databases, one or two replicas. */
import { afterAll, describe, expect, test } from "bun:test"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { createEmptyDb } from "../harness/db-helpers"

const root = path.resolve(import.meta.dir, "..", "..")
const migrations = path.join(root, "migrations")
const files = (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()
const kids: Bun.Subprocess[] = []

afterAll(() => kids.forEach((kid) => kid.kill()))

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port!
  await probe.stop(true)
  return port
}

/** Start one gateway and wait until it serves or exits. */
async function boot(url: string, extra: Record<string, string> = {}) {
  const port = await freePort()
  const kid = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: root, stdout: "pipe", stderr: "pipe",
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: url, PORT: String(port), ...extra } as Record<string, string>,
  })
  kids.push(kid)
  for (let i = 0; i < 200 && kid.exitCode === null; i++) {
    if (await fetch(`http://127.0.0.1:${port}/readyz`).then((res) => res.ok, () => false)) return { ready: true, log: "", kid }
    await Bun.sleep(100)
  }
  kid.kill()
  return { ready: false, log: await new Response(kid.stderr).text(), kid }
}

describe("boot", () => {
  test("an empty database is ready on the first boot, with every migration applied", async () => {
    const db = await createEmptyDb()
    try {
      const first = await boot(db.url)
      expect(first.log).toBe("")
      expect(first.ready).toBe(true)
      const rows = await db.sql`SELECT filename FROM schema_migrations ORDER BY filename`
      expect(rows.map((row) => row.filename)).toEqual(files)
    } finally {
      await db.cleanup()
    }
  }, 40_000)

  test("two replicas started together on an empty database both become ready", async () => {
    const db = await createEmptyDb()
    try {
      const both = await Promise.all([boot(db.url), boot(db.url)])
      expect(both.map((one) => one.log)).toEqual(["", ""])
      expect(both.every((one) => one.ready)).toBe(true)
      const [admins] = await db.sql`SELECT count(*)::int AS n FROM users WHERE role = 'admin'`
      expect(admins.n).toBe(1)
    } finally {
      await db.cleanup()
    }
  }, 40_000)

  test("G-22: production refuses a bad APP_URL with a clear message", async () => {
    const db = await createEmptyDb()
    const production = { NODE_ENV: "production", PROVIDER_KEY_SECRET: "p".repeat(32), WEB_URL: "https://zencode.example.com" }
    try {
      for (const [url, reason] of [["http://zencode.example.com", "must start with https://"], ["https://192.168.1.5", "must be a public address"]]) {
        const res = await boot(db.url, { ...production, APP_URL: url! })
        expect(res.kid.exitCode).toBe(1)
        expect(res.log).toContain(`[config] APP_URL ${reason}`)
        expect(res.log).not.toContain(production.PROVIDER_KEY_SECRET)
      }
      expect((await boot(db.url, { ...production, APP_URL: "https://zencode.example.com" })).ready).toBe(true)
    } finally {
      await db.cleanup()
    }
  }, 40_000)

  test("a database at an older schema is upgraded without losing data", async () => {
    const db = await createEmptyDb()
    try {
      // As production got there: file by file, each with its own BEGIN/COMMIT.
      await db.sql`CREATE TABLE schema_migrations (filename text PRIMARY KEY, applied_at timestamptz DEFAULT now())`
      for (const file of files.filter((name) => name < "035")) {
        await db.sql.unsafe(await readFile(path.join(migrations, file), "utf8"))
        await db.sql`INSERT INTO schema_migrations (filename) VALUES (${file})`
      }
      const [user] = await db.sql`INSERT INTO users (email, password_hash, role) VALUES ('old@example.com', 'x', 'user') RETURNING id`
      const [google] = await db.sql`INSERT INTO users (email, google_id, role) VALUES ('g@example.com', 'g-1', 'user') RETURNING id`
      await db.sql`INSERT INTO user_credits (user_id, balance_dt) VALUES (${user.id}, 12.3456)`
      await db.sql`INSERT INTO credit_transactions (user_id, amount_dt, type, status) VALUES (${user.id}, 12.3456, 'purchase', 'completed')`
      await db.sql`INSERT INTO api_keys (user_id, key_hash, key_prefix) VALUES (${user.id}, 'h', 'zen_x')`
      await db.sql`INSERT INTO device_auth_requests (device_code, status, expires_at) VALUES ('d', 'claimed', now())`

      expect((await boot(db.url)).ready).toBe(true)

      const applied = await db.sql`SELECT filename FROM schema_migrations ORDER BY filename`
      expect(applied.map((row) => row.filename)).toEqual(files)
      const [row] = await db.sql`
        SELECT c.balance_dt, t.amount_dt, k.key_hash FROM user_credits c
        JOIN credit_transactions t USING (user_id) JOIN api_keys k USING (user_id) WHERE user_id = ${user.id}`
      expect(row).toEqual({ balance_dt: "12.3456", amount_dt: "12.3456", key_hash: "h" })
      const [kept] = await db.sql`SELECT count(*)::int AS n FROM device_auth_requests`
      expect(kept.n).toBe(1)
      expect((await db.sql`SELECT id FROM users WHERE id = ${google.id}`).length).toBe(1)
    } finally {
      await db.cleanup()
    }
  }, 40_000)
})
