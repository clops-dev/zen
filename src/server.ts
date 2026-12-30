import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { auth } from "./routes/auth"
import { deviceAuth } from "./routes/device-auth"
import { gateway } from "./routes/gateway"
import { web } from "./routes/web"
import { account } from "./routes/account"
import { pages } from "./routes/pages"
import { NAME, PORTAL } from "./lib/brand"
import { adminApi } from "./routes/admin-api"
import { googleAuth } from "./routes/google-auth"
import { userApi } from "./routes/user-api"
import { requestId } from "./middleware/request-id"
import { securityHeaders } from "./middleware/security-headers"
import { readyz } from "./lib/readiness"
import { log } from "./lib/logger"
import { constantTimeEqual } from "./lib/device-code"
import { apiError } from "./lib/api-error"
import { renderMetrics } from "./lib/metrics"
import { CREDIT_PACKAGES, DT_PER_USD } from "./lib/credits"

import { sql, withDbResilience, isTransientDbError } from "./lib/db"
import { existsSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const app = new Hono()
const isProd = (process.env.NODE_ENV ?? "development") === "production"

// Request-id is first so every other middleware and every log line can
// stamp the same correlation id. Mount it before the routes (which don't
// add it themselves).
app.use("*", requestId())

// Agent requests carry whole files and base64 images; nothing else needs more
// than a form. The proxy must allow at least MAX_CHAT_BODY_BYTES.
const maxChatBody = Number(process.env.MAX_CHAT_BODY_BYTES) || 25 * 1024 * 1024
const MAX_BODY = 1024 * 1024
const limits = [maxChatBody, MAX_BODY].map((maxSize) => bodyLimit({
  maxSize,
  onError: (c) => apiError(c, 413, "request_too_large", `The request is larger than ${Math.floor(maxSize / 1024 / 1024)} MB. Send fewer or smaller images.`, { limit_bytes: maxSize }),
}))
app.use("*", (c, next) => limits[c.req.path === "/v1/chat/completions" ? 0 : 1]!(c, next))

// Security headers on all responses (CSP, X-Content-Type-Options, X-Frame-Options, HSTS)
app.use("*", securityHeaders())


// ---------------------------------------------------------------------------
// Health / readiness endpoints.
//
//   /livez   — liveness. Process is alive and answering HTTP. Does NOT
//              touch the DB. Orchestrators/HAProxy use this to decide
//              whether to restart the container.
//   /readyz  — readiness. Process can serve user traffic. False during
//              graceful shutdown (so the LB stops sending new requests)
//              and false if Postgres is unreachable. LB uses this to
//              gate traffic.
//   /healthz — legacy. Same shape as before (DB-coupled); kept for
//              backwards compatibility with existing operators.
//   /version — build metadata for ops verification.
// ---------------------------------------------------------------------------
app.get("/livez", (c) => c.json({ ok: true, timestamp: new Date().toISOString() }))

app.get("/readyz", async (c) => {
  const r = await readyz()
  return c.json({ ...r, timestamp: new Date().toISOString() }, r.ready ? 200 : 503)
})

app.get("/version", (c) => c.json({
  name: "zen-gateway",
  version: process.env.VERSION ?? "dev",
  git_sha: process.env.GIT_SHA ?? "unknown",
  node_env: process.env.NODE_ENV ?? "development",
  bun: typeof Bun !== "undefined" ? Bun.version : null,
  timestamp: new Date().toISOString(),
}))

app.get("/healthz", async (c) => {
  let dbOk = false
  let dbError: string | null = null
  try {
    await withDbResilience(() => sql`SELECT 1`)
    dbOk = true
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err)
    log.error("/healthz db check failed", { request_id: c.get("requestId") }, err)
  }

  const ok = dbOk
  return c.json({
    ok,
    db: dbOk ? "ok" : "error",
    ...(dbError ? { db_error: dbError } : {}),
    transient_db_error: dbError ? isTransientDbError(new Error(dbError)) : false,
    timestamp: new Date().toISOString()
  }, ok ? 200 : 503)
})

