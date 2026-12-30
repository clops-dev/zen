/** Phase 5: the public pages, the addresses of the beta and the model names. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createTestDb, type TestDb } from "../harness/db-helpers"
import { startTestServer, type TestServer } from "../harness/app-helpers"
import { setSql, resetSql } from "../../src/lib/db"
import { runMigrations } from "../../src/lib/migrate"

const SLUGS = ["docs", "extension", "cli", "support", "privacy", "terms"]

describe("public pages", () => {
  let db: TestDb
  let server: TestServer

  beforeAll(async () => {
    db = await createTestDb()
    setSql(db.sql)
    server = await startTestServer()
  })

  afterAll(async () => {
    resetSql()
    await server?.stop()
    await db?.cleanup()
  })

  const get = (path: string, lang = "en") => fetch(server.url + path, { redirect: "manual", headers: { "accept-language": lang } })

  test("every page exists in French and English, without an old name", async () => {
    for (const slug of SLUGS) for (const lang of ["fr", "en"]) {
      const res = await get(`/nezcode/${slug}`, lang)
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain(`<html lang="${lang}">`)
      expect(html).not.toMatch(/zencode|zen code|zen-gateway|zen\/auto/i)
      if (slug === "privacy" || slug === "terms") expect(html).toContain(lang === "fr" ? "Projet, à faire relire par un juriste." : "Draft, needs legal review.")
    }
  })

  test("every link of a page to our site answers", async () => {
    const seen = new Set<string>()
    for (const slug of SLUGS) {
      const html = await (await get(`/nezcode/${slug}?lang=fr`)).text()
      for (const [, href] of html.matchAll(/(?:href|src)="(\/[^"]*)"/g)) seen.add(href!)
    }
    expect(seen.size).toBeGreaterThan(SLUGS.length)
    for (const href of seen) if (!href.includes("/app/")) {
      const status = (await get(href)).status
      // The portal itself is not built when only the server is tested.
      expect([href, href === "/nezcode" ? 200 : status]).toEqual([href, 200])
    }
  })

  test("the pictures of the extension page are served as pictures", async () => {
    for (const [name, type] of [["screenshot-code.png", "image/png"], ["screenshot-diff.png", "image/png"], ["nezcode-icon.svg", "image/svg+xml"], ["nezcode-wordmark-for-dark.svg", "image/svg+xml"], ["nezcode-wordmark-for-light.svg", "image/svg+xml"], ["instrument-sans.woff2", "font/woff2"]]) {
      const res = await get(`/nezcode/brand/${name}`)
      expect([name, res.status, res.headers.get("content-type")]).toEqual([name!, 200, type!])
    }
  })

  test("each page has the logo of both themes and follows the chosen theme", async () => {
    for (const path of ["/nezcode/docs", "/nezcode/extension", "/login", "/signup"]) {
      const res = await get(path)
      const html = await res.text()
      expect([path, res.status]).toEqual([path, 200])
      for (const part of ["nezcode-wordmark-for-light.svg", "nezcode-wordmark-for-dark.svg", 'src="/nezcode/brand/theme.js"']) expect([path, part, html.includes(part)]).toEqual([path, part, true])
      if (path.startsWith("/nezcode/")) expect(html).toContain("data-theme-toggle")
      expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com|<script>/)
    }
    const script = await get("/nezcode/brand/theme.js")
    expect(script.status).toBe(200)
    expect(script.headers.get("content-type")).toMatch(/^(text|application)\/javascript/)
  })

  test("old addresses lead to the new ones and stay on this site", async () => {
    const cases = [["/zencode", "/nezcode"], ["/zencode/app/credits?a=1", "/nezcode/app/credits?a=1"], ["/zencode//evil.example", "/nezcode//evil.example"], ["/terms", "/nezcode/terms"], ["/privacy", "/nezcode/privacy"]]
    for (const [from, to] of cases) {
      const res = await get(from!)
      expect([from, res.status, res.headers.get("location")]).toEqual([from, 302, to])
    }
  })

  test("a target the admin gave to a zen/ name is kept for the new name", async () => {
    await db.sql`DELETE FROM model_aliases WHERE alias LIKE 'nezcode/%'`
    await db.sql`UPDATE model_aliases SET target_tier = 'medium' WHERE alias = 'zen/fast'`
    await db.sql.file(new URL("../../migrations/039_nezcode_aliases.sql", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))
    await runMigrations(db.sql)
    const rows = await db.sql`SELECT alias, target_tier FROM model_aliases WHERE alias LIKE 'nezcode/%' ORDER BY alias`
    expect(rows.map((row) => row.alias)).toEqual(["nezcode/auto", "nezcode/fast", "nezcode/reasoning", "nezcode/smart"])
    expect(rows.find((row) => row.alias === "nezcode/fast")!.target_tier).toBe("medium")
  })
})
