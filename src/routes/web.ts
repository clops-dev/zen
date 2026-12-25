import { Hono, type Context } from "hono"
import { setCookie, getCookie } from "hono/cookie"
import { randomBytes } from "node:crypto"
import { sql } from "../lib/db"
import { verifySession, getSessionToken } from "../lib/session"
import { getActiveUser } from "../lib/active-user"
import { csrfProtection } from "../middleware/csrf"
import { requireSession } from "../middleware/session-auth"
import { layoutHtml, escape } from "../lib/html"
import { generateApiKey } from "../lib/apikeys"
import { answerDevice, getDeviceRequestByUserCode, recordFailedUserCodeAttempt } from "./device-auth"
import { formatUserCode, normalizeUserCode, coarseLocationForIp } from "../lib/device-code"
export const web = new Hono()

web.use("/dashboard/*", csrfProtection())

// ---------------------------------------------------------------------------
// Dashboard — a logged-in user's API keys, administrators included
// ---------------------------------------------------------------------------

/** `created` is a new key. It is only ever in the answer that created it, never
 * in an address, where history and proxy logs would keep it. */
async function dashboard(c: Context, created?: string) {
  const session = c.var.session
  const [user] = await sql`SELECT email FROM users WHERE id = ${session.userId}`
  const keys = await sql`
    SELECT id, key_prefix, label, created_at, last_used_at, revoked
    FROM api_keys WHERE user_id = ${session.userId} ORDER BY created_at DESC
  `

  const body = `
  <main>
  <h1>API keys</h1>
  <p class="lead">Signed in as ${escape(user?.email ?? "")}. A key gives access to your credits: never share it.</p>

  ${created ? `
  <div class="success-box">
    New API key. Copy it now, it is not shown again:<br>
    <code class="mono-block">${escape(created)}</code>
  </div>` : ""}

  <table>
    <thead><tr><th>key</th><th>label</th><th>created</th><th>last used</th><th>status</th><th></th></tr></thead>
    <tbody>
    ${keys.length ? keys.map(k => `<tr>
      <td><code>${escape(k.key_prefix)}…</code></td>
      <td>${escape(k.label ?? "—")}</td>
      <td>${new Date(k.created_at).toLocaleString()}</td>
      <td>${k.last_used_at ? new Date(k.last_used_at).toLocaleString() : `<span class="muted">never</span>`}</td>
      <td><span class="badge ${k.revoked ? "rejected" : "good"}">${k.revoked ? "revoked" : "active"}</span></td>
      <td style="text-align:right">${!k.revoked ? `<form method="POST" action="/dashboard/api-keys/${escape(k.id)}/revoke"><button type="submit" class="danger">Revoke</button></form>` : ""}</td>
    </tr>`).join("") : `<tr><td colspan="6" class="muted" style="text-align:center;padding:32px">No API keys yet</td></tr>`}
    </tbody>
  </table>

  <h2>Create a key</h2>
  <form method="POST" action="/dashboard/api-keys" class="form-row">
    <input name="label" placeholder="label (e.g. 'laptop')" style="flex:1;min-width:240px">
    <button type="submit" class="primary">Create API key</button>
  </form>
  </main>`

  c.header("Cache-Control", "no-store")
  return c.html(layoutHtml("API keys", "dashboard", body, { role: session.role }))
}

web.get("/dashboard", requireSession(), (c) => dashboard(c))

web.post("/dashboard/api-keys", requireSession(), async (c) => {
  const session = c.var.session
  const body = await c.req.parseBody()
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 128) : null

  const { raw, hash, prefix } = generateApiKey()
  await sql`INSERT INTO api_keys (user_id, key_hash, key_prefix, label) VALUES (${session.userId}, ${hash}, ${prefix}, ${label})`
  return dashboard(c, raw)
})

web.post("/dashboard/api-keys/:id/revoke", requireSession(), async (c) => {
  const session = c.var.session
  await sql`UPDATE api_keys SET revoked = true WHERE id = ${c.req.param("id")} AND user_id = ${session.userId}`
  return c.redirect("/dashboard", 303)
})

