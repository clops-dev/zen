import type { MiddlewareHandler, Context } from "hono"
import { sql, withDbResilience } from "../lib/db"
import { env } from "../lib/env"
import { getClientIp } from "../lib/client-ip"
import {
  DEFAULT_MAX_CONCURRENT_STREAMS_PER_USER,
  GATEWAY_TOKEN_LIMIT_WINDOW_MS,
  gatewayRateLimitRpmFor,
} from "../lib/rate-limit-config"

export interface RateLimitDecision {
  allowed: boolean
  count: number
  resetAt: number
}

/** Per-replica in-memory limiter used for unit tests or as a safe fallback. */
export class MemoryRateLimiter {
  private windows = new Map<string, { count: number; resetAt: number }>()
  private streamSlots = new Map<string, Set<string>>() // key -> Set of slotIds

  check(key: string, limit: number, windowMs: number, now = Date.now(), units = 1): RateLimitDecision {
    const resetAt = Math.floor(now / windowMs) * windowMs + windowMs
    const existing = this.windows.get(key)
    const entry = !existing || existing.resetAt <= now
      ? { count: 0, resetAt }
      : existing
    entry.count += units
    this.windows.set(key, entry)

    // Opportunistic cleanup
    if (this.windows.size > 10_000) {
      for (const [oldKey, old] of this.windows) {
        if (old.resetAt <= now) this.windows.delete(oldKey)
      }
    }
    return { allowed: entry.count <= limit, count: entry.count, resetAt: entry.resetAt }
  }

  reserve(key: string, limit: number, windowMs: number, units: number, now = Date.now()): RateLimitDecision {
    const resetAt = Math.floor(now / windowMs) * windowMs + windowMs
    const existing = this.windows.get(key)
    const entry = !existing || existing.resetAt <= now ? { count: 0, resetAt } : existing
    if (entry.count + units > limit) {
      return { allowed: false, count: entry.count, resetAt: entry.resetAt }
    }
    entry.count += units
    this.windows.set(key, entry)
    if (this.windows.size > 10_000) {
      for (const [oldKey, old] of this.windows) {
        if (old.resetAt <= now) this.windows.delete(oldKey)
      }
    }
    return { allowed: true, count: entry.count, resetAt: entry.resetAt }
  }

  acquireStreamSlot(key: string, maxConcurrent: number): { acquired: boolean; slotId?: string } {
    if (maxConcurrent <= 0) return { acquired: true }
    let slots = this.streamSlots.get(key)
    if (!slots) {
      slots = new Set()
      this.streamSlots.set(key, slots)
    }
    if (slots.size >= maxConcurrent) {
      return { acquired: false }
    }
    const slotId = `slot-${Math.random().toString(36).slice(2, 9)}`
    slots.add(slotId)
    return { acquired: true, slotId }
  }

  releaseStreamSlot(key: string, slotId: string): void {
    const slots = this.streamSlots.get(key)
    if (slots) slots.delete(slotId)
  }

  clear(): void {
    this.windows.clear()
    this.streamSlots.clear()
  }
}

export const memoryRateLimiter = new MemoryRateLimiter()

/**
 * Checks and increments rate limit for a given key.
 * Uses atomic Postgres upsert across replicas, or in-memory limiter in tests / fallback.
 */
export async function checkKeyRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<RateLimitDecision> {
  if (env.RATE_LIMIT_BACKEND === "memory") {
    return memoryRateLimiter.check(key, limit, windowMs, now)
  }

  const windowStart = new Date(Math.floor(now / windowMs) * windowMs)
  const resetAt = windowStart.getTime() + windowMs

  try {
    const rows = await withDbResilience(() => sql`
      INSERT INTO rate_limits (key, window_start, count)
      VALUES (${key}, ${windowStart}, 1)
      ON CONFLICT (key, window_start) DO UPDATE
        SET count = rate_limits.count + 1
      RETURNING count
    `)
    const count = Number(rows[0]?.count ?? 1)
    return { allowed: count <= limit, count, resetAt }
  } catch (err) {
    // Safe default for gateway: fall back to memory limiter rather than crashing
    console.warn("[rate-limit] Postgres error, falling back to local memory limiter:", err)
    return memoryRateLimiter.check(key, limit, windowMs, now)
  }
}

/** Reserve estimated request tokens from a fixed one-minute budget. */
export async function checkTokenRateLimit(
  key: string,
  tokens: number,
  limit: number,
  now = Date.now(),
): Promise<RateLimitDecision> {
  const windowMs = GATEWAY_TOKEN_LIMIT_WINDOW_MS
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs)
  const resetAt = windowStart.getTime() + windowMs
  if (limit <= 0 || tokens <= 0) return { allowed: true, count: 0, resetAt }

  const tokenKey = `tokens:${key}`
  if (env.RATE_LIMIT_BACKEND === "memory") {
    return memoryRateLimiter.reserve(tokenKey, limit, windowMs, tokens, now)
  }

  try {
    const rows = await withDbResilience(() => sql`
      INSERT INTO token_rate_limits (key, window_start, token_count)
      SELECT ${key}, ${windowStart}, ${tokens} WHERE ${tokens} <= ${limit}
      ON CONFLICT (key, window_start) DO UPDATE
        SET token_count = token_rate_limits.token_count + EXCLUDED.token_count
        WHERE token_rate_limits.token_count + EXCLUDED.token_count <= ${limit}
      RETURNING token_count
    `)
    if (rows.length > 0) {
      return { allowed: true, count: Number(rows[0]?.token_count ?? tokens), resetAt }
    }
    const existingRows = await withDbResilience(() => sql`
      SELECT token_count FROM token_rate_limits WHERE key = ${key} AND window_start = ${windowStart}
    `)
    return { allowed: false, count: Number(existingRows[0]?.token_count ?? 0), resetAt }
  } catch (err) {
    console.warn("[rate-limit] token budget DB error, falling back to local memory limiter:", err)
    return memoryRateLimiter.reserve(tokenKey, limit, windowMs, tokens, now)
  }
}

