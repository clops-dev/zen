import { sql, withDbResilience } from "./db"
import type { SubscriptionTier } from "./rate-limit-config"

export interface ActiveUser {
  id: string
  email: string
  role: "user" | "admin"
  tier: SubscriptionTier
  status: string
}

interface CacheEntry {
  user: ActiveUser | null
  expiresAt: number
}

const CACHE_TTL_MS = 20_000 // 20s (within required 15-30s range)
const activeUserCache = new Map<string, CacheEntry>()

/**
 * Single function used everywhere to verify that a user exists. Caches the
 * result in-memory for 20s.
 */
export interface ActiveUserLookup {
  user: ActiveUser | null
  error: unknown | null
}

export async function getActiveUserDetailed(userId: string): Promise<ActiveUserLookup> {
  if (!userId) return { user: null, error: null }

  const cached = activeUserCache.get(userId)
  const now = Date.now()
  if (cached && cached.expiresAt > now) {
    return { user: cached.user, error: null }
  }

  try {
    const rows = await withDbResilience(() => sql`
       SELECT u.id, u.email, u.role, COALESCE(s.tier, 'free') AS user_tier,
              COALESCE(u.status, 'active') AS user_status
        FROM users u
        LEFT JOIN subscriptions s ON s.user_id = u.id

      WHERE u.id = ${userId}
      LIMIT 1
    `)

    if (rows.length === 0) {
      activeUserCache.set(userId, { user: null, expiresAt: now + 5000 })
      return { user: null, error: null }
    }

    const row = rows[0]
    const userStatus = String(row.user_status ?? "active").toLowerCase()

    if (userStatus === "deleted" || userStatus === "suspended") {
      activeUserCache.set(userId, { user: null, expiresAt: now + 5000 })
      return { user: null, error: null }
    }

    const activeUser: ActiveUser = {
      id: String(row.id),
      email: String(row.email),
      role: row.role === "admin" ? "admin" : "user",
      tier: row.user_tier === "pro" || row.user_tier === "enterprise" ? row.user_tier : "free",
      status: userStatus,
    }

    activeUserCache.set(userId, { user: activeUser, expiresAt: now + CACHE_TTL_MS })
    return { user: activeUser, error: null }
  } catch (error) {
    console.error("[active-user] failed to query user:", error)
    return { user: null, error }
  }
}

export async function getActiveUser(userId: string): Promise<ActiveUser | null> {
  return (await getActiveUserDetailed(userId)).user
}

/**
 * Invalidate the cached user, e.g. on role change, suspension, or deletion.
 */
export function invalidateActiveUserCache(userId?: string): void {
  if (userId) {
    activeUserCache.delete(userId)
  } else {
    activeUserCache.clear()
  }
}
