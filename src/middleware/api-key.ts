import type { MiddlewareHandler } from "hono"
import { sql } from "../lib/db"
import { hashApiKey } from "../lib/apikeys"
import { getActiveUser } from "../lib/active-user"
import type { SubscriptionTier } from "../lib/rate-limit-config"

declare module "hono" {
  interface ContextVariableMap {
    apiUser: { id: string; email: string; role?: "user" | "admin"; tier?: SubscriptionTier }
  }
}

export async function verifyApiKey(raw: string): Promise<{
  id: string
  email: string
  role: "user" | "admin"
  tier: SubscriptionTier
} | null> {
  const hash = hashApiKey(raw)

  const rows = await sql`
    SELECT ak.user_id, u.email
    FROM api_keys ak
    JOIN users u ON u.id = ak.user_id
    WHERE ak.key_hash = ${hash} AND ak.revoked = false
  `
  if (rows.length === 0) {
    return null
  }

  const activeUser = await getActiveUser(rows[0].user_id)
  if (!activeUser) {
    return null
  }

  await sql`UPDATE api_keys SET last_used_at = now() WHERE key_hash = ${hash}`
  return { id: activeUser.id, email: activeUser.email, role: activeUser.role, tier: activeUser.tier }
}

/**
 * Auth for machine clients (the CLI). Expects `Authorization: Bearer zen_xxx`
 * where zen_xxx is a raw API key created via the dashboard. No refresh-token
 * flow needed — keys are long-lived until revoked.
 */
export const requireApiKey = (): MiddlewareHandler => async (c, next) => {
  const header = c.req.header("Authorization")
  if (!header?.startsWith("Bearer ")) {
    return c.json({ error: "missing bearer token" }, 401)
  }
  const raw = header.slice("Bearer ".length).trim()
  const user = await verifyApiKey(raw)
  if (!user) {
    return c.json({ error: "invalid or revoked API key" }, 401)
  }

  c.set("apiUser", user)
  return next()
}