export const MAX_CONCURRENT_STREAMS_PER_USER = Number(
  process.env.MAX_CONCURRENT_STREAMS_PER_USER ?? DEFAULT_MAX_CONCURRENT_STREAMS_PER_USER,
)

/**
 * Acquire a concurrency slot for streaming requests.
 * Tracked in Postgres (active_stream_slots) across replicas, or memory in tests.
 */
export async function acquireStreamSlot(
  userId: string,
  maxConcurrent: number = MAX_CONCURRENT_STREAMS_PER_USER,
): Promise<{ acquired: boolean; slotId?: string }> {
  if (maxConcurrent <= 0) return { acquired: true }
  const key = `user:${userId}`
  if (env.RATE_LIMIT_BACKEND === "memory") {
    return memoryRateLimiter.acquireStreamSlot(key, maxConcurrent)
  }

  try {
    // Serialize acquisitions for this user across replicas. A transaction-
    // scoped advisory lock closes the former SELECT-count/INSERT race, where
    // a simultaneous burst could have every request observe an empty set.
    return await withDbResilience(() => sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
      await tx`DELETE FROM active_stream_slots WHERE key = ${key} AND expires_at < now()`

      const rows = await tx`
        SELECT count(*)::int AS cnt FROM active_stream_slots WHERE key = ${key} AND expires_at >= now()
      `
      const current = Number(rows[0]?.cnt ?? 0)
      if (current >= maxConcurrent) return { acquired: false }

      // Keep the safety lease longer than the app's hard stream timeout so a
      // legitimate long-running stream cannot lose its slot while still open.
      const leaseMs = env.UPSTREAM_MAX_STREAM_DURATION_MS + 60_000
      const slotRows = await tx`
        INSERT INTO active_stream_slots (key, expires_at)
        VALUES (${key}, now() + (${leaseMs} * interval '1 millisecond'))
        RETURNING id
      `
      return { acquired: true, slotId: String(slotRows[0]?.id) }
    }))
  } catch (err) {
    // Safe default: fall back to memory limiter
    return memoryRateLimiter.acquireStreamSlot(key, maxConcurrent)
  }
}

/**
 * Release a concurrency slot when a streaming request completes or aborts.
 */
export async function releaseStreamSlot(
  userId: string,
  slotId?: string,
): Promise<void> {
  const key = `user:${userId}`
  if (env.RATE_LIMIT_BACKEND === "memory") {
    if (slotId) memoryRateLimiter.releaseStreamSlot(key, slotId)
    return
  }

  if (slotId) {
    try {
      await withDbResilience(() => sql`
        DELETE FROM active_stream_slots WHERE id = ${slotId}
      `)
    } catch {
      memoryRateLimiter.releaseStreamSlot(key, slotId)
    }
  }
}

/**
 * Rate limit middleware checking TWO independent keys:
 * 1. user:${user.id}
 * 2. ip:${ip}
 *
 * A request is rejected if EITHER limit is exceeded.
 */
export const rateLimit = (
  limit: number,
  windowMs: number,
  ipLimit?: number,
  tierAware = false,
): MiddlewareHandler => async (c, next) => {
  const user = c.var.apiUser
  if (!user) return c.json({ error: "unauthorized" }, 401)
  const effectiveUserLimit = tierAware
    ? gatewayRateLimitRpmFor({ role: user.role, tier: user.tier }, limit)
    : limit
  if (effectiveUserLimit === 0) return next()

  const ip = getClientIp(c)
  const effectiveIpLimit = ipLimit ?? Math.max(effectiveUserLimit, 60)
  const now = Date.now()

  // 1. Check user/API-key limit
  const userDecision = await checkKeyRateLimit(`user:${user.id}`, effectiveUserLimit, windowMs, now)
  // 2. Check IP limit independently
  const ipDecision = await checkKeyRateLimit(`ip:${ip}`, effectiveIpLimit, windowMs, now)

  const failedDecision = !userDecision.allowed ? userDecision : !ipDecision.allowed ? ipDecision : null

  if (failedDecision) {
    const windowResetAt = Math.floor(failedDecision.resetAt / 1000)
    const retryAfterSec = Math.max(1, windowResetAt - Math.floor(now / 1000))
    const isUserLimit = !userDecision.allowed

    c.header("Retry-After", String(retryAfterSec))
    c.header("X-RateLimit-Limit-Requests", String(isUserLimit ? effectiveUserLimit : effectiveIpLimit))
    c.header("X-RateLimit-Remaining-Requests", "0")
    c.header("X-RateLimit-Reset-Requests", String(windowResetAt))

    const errorBody = {
      error: {
        message: `Rate limit exceeded: ${isUserLimit ? effectiveUserLimit : effectiveIpLimit} requests per ${Math.round(windowMs / 1000)}s window. Please retry after ${retryAfterSec}s.`,
        type: "rate_limit_exceeded",
        code: "rate_limit_exceeded",
        limit_reason: isUserLimit ? "requests_per_minute" : "ip_requests_per_minute",
        retry_after: retryAfterSec,
      },
    }

    const acceptHeader = c.req.header("accept") ?? ""
    if (acceptHeader.includes("text/event-stream")) {
      const sseBody = `data: ${JSON.stringify(errorBody)}\n\ndata: [DONE]\n\n`
      return new Response(sseBody, {
        status: 429,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Retry-After": String(retryAfterSec),
        },
      })
    }

    return c.json(errorBody, 429)
  }

  return next()
}
