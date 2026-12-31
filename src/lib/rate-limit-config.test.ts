import { describe, expect, test } from "bun:test"
import {
  DEFAULT_GATEWAY_RATE_LIMIT_IP_RPM,
  DEFAULT_GATEWAY_RATE_LIMIT_RPM,
  DEFAULT_MAX_CONCURRENT_STREAMS_PER_USER,
  GATEWAY_RATE_LIMIT_WINDOW_MS,
  GATEWAY_TOKEN_LIMIT_WINDOW_MS,
  gatewayRateLimitRpm,
  gatewayRateLimitRpmFor,
  gatewayTokenLimitTpmFor,
  maxConcurrentStreamsFor,
} from "./rate-limit-config"

describe("gateway rate limit config", () => {
  test("limits requests and streams by default, with room for several agents", () => {
    expect(DEFAULT_GATEWAY_RATE_LIMIT_RPM).toBe(600)
    expect(DEFAULT_MAX_CONCURRENT_STREAMS_PER_USER).toBe(32)
    // Customers behind one office address must not block each other.
    expect(DEFAULT_GATEWAY_RATE_LIMIT_IP_RPM).toBe(0)
    expect(GATEWAY_RATE_LIMIT_WINDOW_MS).toBe(60_000)
    expect(GATEWAY_TOKEN_LIMIT_WINDOW_MS).toBe(60_000)
  })

  test("allows an operator-configured request cap", () => {
    const previous = process.env.GATEWAY_RATE_LIMIT_RPM
    process.env.GATEWAY_RATE_LIMIT_RPM = "120"
    expect(gatewayRateLimitRpm()).toBe(120)
    if (previous === undefined) delete process.env.GATEWAY_RATE_LIMIT_RPM
    else process.env.GATEWAY_RATE_LIMIT_RPM = previous
  })

  test("supports an explicit unlimited setting", () => {
    const previous = process.env.GATEWAY_RATE_LIMIT_RPM
    process.env.GATEWAY_RATE_LIMIT_RPM = "0"
    expect(gatewayRateLimitRpm()).toBe(0)
    if (previous === undefined) delete process.env.GATEWAY_RATE_LIMIT_RPM
    else process.env.GATEWAY_RATE_LIMIT_RPM = previous
  })

  test("supports separate tier limits and a distinct admin override", () => {
    const names = [
      "GATEWAY_RATE_LIMIT_RPM", "GATEWAY_RATE_LIMIT_RPM_FREE", "GATEWAY_RATE_LIMIT_RPM_PRO",
      "GATEWAY_RATE_LIMIT_RPM_ADMIN", "GATEWAY_TOKEN_LIMIT_TPM_PRO",
      "MAX_CONCURRENT_STREAMS_PER_USER_ENTERPRISE",
    ]
    const previous = new Map(names.map(name => [name, process.env[name]]))
    try {
      process.env.GATEWAY_RATE_LIMIT_RPM = "900"
      process.env.GATEWAY_RATE_LIMIT_RPM_FREE = "240"
      process.env.GATEWAY_RATE_LIMIT_RPM_PRO = "600"
      process.env.GATEWAY_RATE_LIMIT_RPM_ADMIN = "0"
      process.env.GATEWAY_TOKEN_LIMIT_TPM_PRO = "1200000"
      process.env.MAX_CONCURRENT_STREAMS_PER_USER_ENTERPRISE = "12"

      expect(gatewayRateLimitRpmFor({ tier: "free" })).toBe(240)
      expect(gatewayRateLimitRpmFor({ tier: "pro" })).toBe(600)
      expect(gatewayRateLimitRpmFor({ tier: "enterprise" })).toBe(900)
      expect(gatewayRateLimitRpmFor({ role: "admin", tier: "enterprise" })).toBe(0)
      expect(gatewayTokenLimitTpmFor({ tier: "pro" })).toBe(1_200_000)
      expect(maxConcurrentStreamsFor({ tier: "enterprise" })).toBe(12)
      expect(gatewayTokenLimitTpmFor({ tier: "free" })).toBe(0)
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})