// ---------------------------------------------------------------------------
// RFC 8628 Device Authorization Consent Flow
// ---------------------------------------------------------------------------

web.get("/device", async (c) => {
  const token = getSessionToken(c)
  const session = token ? await verifySession(token) : null
  const rawCode = (c.req.query("user_code") || c.req.query("code") || "").trim()

  // Requirement 6: Bind approval to the logged-in user session; reject if no session
  if (!session) {
    const returnPath = rawCode ? `/device?user_code=${encodeURIComponent(rawCode)}` : `/device`
    return c.redirect(`/login?error=login_required_for_device&redirect=${encodeURIComponent(returnPath)}`, 303)
  }

  const activeUser = await getActiveUser(session.userId)
  if (!activeUser) return c.redirect("/login?error=login_required_for_device", 303)

  let error = c.req.query("error") ? "This code has expired or is not valid. Run `zencode login` again in your terminal." : ""

  // When a code is provided, look up the device request and show consent screen
  if (rawCode) {
    const req = await getDeviceRequestByUserCode(rawCode)
    if (!req) {
      error = "Invalid device code. Please check your terminal and try again."
    } else if (req.locked) {
      error = "This device authorization has been locked due to too many failed attempts. Run `zencode login` again in your terminal."
    } else if (new Date(req.expires_at) < new Date() || req.status === "expired") {
      error = "This device authorization request has expired. Run `zencode login` again in your terminal."
    } else if (req.status !== "pending") {
      error = "This device code is no longer pending or has already been used."
    } else {
      // Valid pending request — show explicit consent screen with CSRF token
      const csrfToken = randomBytes(24).toString("hex")
      setCookie(c, "zen_device_csrf", csrfToken, {
        httpOnly: true,
        path: "/",
        maxAge: 600,
        sameSite: "Lax",
        ...(process.env.NODE_ENV !== "development" ? { secure: true } : {}),
      })

      const locationLabel = coarseLocationForIp(req.ip_address)
      const requestedTime = new Date(req.created_at).toUTCString()
      const formattedCode = formatUserCode(req.user_code)

      const consentBody = `
      <div class="center-wrap">
        <div class="center-card" style="max-width:440px">
          <div class="brandmark"><span class="mark">z</span>zen-gateway</div>
          <h1 style="margin-bottom:8px">Authorize this device?</h1>
          <p class="lead" style="margin-bottom:20px">A command-line terminal is requesting API access to your account.</p>

          <div style="background:#171717;border:1px solid #262626;border-radius:8px;padding:16px;margin-bottom:20px;text-align:left;font-size:13px;line-height:1.6">
            <div style="display:flex;justify-content:space-between;border-bottom:1px solid #262626;padding-bottom:8px;margin-bottom:8px">
              <span style="color:#8c8c8c">Confirmation Code</span>
              <strong style="font-family:monospace;font-size:16px;letter-spacing:1px;color:var(--accent)">${escape(formattedCode)}</strong>
            </div>
            <div style="display:flex;justify-content:space-between;margin-bottom:4px">
              <span style="color:#8c8c8c">Requesting IP</span>
              <span>${escape(locationLabel)}</span>
            </div>
            <div style="display:flex;justify-content:space-between;margin-bottom:4px">
              <span style="color:#8c8c8c">User-Agent</span>
              <span style="font-family:monospace;font-size:11px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escape(req.user_agent || "ZEN CLI")}</span>
            </div>
            <div style="display:flex;justify-content:space-between">
              <span style="color:#8c8c8c">Time</span>
              <span style="font-size:12px">${escape(requestedTime)}</span>
            </div>
          </div>

          <div style="background:rgba(239, 68, 68, 0.12);border:1px solid rgba(239, 68, 68, 0.4);color:#fca5a5;padding:12px 14px;border-radius:6px;margin-bottom:20px;font-size:12px;text-align:left;line-height:1.4">
            <strong>⚠️ Warning:</strong> only continue if you started this in your own terminal. Never approve codes sent to you by anyone else.
          </div>

          <form method="POST" action="/device/approve">
            <input type="hidden" name="user_code" value="${escape(req.user_code)}">
            <input type="hidden" name="csrf_token" value="${escape(csrfToken)}">
            <button type="submit" name="decision" value="approve" class="primary" style="width:100%;margin-bottom:8px">Authorize Device</button>
            <button type="submit" name="decision" value="deny" style="width:100%">Refuse</button>
          </form>
        </div>
      </div>`

      return c.html(layoutHtml("authorize device", "", consentBody))
    }
  }

  // Default: Code entry screen
  const entryBody = `
  <div class="center-wrap">
    <div class="center-card">
      <div class="brandmark"><span class="mark">z</span>zen-gateway</div>
      <h1>Connect CLI Device</h1>
      <p class="lead">Enter the 8-character confirmation code shown in your terminal.</p>
      <form method="GET" action="/device">
        <input type="text" name="user_code" placeholder="XXXX-XXXX" required autofocus maxlength="12"
               style="font-family:monospace;letter-spacing:3px;font-size:18px;text-align:center;text-transform:uppercase">
        <button type="submit" class="primary">Continue</button>
      </form>
    </div>
  </div>`
  return c.html(layoutHtml("connect device", "", entryBody, { error }))
})

