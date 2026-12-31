/** Files of the built web apps: compressed once, then cached by the browser. */
import path from "node:path"
import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"

const TYPES: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".woff": "font/woff", ".woff2": "font/woff2",
}
const TEXT = new Set([".js", ".css", ".json", ".svg"])
const SMALL = 1024

const packers = {
  br: (data: Uint8Array) => promisify(brotliCompress)(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
  gzip: (data: Uint8Array) => promisify(gzip)(data, { level: 9 }),
}
/** One entry per built file and encoding, so it cannot grow. */
const packed = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()

function pack(file: string, encoding: keyof typeof packers): Promise<Uint8Array<ArrayBuffer>> {
  const key = `${encoding}:${file}`
  const known = packed.get(key)
  if (known) return known
  const next = Bun.file(file).bytes().then(packers[encoding]).then((data) => new Uint8Array(data))
  packed.set(key, next)
  next.catch(() => packed.delete(key))
  return next
}

/** A file with a hash in its name: a new build has another name, so the browser
 * may keep it for a year. */
export async function serveAsset(root: string, rel: string, req: Request): Promise<Response> {
  const file = path.join(root, rel)
  if (!file.startsWith(root + path.sep)) return new Response("forbidden", { status: 403 })
  const source = Bun.file(file)
  if (!(await source.exists())) return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } })
  const kind = path.extname(file).toLowerCase()
  const headers: Record<string, string> = {
    "content-type": TYPES[kind] ?? "application/octet-stream",
    "cache-control": "public, max-age=31536000, immutable",
  }
  if (!TEXT.has(kind) || source.size < SMALL) return new Response(source, { headers })
  headers.vary = "Accept-Encoding"
  const accepted = (req.headers.get("accept-encoding") ?? "").toLowerCase().split(",").map((one) => one.trim())
  const encoding = (["br", "gzip"] as const).find((name) => accepted.some((one) => one === name || (one.startsWith(`${name};`) && !/;\s*q=0(\.0*)?$/.test(one))))
  if (!encoding) return new Response(source, { headers })
  return new Response(await pack(file, encoding), { headers: { ...headers, "content-encoding": encoding } })
}

/** The page of a web app names the current files, so it is checked every time. */
export function servePage(file: string): Response {
  return new Response(Bun.file(file), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } })
}
