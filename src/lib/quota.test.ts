import { describe, test, expect, beforeEach } from "bun:test"
import { checkQuota } from "./quota"
import { setSql } from "./db"

describe("Quota and Credit Freeze checks", () => {
  let userRows: any[] = []
  let userCreditRows: any[] = []
  let failFreezeLookup = false

  beforeEach(() => {
    userRows = []
    userCreditRows = []
    failFreezeLookup = false

    const mockSql: any = (strings: TemplateStringsArray, ...values: any[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim().toLowerCase()

      // SELECT credits_frozen FROM users
      if (q.includes("from users") && q.includes("credits_frozen")) {
        if (failFreezeLookup) throw new Error("freeze lookup unavailable")
        const uid = values.at(-1)
        const u = userRows.find(x => x.id === uid)
        return u ? [{ ...u, balance_dt: userCreditRows.find(x => x.user_id === uid)?.balance_dt ?? 0 }] : []
      }

      if (q.includes("from user_credits")) {
        const uid = values[0]
        const balance = userCreditRows.find(x => x.user_id === uid)
        return balance ? [balance] : []
      }

      return []
    }

    setSql(mockSql)
  })

  test("user with positive credits and credits_frozen = false is allowed", async () => {
    userRows.push({ id: "user-ok", credits_frozen: false, credits_freeze_reason: null })
    userCreditRows.push({ user_id: "user-ok", balance_dt: 15, updated_at: new Date().toISOString() })

    const res = await checkQuota("user-ok", 0.0001)
    expect(res.allowed).toBe(true)
    expect(res.remainingUsd).toBeGreaterThan(0)
  })

  test("user with credits_frozen = true is denied with reason: credits_frozen", async () => {
    userRows.push({ id: "user-frozen", credits_frozen: true, credits_freeze_reason: "device_id_collision" })
    userCreditRows.push({ user_id: "user-frozen", balance_dt: 15, updated_at: new Date().toISOString() })

    const res = await checkQuota("user-frozen", 0.0001)
    expect(res.allowed).toBe(false)
    expect(res.reason).toBe("credits_frozen")
    expect(res.remainingUsd).toBe(0)
  })

  test("user with 0 balance is denied with reason: insufficient_credits", async () => {
    userRows.push({ id: "user-zero", credits_frozen: false, credits_freeze_reason: null })
    userCreditRows.push({ user_id: "user-zero", balance_dt: 0, updated_at: new Date().toISOString() })

    const res = await checkQuota("user-zero", 0.0001)
    expect(res.allowed).toBe(false)
    expect(res.reason).toBe("insufficient_credits")
  })

  test("quota uses the authoritative balance even when ledger and usage rows are empty", async () => {
    userRows.push({ id: "user-admin-grant", credits_frozen: false, credits_freeze_reason: null })
    userCreditRows.push({ user_id: "user-admin-grant", balance_dt: 15, updated_at: new Date().toISOString() })

    const res = await checkQuota("user-admin-grant", 0.0001)
    expect(res.allowed).toBe(true)
    expect(res.remainingUsd).toBe(5)
  })

  test("quota lookup errors do not bypass a frozen-credit check", async () => {
    failFreezeLookup = true
    userCreditRows.push({ user_id: "user-frozen-db-error", balance_dt: 15, updated_at: new Date().toISOString() })

    await expect(checkQuota("user-frozen-db-error", 0.0001)).rejects.toThrow("freeze lookup unavailable")
  })
})
