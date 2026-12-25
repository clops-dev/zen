import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { Hono } from "hono"
import { adminApi } from "./admin-api"
import { invalidateActiveUserCache } from "../lib/active-user"
import { resetSql, setSql } from "../lib/db"
import { issueSession, SESSION_COOKIE } from "../lib/session"

describe("admin account suspension controls", () => {
  const users = new Map<string, any>()
  const sessions: any[] = []

  const mockSql: any = (strings: TemplateStringsArray, ...values: any[]) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim().toLowerCase()

    if (query.includes("insert into sessions")) {
      sessions.push({
        id: `session-${sessions.length + 1}`,
        token_hash: values[0],
        user_id: values[1],
        last_seen_at: new Date(),
        expires_at: values[4],
        mfa_verified: values[5],
        revoked: false,
      })
      return []
    }
    if (query.includes("from sessions") && query.includes("token_hash")) {
      return sessions.filter(s => s.token_hash === values[0])
    }
    if (query.includes("from users u")) {
      const user = users.get(values[0])
      return user ? [{ id: user.id, email: user.email, role: user.role, user_status: user.status }] : []
    }
    if (query.includes("select exists")) return [{ exists: true }]
    if (query.includes("select email from users")) {
      const user = users.get(values[0])
      return user ? [{ email: user.email }] : []
    }
    if (query.includes("select id, email, status, credits_frozen from users")) {
      const user = users.get(values[0])
      return user ? [{ ...user }] : []
    }
    if (query.includes("select id from users")) {
      return users.has(values[0]) ? [{ id: values[0] }] : []
    }
    if (query.startsWith("update users")) {
      const user = users.get(values.at(-1))
      if (!user) return []
      if (query.includes("set status = ?")) user.status = values[0]
      if (query.includes("set status = 'active'")) user.status = "active"
      if (query.includes("set status = 'suspended'")) user.status = "suspended"
      if (query.includes("credits_frozen = true")) user.credits_frozen = true
      if (query.includes("credits_frozen = false")) user.credits_frozen = false
      return []
    }
    if (query.startsWith("update sessions") && query.includes("where user_id")) {
      for (const session of sessions) {
        if (session.user_id === values[0]) session.revoked = true
      }
      return []
    }
    if (query.startsWith("update sessions") && query.includes("where id")) return []
    if (query.includes("insert into audit_logs")) return []
    return []
  }

  const app = new Hono().route("/admin-api", adminApi)

  beforeEach(() => {
    users.clear()
    sessions.length = 0
    users.set("admin-1", { id: "admin-1", email: "admin@example.com", role: "admin", status: "active" })
    users.set("user-1", { id: "user-1", email: "user@example.com", role: "user", status: "active", credits_frozen: false })
    setSql(mockSql)
    invalidateActiveUserCache()
  })

  afterEach(() => {
    resetSql()
    invalidateActiveUserCache()
  })

  test("flagged-account actions can suspend and restore access", async () => {
    const targetToken = "target-session-token-for-test"
    sessions.push({
      id: "target-session",
      token_hash: createHash("sha256").update(targetToken).digest("hex"),
      user_id: "user-1",
      last_seen_at: new Date(),
      expires_at: new Date(Date.now() + 60_000),
      revoked: false,
    })
    const adminSession = await issueSession("admin-1", "admin", { mfa: true })
    const headers = { cookie: `${SESSION_COOKIE}=${adminSession.token}` }

    const suspended = await app.request("/admin-api/flagged-accounts/user-1/action", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ action: "suspend" }),
    })

    expect(suspended.status).toBe(200)
    expect(users.get("user-1").status).toBe("suspended")
    expect(sessions.find(s => s.id === "target-session").revoked).toBe(true)

    const restored = await app.request("/admin-api/flagged-accounts/user-1/action", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ action: "unsuspend" }),
    })

    expect(restored.status).toBe(200)
    expect(users.get("user-1").status).toBe("active")
    expect(users.get("user-1").credits_frozen).toBe(false)
  })
})
