import { describe, expect, test } from "bun:test"
import { envSchema } from "./env"

const required = {
  DATABASE_URL: "postgresql://example.test/db",
  SESSION_SECRET: "x".repeat(32),
  ADMIN_EMAIL: "admin@example.test",
  ADMIN_PASSWORD: "validpass",
}

describe("ADMIN_MFA_REQUIRED", () => {
  test("parses false and 0 as false, and defaults to true", () => {
    expect(envSchema.parse({ ...required, ADMIN_MFA_REQUIRED: "false" }).ADMIN_MFA_REQUIRED).toBe(false)
    expect(envSchema.parse({ ...required, ADMIN_MFA_REQUIRED: "0" }).ADMIN_MFA_REQUIRED).toBe(false)
    expect(envSchema.parse(required).ADMIN_MFA_REQUIRED).toBe(true)
  })
})

describe("PROVIDER_KEY_SECRET in production", () => {
  const base = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db", SESSION_SECRET: "s".repeat(32),
    ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: "password123",
  }
  const check = (extra: Record<string, string>) => envSchema.safeParse({ ...base, ...extra }).success

  test("production refuses to start without its own strong value", () => {
    expect(check({ NODE_ENV: "production" })).toBe(false)
    expect(check({ NODE_ENV: "production", PROVIDER_KEY_SECRET: "" })).toBe(false)
    expect(check({ NODE_ENV: "production", PROVIDER_KEY_SECRET: "short" })).toBe(false)
    expect(check({ NODE_ENV: "production", PROVIDER_KEY_SECRET: base.SESSION_SECRET })).toBe(false)
    expect(check({ NODE_ENV: "production", PROVIDER_KEY_SECRET: "p".repeat(32) })).toBe(true)
  })

  test("development still starts without it", () => {
    expect(check({})).toBe(true)
  })
})
