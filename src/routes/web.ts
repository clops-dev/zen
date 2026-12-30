import { Hono, type Context } from "hono"
import { setCookie, getCookie } from "hono/cookie"
import { randomBytes } from "node:crypto"
import { sql } from "../lib/db"
import { verifySession, getSessionToken } from "../lib/session"
import { getActiveUser } from "../lib/active-user"
import { csrfProtection } from "../middleware/csrf"
import { requireSession } from "../middleware/session-auth"
import { layoutHtml, escape, LOGO } from "../lib/html"
import { HOME, NAME } from "../lib/brand"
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

  let error = c.req.query("error") ? "This code has expired or is not valid. Run `nezcode login` again in your terminal." : ""

  // When a code is provided, look up the device request and show consent screen
  if (rawCode) {
    const req = await getDeviceRequestByUserCode(rawCode)
    if (!req) {
      error = "Invalid device code. Please check your terminal and try again."
    } else if (req.locked) {
      error = "This device authorization has been locked due to too many failed attempts. Run `nezcode login` again in your terminal."
    } else if (new Date(req.expires_at) < new Date() || req.status === "expired") {
      error = "This device authorization request has expired. Run `nezcode login` again in your terminal."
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
        <div class="center-card">
          <div class="brandmark">${LOGO}</div>
          <h1>Connect this device?</h1>
          <p class="lead">VS Code or a terminal asks to use your account.</p>

          <div class="facts">
            <div><span>Confirmation code</span><span class="code">${escape(formattedCode)}</span></div>
            <div><span>Requested from</span><span>${escape(locationLabel)}</span></div>
            <div><span>Program</span><span>${escape(req.user_agent || NAME)}</span></div>
            <div><span>Time</span><span>${escape(requestedTime)}</span></div>
          </div>

          <p class="error-box"><strong>Is this you?</strong> Continue only if you started this in your own editor or terminal, and the code is the same. Never approve a code that someone sent you.</p>

          <form method="POST" action="/device/approve">
            <input type="hidden" name="user_code" value="${escape(req.user_code)}">
            <input type="hidden" name="csrf_token" value="${escape(csrfToken)}">
            <button type="submit" name="decision" value="approve" class="primary">Connect this device</button>
            <button type="submit" name="decision" value="deny">Refuse</button>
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
      <div class="brandmark">${LOGO}</div>
      <h1>Connect a device</h1>
      <p class="lead">Enter the 8-character confirmation code shown in VS Code or in your terminal.</p>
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
    <div class="center-card">
      <div class="brandmark">${LOGO}</div>
      <h1>${refused ? "Device refused" : "You are connected"}</h1>
      <p class="lead">${refused
        ? "This device did not get access. You can close this tab."
        : "You can close this tab and go back to VS Code or your terminal."}</p>
      <a href="${HOME}" class="primary">Go to my account</a>
    </div>
  </div>`
  return c.html(layoutHtml(refused ? "device refused" : "device authorized", "", successBody))
})
