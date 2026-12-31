import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { serveAsset } from "./static"

const code = "console.log('hello');\n".repeat(500)
const state = { root: "" }
beforeAll(async () => {
  const base = await mkdtemp(path.join(tmpdir(), "static-"))
  state.root = path.join(base, "dist")
  await mkdir(path.join(state.root, "assets"), { recursive: true })
  await Bun.write(path.join(state.root, "assets/app-1.js"), code)
  await Bun.write(path.join(state.root, "assets/a.png"), new Uint8Array(5000))
  await Bun.write(path.join(base, "dist-secret/x.js"), "secret")
})
afterAll(() => rm(path.dirname(state.root), { recursive: true, force: true }))

const get = (rel: string, encoding = "") => serveAsset(state.root, rel, new Request("http://x/", { headers: { "accept-encoding": encoding } }))

test("compresses with what the browser accepts, and caches for a year", async () => {
  const br = await get("assets/app-1.js", "gzip, deflate, br")
  expect(br.headers.get("content-encoding")).toBe("br")
  expect(br.headers.get("cache-control")).toContain("immutable")
  expect(brotliDecompressSync(await br.bytes()).toString()).toBe(code)
  const gz = await get("assets/app-1.js", "gzip, br;q=0")
  expect(gz.headers.get("content-encoding")).toBe("gzip")
  expect(gunzipSync(await gz.bytes()).toString()).toBe(code)
  const plain = await get("assets/app-1.js")
  expect(plain.headers.get("content-encoding")).toBeNull()
  expect(await plain.text()).toBe(code)
})

test("pictures are sent as they are", async () => {
  expect((await get("assets/a.png", "br")).headers.get("content-encoding")).toBeNull()
})

test("a missing file is a 404 that is not cached, and nothing outside the folder is served", async () => {
  const missing = await get("assets/old.js", "br")
  expect([missing.status, missing.headers.get("cache-control")]).toEqual([404, "no-store"])
  expect((await get("../dist-secret/x.js")).status).toBe(403)
  expect((await get("assets/../../dist-secret/x.js")).status).toBe(403)
})