// ---------------------------------------------------------------------------
// P1.9 — Prometheus metrics endpoint.
// Guarded by METRICS_BEARER_TOKEN. Set it in your .env to enable.
// If unset, the endpoint returns 404 to avoid exposing internal state.
// ---------------------------------------------------------------------------
app.get("/metrics", (c) => {
  const token = process.env.METRICS_BEARER_TOKEN
  if (!token) {
    // Metrics endpoint is disabled — return 404 so it looks like any other
    // non-existent path and doesn't reveal that metrics collection is running.
    return c.text("not found", 404)
  }
  if (!constantTimeEqual(c.req.header("Authorization") ?? "", `Bearer ${token}`)) {
    return c.text("unauthorized", 401)
  }
  return new Response(renderMetrics(), {
    status: 200,
    headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
  })
})



app.get("/", (c) => c.redirect(PORTAL, 303))

app.onError((err, c) => {
  log.error("unhandled_error", { request_id: c.get("requestId"), path: c.req.path }, err)
  if (c.req.path.startsWith("/v1/")) return apiError(c, 500, "internal_error", "Something went wrong on our side. Please try again.")
  const accept = c.req.header("Accept") ?? ""
  if (accept.includes("text/html")) {
    if (isProd) {
      return c.html(
        `<!doctype html><body style="background:#0c0a09;color:#ff6467;font-family:monospace;padding:24px">
         <h1>Internal Server Error</h1>
         <p style="color:#fafaf9">Something went wrong. Please try again later.</p>
         </body>`,
        500,
      )
    }
    return c.html(
      `<!doctype html><body style="background:#0c0a09;color:#ff6467;font-family:monospace;padding:24px">
       <h1>Internal Server Error</h1>
       <pre style="background:#1c1917;color:#fafaf9;padding:16px;border-radius:6px;overflow:auto">${String(err instanceof Error ? err.stack ?? err.message : err).replace(/</g, "&lt;")}</pre>
       </body>`,
      500,
    )
  }
  if (isProd) {
    return c.json({ error: "internal_server_error" }, 500)
  }
  return c.json({ error: "internal_server_error", message: err instanceof Error ? err.message : String(err) }, 500)
})

// JSON API — used by the CLI (or scripted signups)
const v1 = new Hono()
v1.route("/auth", auth)
v1.route("/auth", deviceAuth) // POST /v1/auth/device/start, GET /v1/auth/device/poll
v1.route("/", gateway) // POST /v1/chat/completions, GET /v1/models
app.route("/v1", v1)

// Google OAuth routes for the zencode user portal.
app.route("/auth", googleAuth)

// Public pricing data used by the landing page.
app.get("/public-api/credit-packages", (c) => c.json({ packages: CREDIT_PACKAGES, dt_per_usd: DT_PER_USD }))

// Protected JSON API for the zencode React SPA (/user-api/*).
app.route("/user-api", userApi)

// Legacy user-facing web UI (login / signup / per-user dashboard /
// device-pair page). The previous SSR admin surface at /admin was a
// quick prototype — we removed it in favour of the React SPA at /admin2,
// so redirect any old /admin bookmarks to the new surface.
app.route("/", pages)
app.route("/", account)
app.route("/", web)

// Legacy /admin redirects to the new SPA. Both `/admin` and `/admin/*`
// bounce — the SPA uses /admin2/* and is not served from /admin/*.
app.get("/admin", (c) => c.redirect("/admin2", 303))
app.get("/admin/*", (c) => c.redirect("/admin2", 303))

// JSON admin API for the new SPA.
app.route("/admin-api", adminApi)

// New SPA (built by admin/dist). Mounted at /admin2. Vite is configured
// with `base: "/admin2/"`, so the built index.html references assets at
// `/admin2/assets/...` and we just serve them straight from disk.
const here = path.dirname(fileURLToPath(import.meta.url))
const spaDir = path.resolve(here, "..", "admin", "dist")

// ---------------------------------------------------------------------------
// Customer portal SPA (built by zencode/dist). Mounted at /nezcode.
// Vite is configured with `base: "/nezcode/"` so built assets live at
// /nezcode/assets/... and the SPA client-side router handles /nezcode/*.
// ---------------------------------------------------------------------------
const zencodeSpaDir = path.resolve(here, "..", "zencode", "dist")

