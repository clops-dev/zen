import { sql, withDbResilience } from "./db"
import type { ComplexityTier } from "./db"
import { DT_PER_USD, MIN_REQUEST_USD } from "./credits"

export interface QuotaStatus {
  /** The account may be used and, when a key was given, the key is not revoked. */
  active: boolean
  role: "user" | "admin"
  /** The account must confirm its email before it may use a model. */
  unverified: boolean
  allowed: boolean
  reason?: string
  remainingUsd: number
  maxComplexityTier: ComplexityTier
}

export function monthStart(): Date {
  const d = new Date()
  d.setUTCDate(1)
  d.setUTCHours(0, 0, 0, 0)
  return d
}

/**
 * Everything that decides whether a user may make an AI request, read from the
 * database in one trip: the account, the key and the credits. Never cached.
 * Subscriptions have been removed — access depends ONLY on available credit balance.
 */
export async function checkQuota(userId: string, estimatedCostUsd = MIN_REQUEST_USD, keyId?: string): Promise<QuotaStatus> {
  const [row] = await withDbResilience(() => sql`
    SELECT u.credits_frozen, u.role, COALESCE(u.status, 'active') AS status,
      u.verification_required AND NOT u.email_verified AS unverified,
      (SELECT revoked FROM api_keys WHERE id = ${keyId ?? null}::uuid) AS revoked,
      COALESCE(c.balance_dt, 0) AS balance_dt
    FROM users u LEFT JOIN user_credits c ON c.user_id = u.id
    WHERE u.id = ${userId}
  `)
  const state = String(row?.status ?? "active").toLowerCase()
  const account = {
    // A key that is gone gives NULL, which is not `false`.
    active: row !== undefined && state !== "deleted" && state !== "suspended" && (!keyId || row.revoked === false),
    role: row?.role === "admin" ? "admin" as const : "user" as const,
    unverified: Boolean(row?.unverified),
  }

  if (row?.credits_frozen) {
    return {
      ...account,
      allowed: false,
      reason: "credits_frozen",
      remainingUsd: 0,
      maxComplexityTier: "trivial",
    }
  }

  const remainingUsd = Number((Number(row?.balance_dt ?? 0) / DT_PER_USD).toFixed(4))

  if (remainingUsd <= 0 || remainingUsd < estimatedCostUsd) {
    return {
      ...account,
      allowed: false,
      reason: "insufficient_credits",
      remainingUsd,
      maxComplexityTier: "trivial",
    }
  }

  return {
    ...account,
    allowed: true,
    remainingUsd,
    maxComplexityTier: "complex",
  }
}

export async function recordUsage(
  userId: string,
  inputTokens: number,
  outputTokens: number,
  costUsd: number,
): Promise<void> {
  const safeCost = Number(costUsd.toFixed(8))
  await withDbResilience(() => sql`
    INSERT INTO monthly_usage (user_id, month, total_input_tokens, total_output_tokens, total_cost_usd, request_count)
    VALUES (${userId}, ${monthStart()}, ${inputTokens}, ${outputTokens}, ${safeCost}, 1)
    ON CONFLICT (user_id, month) DO UPDATE SET
      total_input_tokens = monthly_usage.total_input_tokens + EXCLUDED.total_input_tokens,
      total_output_tokens = monthly_usage.total_output_tokens + EXCLUDED.total_output_tokens,
      total_cost_usd = monthly_usage.total_cost_usd + EXCLUDED.total_cost_usd,
      request_count = monthly_usage.request_count + 1
  `)
}
