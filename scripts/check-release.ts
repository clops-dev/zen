/**
 * bun run check:release
 *
 * Fails while something temporary would be published: the placeholders of the
 * support address and of the seller, or the address of the test host. Expected
 * to fail until the real values are in src/lib/brand.ts and the portal is built.
 */
import { existsSync } from "node:fs"
import { Glob } from "bun"
import * as brand from "../src/lib/brand"
import { pages } from "../src/routes/pages"

const HOST = /[a-z0-9-]+\.onrender\.com/i
const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")
const problems: string[] = []
const notes: string[] = []

for (const name of ["SUPPORT_EMAIL", "SELLER_NAME"] as const) {
  if (brand[name] === (name as string)) problems.push(`src/lib/brand.ts: ${name} is still a placeholder`)
}

for (const dir of ["src", "nezcode/dist", "admin/dist"]) {
  if (!existsSync(root + dir)) {
    problems.push(`${dir} is missing: build it first`)
    continue
  }
  for await (const file of new Glob("**/*.{ts,js,css,html,svg,json}").scan({ cwd: root + dir })) {
    if (file.endsWith(".test.ts")) continue
    const text = await Bun.file(`${root}${dir}/${file}`).text()
    if (HOST.test(text)) problems.push(`${dir}/${file}: address of the test host`)
    if (dir !== "src" && /SUPPORT_EMAIL|SELLER_NAME/.test(text)) problems.push(`${dir}/${file}: placeholder`)
  }
}

for (const slug of ["docs", "extension", "cli", "support", "privacy", "terms"]) for (const lang of ["fr", "en"]) {
  const path = `${brand.PORTAL}/${slug}?lang=${lang}`
  const text = await (await pages.request(path)).text()
  if (/SUPPORT_EMAIL|SELLER_NAME/.test(text)) problems.push(`${path}: placeholder`)
  if (HOST.test(text)) problems.push(`${path}: address of the test host`)
  const open = text.match(/\[TO CONFIRM/g)?.length ?? 0
  if (open > 1) notes.push(`${path}: ${open - 1} points marked [TO CONFIRM]`)
}

notes.forEach((line) => console.log(`note  ${line}`))
problems.forEach((line) => console.log(`FAIL  ${line}`))
console.log(problems.length ? `Not ready to publish: ${problems.length} problem(s).` : "Ready: nothing temporary is left.")
process.exit(problems.length ? 1 : 0)