function assetContentType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase()
  if (extension === ".js") return "application/javascript; charset=utf-8"
  if (extension === ".css") return "text/css; charset=utf-8"
  if (extension === ".json") return "application/json; charset=utf-8"
  if (extension === ".svg") return "image/svg+xml"
  if (extension === ".png") return "image/png"
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg"
  if (extension === ".webp") return "image/webp"
  if (extension === ".woff") return "font/woff"
  if (extension === ".woff2") return "font/woff2"
  return "application/octet-stream"
}

function serveAsset(filePath: string): Response {
  return new Response(Bun.file(filePath), { headers: { "content-type": assetContentType(filePath) } })
}

if (existsSync(zencodeSpaDir) && statSync(zencodeSpaDir).isDirectory()) {
  app.get("/nezcode/assets/*", (c) => {
    const rel = c.req.path.replace(/^\/nezcode\//, "")
    const filePath = path.join(zencodeSpaDir, rel)
    if (!filePath.startsWith(zencodeSpaDir)) return c.text("forbidden", 403)
    return serveAsset(filePath)
  })

  const zencodeIndex = Bun.file(path.join(zencodeSpaDir, "index.html"))
  const serveZencodeIndex = () =>
    new Response(zencodeIndex, { headers: { "content-type": "text/html; charset=utf-8" } })
  app.get("/nezcode", serveZencodeIndex)
  app.get("/nezcode/*", serveZencodeIndex)
} else {
  const zencodeHolder = (c: any) =>
    c.html(
      `<!doctype html><meta charset=utf-8>
      <body style="background:#0c0a09;color:#fafaf9;font-family:system-ui;padding:48px">
      <h1 style="color:#ef4444">${NAME} portal not built</h1>
      <p>Run the build once:</p>
      <pre style="background:#1c1917;color:#ef4444;padding:12px;border-radius:6px">cd zencode && npm install && npm run build</pre>
      <p>After that, ${PORTAL} will serve the React SPA.</p>
      </body>`,
      503,
    )
  app.get("/nezcode", zencodeHolder)
  app.get("/nezcode/*", zencodeHolder)
}

if (existsSync(spaDir) && statSync(spaDir).isDirectory()) {
  app.get("/admin2/assets/*", (c) => {
    const rel = c.req.path.replace(/^\/admin2\//, "")
    const filePath = path.join(spaDir, rel)
    if (!filePath.startsWith(spaDir)) return c.text("forbidden", 403)
    return serveAsset(filePath)
  })

  // SPA fallback. Hono's wildcard pattern is `/*` (slash-asterisk), not
  // bare `*` — register the bare `/admin2` and `/admin2/*` (any subpath)
  // so client-side routes (combos/:id, providers/:id, etc.) resolve when
  // navigated directly.
  const indexHtml = Bun.file(path.join(spaDir, "index.html"))
  const serveIndex = () => new Response(indexHtml, { headers: { "content-type": "text/html; charset=utf-8" } })
  app.get("/admin2", serveIndex)
  app.get("/admin2/*", serveIndex)
} else {
  const placeholder = (c: any) =>
    c.html(
      `<!doctype html><meta charset=utf-8>
      <body style="background:#0c0a09;color:#fafaf9;font-family:system-ui;padding:48px">
      <h1 style="color:#ffb454">zen-gateway admin SPA</h1>
      <p>Built bundle not found. Run the build once:</p>
      <pre style="background:#1c1917;color:#ffb454;padding:12px;border-radius:6px">cd admin && bun install && bun run build</pre>
      <p>After that, /admin2 will serve the React SPA. The legacy HTML admin at <a href="/admin" style="color:#ffb454">/admin</a> has been removed.</p>
      </body>`,
      503,
    )
  app.get("/admin2", placeholder)
  app.get("/admin2/*", placeholder)
}

app.notFound((c) => {
  if (c.req.path.startsWith("/v1/")) return apiError(c, 404, "not_found", `${c.req.method} ${c.req.path} does not exist.`)
  if ((c.req.header("Accept") ?? "").includes("text/html")) return c.html("<h1>404 not found</h1>", 404)
  return c.json({ error: "not_found", path: c.req.path }, 404)
})

export default app