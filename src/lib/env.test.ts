import { describe, expect, test } from "bun:test"
import { envSchema, publicUrlProblem } from "./env"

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
    APP_URL: "https://zencode.example.com", WEB_URL: "https://zencode.example.com",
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

describe("G-22: public addresses in production", () => {
  const production = {
    ...required, NODE_ENV: "production", PROVIDER_KEY_SECRET: "p".repeat(32),
    APP_URL: "https://zencode.example.com", WEB_URL: "https://zencode.example.com",
  }
  const issues = (extra: Record<string, string | undefined>) =>
    envSchema.safeParse({ ...production, ...extra }).error?.issues.map((issue) => issue.path.join(".")) ?? []

  test("good addresses are accepted", () => expect(issues({})).toEqual([]))

  for (const name of ["APP_URL", "WEB_URL"]) {
    for (const value of [
      undefined, "http://zencode.example.com", "https://localhost", "https://gateway", "https://127.0.0.1", "https://192.168.1.5:8787",
      "https://10.0.0.1", "https://[::1]", "https://[fd00::1]", "https://zen.local", "https://2130706433",
    ]) {
      test(`${name}=${value} is refused`, () => expect(issues({ [name]: value })).toEqual([name]))
    }
  }

  test("the reason is readable", () => {
    expect(publicUrlProblem(undefined)).toBe("is required in production")
    expect(publicUrlProblem("https://10.0.0.1")).toBe("must be a public address in production, not 10.0.0.1")
  })

  test("development needs neither", () => expect(envSchema.safeParse(required).success).toBe(true))
})
