import type { MiddlewareHandler } from "hono"
import { env } from "../lib/env"
import { getSessionToken, verifySession } from "../lib/session"

declare module "hono" {
  interface ContextVariableMap {
    session: { userId: string; role: "user" | "admin" }
  }
}

/** Any logged-in user (dashboard). Redirects to /login if not authenticated. */
export const requireSession = (): MiddlewareHandler => async (c, next) => {
  const token = getSessionToken(c)
  const session = await verifySession(token)
  const isApi = c.req.path.startsWith("/user-api") || c.req.path.startsWith("/admin-api") || c.req.path.startsWith("/api") || c.req.header("accept")?.includes("application/json")
  if (!session) {
    if (isApi) return c.json({ error: "unauthorized", message: "Authentication required" }, 401)
    return c.redirect("/login", 303)
  }
  c.set("session", session)
  return next()
}

/** Admin-only pages. Redirects to /login if not authenticated, 403s if logged in but not admin. */
export const requireAdmin = (): MiddlewareHandler => async (c, next) => {
  const token = getSessionToken(c)
  const session = await verifySession(token)
  const isApi = c.req.path.startsWith("/admin-api") || c.req.path.startsWith("/api") || c.req.header("accept")?.includes("application/json")
  if (!session) {
    if (isApi) return c.json({ error: "unauthorized", message: "Authentication required" }, 401)
    return c.redirect("/login", 303)
  }
  if (session.role !== "admin") {
    if (isApi) return c.json({ error: "forbidden", message: "Admin access required" }, 403)
    return c.html("<h1>403 — admin access required</h1>", 403)
  }
  // Checked here rather than at each login path: a Google sign-in, or a customer
  // session whose owner is later promoted, never proved a second factor.
  if (env.ADMIN_MFA_REQUIRED && !session.mfa) {
    if (isApi) return c.json({ error: "mfa_required", message: "Log in again with your second factor" }, 403)
    return c.redirect("/login?error=mfa+required", 303)
  }
  c.set("session", session)
  return next()
}
