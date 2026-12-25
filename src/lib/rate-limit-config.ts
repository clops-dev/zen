export const DEFAULT_GATEWAY_RATE_LIMIT_RPM = 0
export const DEFAULT_MAX_CONCURRENT_STREAMS_PER_USER = 0
export const GATEWAY_RATE_LIMIT_WINDOW_MS = 60_000
export const GATEWAY_TOKEN_LIMIT_WINDOW_MS = 60_000

export type SubscriptionTier = "free" | "pro" | "enterprise"
export interface RateLimitIdentity {
  role?: "user" | "admin"
  tier?: SubscriptionTier
}

function configuredLimit(name: string): number | undefined {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === "") return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function tierLimit(prefix: string, identity: RateLimitIdentity, fallback: number): number {
  const suffix = identity.role === "admin" ? "ADMIN" : (identity.tier ?? "free").toUpperCase()
  return configuredLimit(`${prefix}_${suffix}`) ?? fallback
}

export function gatewayRateLimitRpm(): number {
  return configuredLimit("GATEWAY_RATE_LIMIT_RPM") ?? DEFAULT_GATEWAY_RATE_LIMIT_RPM
}

/** Per-tier override; an unset tier inherits the existing global setting. */
export function gatewayRateLimitRpmFor(identity: RateLimitIdentity, fallback = gatewayRateLimitRpm()): number {
  return tierLimit("GATEWAY_RATE_LIMIT_RPM", identity, fallback)
}

/** Token budget is opt-in until representative production capacity is measured. */
export function gatewayTokenLimitTpmFor(identity: RateLimitIdentity): number {
  return tierLimit("GATEWAY_TOKEN_LIMIT_TPM", identity, 0)
}

/** Concurrent stream ceiling is separately configurable for every plan/admin. */
export function maxConcurrentStreamsFor(identity: RateLimitIdentity): number {
  return tierLimit(
    "MAX_CONCURRENT_STREAMS_PER_USER",
    identity,
    configuredLimit("MAX_CONCURRENT_STREAMS_PER_USER") ?? DEFAULT_MAX_CONCURRENT_STREAMS_PER_USER,
  )
}