web.post("/device", async (c) => {
  const body = await c.req.parseBody()
  const code = String(body.user_code || body.code || "")
  return c.redirect(`/device?user_code=${encodeURIComponent(code)}`, 303)
})

web.post("/device/approve", async (c) => {
  const token = getSessionToken(c)
  const session = token ? await verifySession(token) : null
  if (!session) {
    return c.redirect("/login?error=login_required_for_device", 303)
  }

  const body = await c.req.parseBody()
  const submittedCsrf = String(body.csrf_token ?? "")
  const cookieCsrf = getCookie(c, "zen_device_csrf")

  // Enforce CSRF protection
  if (!submittedCsrf || !cookieCsrf || submittedCsrf !== cookieCsrf) {
    return c.html(
      layoutHtml(
        "forbidden",
        "",
        "<div class='center-wrap'><div class='center-card'><h1>403 Forbidden</h1><p class='lead'>Missing or invalid CSRF token. Authorization rejected.</p></div></div>",
      ),
      403,
    )
  }
  setCookie(c, "zen_device_csrf", "", { path: "/", maxAge: 0 })

  const activeUser = await getActiveUser(session.userId)
  if (!activeUser) return c.redirect("/login?error=login_required_for_device", 303)

  const rawCode = String(body.user_code ?? "")
  const refused = body.decision === "deny"
  const ok = await answerDevice(rawCode, session.userId, refused ? "denied" : "approved")
  if (!ok) {
    await recordFailedUserCodeAttempt(rawCode)
    return c.redirect("/device?error=code_expired_or_invalid", 303)
  }

  const successBody = `
  <div class="center-wrap">
    <div class="center-card" style="text-align:center">
      <div class="brandmark" style="justify-content:center"><span class="mark">z</span>zen-gateway</div>
      <h1 style="text-align:center;color:var(--accent)">${refused ? "Device refused" : "✓ Device Authorized"}</h1>
      <p class="muted" style="text-align:center;margin-top:12px">${refused
        ? "This device did not get access. You can close this tab."
        : "You have approved this device. You can now close this tab and return to your terminal."}</p>
      <div style="margin-top:24px">
        <a href="/zencode/app/dashboard" class="primary" style="display:inline-block;padding:8px 16px;border-radius:6px;background:var(--accent);color:#fff">Go to Dashboard</a>
      </div>
    </div>
  </div>`
  return c.html(layoutHtml(refused ? "device refused" : "device authorized", "", successBody))
})
