import type { MiddlewareHandler } from "hono"
import { sql, withDbResilience } from "../lib/db"
import { hashApiKey } from "../lib/apikeys"
import { owners } from "../lib/memo"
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

type Owner = {
  id: string
  email: string
  role: "user" | "admin"
  tier: SubscriptionTier
  keyId: string
  unverified: boolean
}

export async function verifyApiKey(raw: string): Promise<Owner | null> {
  const hash = hashApiKey(raw)
  // A database error is thrown, not taken for a bad key: a client would throw
  // its key away.
  const [row] = await withDbResilience(() => sql`
    SELECT ak.id, u.id AS user_id, u.email, u.role, COALESCE(u.status, 'active') AS status,
      u.verification_required AND NOT u.email_verified AS unverified, COALESCE(s.tier, 'free') AS tier
    FROM api_keys ak
    JOIN users u ON u.id = ak.user_id
    LEFT JOIN subscriptions s ON s.user_id = u.id
    WHERE ak.key_hash = ${hash} AND ak.revoked = false
  `)
  if (!row || ["deleted", "suspended"].includes(String(row.status).toLowerCase())) return null
  return {
    id: String(row.user_id),
    email: String(row.email),
    role: row.role === "admin" ? "admin" : "user",
    tier: row.tier === "pro" || row.tier === "enterprise" ? row.tier : "free",
    keyId: String(row.id),
    unverified: Boolean(row.unverified),
  }
}

/** The owner of a key, from memory when it was used a moment ago. */
async function recall(raw: string): Promise<Owner | null> {
  const hash = hashApiKey(raw)
  const owner = await owners.get(hash, () => verifyApiKey(raw))
  // A key that is refused now may be created or accepted a second later.
  if (!owner) owners.delete(hash)
  return owner
}

/** Forget a key that the database no longer accepts. */
export function forgetApiKey(header: string | undefined): void {
  if (header) owners.delete(hashApiKey(header.slice("Bearer ".length).trim()))
}

function touch(id: string): void {
  if (!owners.due(`used:${id}`, 60_000)) return
  void withDbResilience(() => sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${id}`)
    .catch((err) => log.warn("last use of an api key not saved", { error: String(err) }))
}

/**
 * Auth for machine clients (the CLI). Expects `Authorization: Bearer zen_xxx`
 * where zen_xxx is a raw API key created via the dashboard. No refresh-token
 * flow needed — keys are long-lived until revoked.
 *
 * `quick` may answer from memory: only for a route that then calls
 * `checkQuota` with the key, which asks the database every time.
 */
export const requireApiKey = (opts: { quick?: boolean } = {}): MiddlewareHandler => async (c, next) => {
  const header = c.req.header("Authorization")
  if (!header?.startsWith("Bearer ")) {
    return apiError(c, 401, "invalid_api_key", "No API key was sent. Use the header Authorization: Bearer <key>.")
  }
  const raw = header.slice("Bearer ".length).trim()
  const user = await (opts.quick ? recall(raw) : verifyApiKey(raw)).catch((err) => {
    log.error("api key could not be checked", { request_id: c.get("requestId") }, err)
    return "unknown" as const
  })
  if (user === "unknown") return apiError(c, 503, "account_unavailable", "Your account could not be checked. Please retry shortly.", { retryAfter: 5 })
  if (!user) return apiError(c, 401, "invalid_api_key", "This API key is invalid or was revoked. Log in again.")

  touch(user.keyId)
  c.set("apiUser", user)
  return next()
}
