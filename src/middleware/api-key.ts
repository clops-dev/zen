import type { MiddlewareHandler } from "hono"
import { sql } from "../lib/db"
import { hashApiKey } from "../lib/apikeys"
import { getActiveUserDetailed } from "../lib/active-user"
import type { SubscriptionTier } from "../lib/rate-limit-config"
import { apiError } from "../lib/api-error"
import { log } from "../lib/logger"

declare module "hono" {
  interface ContextVariableMap {
    apiUser: {
      id: string
      email: string
      role?: "user" | "admin"
      tier?: SubscriptionTier
      /** The key that authenticated this request. */
      keyId?: string
      /** The account must confirm its email before it may use a model. */
      unverified?: boolean
    }
  }
}

export async function verifyApiKey(raw: string): Promise<{
  id: string
  email: string
  role: "user" | "admin"
  tier: SubscriptionTier
  keyId: string
  unverified: boolean
} | null> {
  const hash = hashApiKey(raw)

  const rows = await sql`
    SELECT ak.id, ak.user_id, u.verification_required AND NOT u.email_verified AS unverified
    FROM api_keys ak
    JOIN users u ON u.id = ak.user_id
    WHERE ak.key_hash = ${hash} AND ak.revoked = false
  `
  if (rows.length === 0) {
    return null
  }

  const lookup = await getActiveUserDetailed(rows[0].user_id)
  // A database error is not a bad key: a client would throw its key away.
  if (lookup.error) throw lookup.error
  const activeUser = lookup.user
  if (!activeUser) {
    return null
  }

  await sql`UPDATE api_keys SET last_used_at = now() WHERE key_hash = ${hash}`
  return { id: activeUser.id, email: activeUser.email, role: activeUser.role, tier: activeUser.tier, keyId: rows[0].id, unverified: Boolean(rows[0].unverified) }
}

/**
 * Auth for machine clients (the CLI). Expects `Authorization: Bearer zen_xxx`
 * where zen_xxx is a raw API key created via the dashboard. No refresh-token
 * flow needed — keys are long-lived until revoked.
 */
export const requireApiKey = (): MiddlewareHandler => async (c, next) => {
  const header = c.req.header("Authorization")
  if (!header?.startsWith("Bearer ")) {
    return apiError(c, 401, "invalid_api_key", "No API key was sent. Use the header Authorization: Bearer <key>.")
  }
  const raw = header.slice("Bearer ".length).trim()
  const user = await verifyApiKey(raw).catch((err) => {
    log.error("api key could not be checked", { request_id: c.get("requestId") }, err)
    return "unknown" as const
  })
  if (user === "unknown") return apiError(c, 503, "account_unavailable", "Your account could not be checked. Please retry shortly.", { retryAfter: 5 })
  if (!user) return apiError(c, 401, "invalid_api_key", "This API key is invalid or was revoked. Log in again.")

  c.set("apiUser", user)
  return next()
}
