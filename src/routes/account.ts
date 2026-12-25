/**
 * Server-rendered account pages: login, second factor, signup, email
 * verification and password reset. Every form goes through the JSON handlers in
 * ./auth, so rate limits, abuse checks and welcome credits exist only once.
 *
 * Pages are in French or English. They work without JavaScript (the CSP allows
 * no inline script).
 */
import { Hono, type Context } from "hono"
import { auth } from "./auth"
import { csrfProtection } from "../middleware/csrf"
import { clearSessionCookie, getSessionToken, revokeSession, verifySession } from "../lib/session"
import { layoutHtml, escape } from "../lib/html"
import { langOf, type Lang } from "../lib/mailer"
import { TERMS_VERSION } from "../lib/terms"

export const account = new Hono()

const EN = {
  login: "Log in", signup: "Create account", email: "Email", password: "Password", newPassword: "New password (10 characters or more)",
  loginLead: "Use the email and password from your account.", google: "Continue with Google", forgot: "Forgot your password?",
  noAccount: "No account?", hasAccount: "Already have an account?",
  signupLead: "New accounts include a free trial. No card needed.",
  terms: "I accept the", termsLink: "terms of service", termsNeeded: "Please accept the terms to create an account.",
  googleTerms: "By creating an account with Google you accept the terms of service.",
  code: "Code from your authenticator app, or a recovery code", codeTitle: "Second factor", codeLead: "Your account is protected by a second factor.",
  checkTitle: "Check your inbox", checkLead: "We sent you a link to confirm your address. It is valid for 24 hours. Look in the spam folder too.",
  notSent: "We could not send the email. Try again with the button below.",
  resend: "Send a new link", resent: "If this address needs verification, a new link has been sent.",
  verifyTitle: "Confirm your address", verifyLead: "One click and your account is active.", verifyButton: "Confirm my address",
  verified: "Your address is confirmed", verifiedLead: "Your account is active.", go: "Go to my account",
  forgotTitle: "Reset your password", forgotLead: "Enter your address and we will send you a link.", send: "Send the link",
  forgotDone: "If this address has an account, a link has been sent. It is valid for 1 hour.",
  resetTitle: "Choose a new password", save: "Save the password", resetDone: "Your password is changed. Log in with the new one.",
  badLink: "This link is invalid or has expired. Ask for a new one.",
  errors: {
    invalid_credentials: "Wrong email or password.", too_many_requests: "Too many attempts. Wait a few minutes and try again.",
    weak_password: "Choose a password of 10 characters or more that has not appeared in a data breach.",
    invalid_request: "Check the email address, and use a password of 10 characters or more.",
    captcha_required: "We could not check this signup automatically. Please use “Continue with Google”.",
    email_not_sent: "We could not send the email. Please try again in a few minutes.",
    account_suspended: "This account is not active. Please contact support.",
    invalid_mfa_code: "This code is not valid.", invalid_ticket: "This took too long. Please log in again.",
    login_required_for_device: "Log in to connect your terminal.", admin: "Administrators log in on the administration page.",
  } as Record<string, string>,
  failed: "Something went wrong. Please try again.",
}

const FR: typeof EN = {
  login: "Se connecter", signup: "Créer un compte", email: "Email", password: "Mot de passe", newPassword: "Nouveau mot de passe (10 caractères ou plus)",
  loginLead: "Utilisez l'email et le mot de passe de votre compte.", google: "Continuer avec Google", forgot: "Mot de passe oublié ?",
  noAccount: "Pas de compte ?", hasAccount: "Vous avez déjà un compte ?",
  signupLead: "Chaque nouveau compte comprend un essai gratuit. Sans carte bancaire.",
  terms: "J'accepte les", termsLink: "conditions d'utilisation", termsNeeded: "Acceptez les conditions pour créer un compte.",
  googleTerms: "En créant un compte avec Google, vous acceptez les conditions d'utilisation.",
  code: "Code de votre application, ou code de secours", codeTitle: "Second facteur", codeLead: "Votre compte est protégé par un second facteur.",
  checkTitle: "Consultez votre boîte mail", checkLead: "Nous vous avons envoyé un lien pour confirmer votre adresse. Il est valable 24 heures. Regardez aussi dans les indésirables.",
  notSent: "L'email n'a pas pu être envoyé. Réessayez avec le bouton ci-dessous.",
  resend: "Envoyer un nouveau lien", resent: "Si cette adresse doit être confirmée, un nouveau lien a été envoyé.",
  verifyTitle: "Confirmez votre adresse", verifyLead: "Un clic et votre compte est actif.", verifyButton: "Confirmer mon adresse",
  verified: "Votre adresse est confirmée", verifiedLead: "Votre compte est actif.", go: "Aller à mon compte",
  forgotTitle: "Réinitialisez votre mot de passe", forgotLead: "Indiquez votre adresse et nous vous enverrons un lien.", send: "Envoyer le lien",
  forgotDone: "Si cette adresse a un compte, un lien a été envoyé. Il est valable 1 heure.",
  resetTitle: "Choisissez un nouveau mot de passe", save: "Enregistrer", resetDone: "Votre mot de passe est changé. Connectez-vous avec le nouveau.",
  badLink: "Ce lien n'est pas valide ou a expiré. Demandez-en un nouveau.",
  errors: {
    invalid_credentials: "Email ou mot de passe incorrect.", too_many_requests: "Trop de tentatives. Attendez quelques minutes et réessayez.",
    weak_password: "Choisissez un mot de passe de 10 caractères ou plus, absent des fuites de données connues.",
    invalid_request: "Vérifiez l'adresse email et utilisez un mot de passe de 10 caractères ou plus.",
    captcha_required: "Nous n'avons pas pu vérifier cette inscription. Utilisez « Continuer avec Google ».",
    email_not_sent: "L'email n'a pas pu être envoyé. Réessayez dans quelques minutes.",
    account_suspended: "Ce compte n'est pas actif. Contactez le support.",
    invalid_mfa_code: "Ce code n'est pas valide.", invalid_ticket: "Délai dépassé. Reconnectez-vous.",
    login_required_for_device: "Connectez-vous pour relier votre terminal.", admin: "Les administrateurs se connectent sur la page d'administration.",
  },
  failed: "Une erreur est survenue. Réessayez.",
}

const langFor = (c: Context): Lang => langOf(c.req.header("accept-language"), c.req.query("lang"))
const words = (c: Context) => (langFor(c) === "fr" ? FR : EN)

/** A path on this site, or the fallback. `//host` and `/\host` leave the site. */
export function localPath(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.startsWith("/")) return fallback
  const url = URL.canParse(value, "http://local.invalid") ? new URL(value, "http://local.invalid") : null
  return url?.origin === "http://local.invalid" ? url.pathname + url.search : fallback
}

const HOME = "/zencode/app/dashboard"

function page(c: Context, title: string, inner: string, opts: { error?: string | null; notice?: string | null; status?: 200 | 400 | 401 | 429 | 503 } = {}) {
  // These pages carry one-time tokens in their address or their form.
  c.header("Cache-Control", "no-store")
  return c.html(layoutHtml(title, "", `
  <div class="center-wrap"><div class="center-card">
    <div class="brandmark"><span class="mark">z</span>zen-gateway</div>
    <h1>${escape(title)}</h1>
    ${opts.error ? `<div class="error-box">${escape(opts.error)}</div>` : ""}
    ${opts.notice ? `<div class="success-box">${escape(opts.notice)}</div>` : ""}
    ${inner}
  </div></div>`), opts.status ?? 200)
}

/** Call a JSON handler of ./auth as this browser, and pass its cookies on. */
async function call(c: Context, path: string, body: Record<string, unknown>) {
  const headers = new Headers(c.req.raw.headers)
  headers.set("content-type", "application/json")
  headers.set("x-request-id", c.get("requestId") ?? "")
  headers.delete("content-length")
  const res = await auth.fetch(
    new Request(new URL(path, c.req.url), { method: "POST", headers, body: JSON.stringify({ ...body, lang: langFor(c) }) }),
    c.env,
  )
  res.headers.getSetCookie().forEach((cookie) => c.header("set-cookie", cookie, { append: true }))
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  const t = words(c)
  const status = (res.ok ? 200 : [400, 401, 429, 503].includes(res.status) ? res.status : 400) as 200 | 400 | 401 | 429 | 503
  return { ok: res.ok, data, status, error: res.ok ? null : (t.errors[data.error] ?? t.failed) }
}

const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`
const emailField = (label: string, value = "") =>
  `<input type="email" name="email" placeholder="${escape(label)}" aria-label="${escape(label)}" value="${escape(value)}" required autocomplete="email">`
const passwordField = (label: string, kind: "current-password" | "new-password") =>
  `<input type="password" name="password" placeholder="${escape(label)}" aria-label="${escape(label)}" required ${kind === "new-password" ? 'minlength="10" maxlength="256" ' : ""}autocomplete="${kind}">`

account.use("/login", csrfProtection())
account.use("/login/*", csrfProtection())
account.use("/signup", csrfProtection())
account.use("/logout", csrfProtection())
account.use("/verify-email", csrfProtection())
account.use("/verify-email/*", csrfProtection())
account.use("/forgot-password", csrfProtection())
account.use("/reset-password", csrfProtection())

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

type Shown = Parameters<typeof page>[3] & { email?: string; redirect?: string }

function loginPage(c: Context, shown: Shown = {}) {
  const t = words(c)
  const target = localPath(shown.redirect ?? c.req.query("redirect"), "")
  const carry = target ? `?redirect=${encodeURIComponent(target)}` : ""
  return page(c, t.login, `
    <p class="lead">${escape(t.loginLead)}</p>
    <form method="POST" action="/login">
      ${hidden("redirect", target)}
      ${emailField(t.email, shown.email)}
      ${passwordField(t.password, "current-password")}
      <button type="submit" class="primary">${escape(t.login)}</button>
    </form>
    <div class="switch"><a href="/auth/google${escape(carry)}" class="accent">${escape(t.google)}</a></div>
    <div class="switch"><a href="/forgot-password">${escape(t.forgot)}</a></div>
    <div class="switch">${escape(t.noAccount)} <a href="/signup${escape(carry)}" class="accent">${escape(t.signup)}</a></div>`, shown)
}

function codePage(c: Context, ticket: string, target: string, shown: Shown = {}) {
  const t = words(c)
  return page(c, t.codeTitle, `
    <p class="lead">${escape(t.codeLead)}</p>
    <form method="POST" action="/login/code">
      ${hidden("ticket", ticket)}${hidden("redirect", target)}
      <input name="code" placeholder="${escape(t.code)}" aria-label="${escape(t.code)}" required maxlength="32" autocomplete="one-time-code" autofocus>
      <button type="submit" class="primary">${escape(t.login)}</button>
    </form>`, shown)
}

account.get("/login", (c) => {
  const code = c.req.query("error")
  const t = words(c)
  return loginPage(c, { error: code ? (t.errors[code] ?? (code.startsWith("mfa") ? t.errors.admin : t.failed)) : null })
})

account.post("/login", async (c) => {
  const body = await c.req.parseBody()
  const email = String(body.email ?? "")
  const target = localPath(body.redirect, "")
  const res = await call(c, "/login", { email, password: String(body.password ?? "") })
  if (!res.ok) return loginPage(c, { error: res.error, status: res.status, email, redirect: target })
  if (res.data.mfa_setup_required) return c.redirect("/admin2", 303)
  if (res.data.mfa_required) return codePage(c, String(res.data.mfa_ticket), target)
  return c.redirect(target || (res.data.role === "admin" ? "/admin2" : HOME), 303)
})

account.post("/login/code", async (c) => {
  const body = await c.req.parseBody()
  const ticket = String(body.ticket ?? "")
  const target = localPath(body.redirect, "")
  const code = String(body.code ?? "").trim()
  const res = await call(c, "/mfa/verify", { mfa_ticket: ticket, ...(/^\d{6}$/.test(code) ? { totp_code: code } : { recovery_code: code }) })
  if (!res.ok && res.data.error === "invalid_mfa_code") return codePage(c, ticket, target, { error: res.error, status: 401 })
  if (!res.ok) return loginPage(c, { error: res.error, status: res.status, redirect: target })
  return c.redirect(target || (res.data.role === "admin" ? "/admin2" : HOME), 303)
})

account.post("/logout", async (c) => {
  await revokeSession(getSessionToken(c))
  clearSessionCookie(c)
  return c.redirect("/login", 303)
})

// ---------------------------------------------------------------------------
// Signup and email verification
// ---------------------------------------------------------------------------

function signupPage(c: Context, shown: Shown = {}) {
  const t = words(c)
  const target = localPath(shown.redirect ?? c.req.query("redirect"), "")
  const carry = target ? `?redirect=${encodeURIComponent(target)}` : ""
  const terms = `<a href="/terms" class="accent" target="_blank" rel="noopener">${escape(t.termsLink)}</a>`
  return page(c, t.signup, `
    <p class="lead">${escape(t.signupLead)}</p>
    <form method="POST" action="/signup">
      ${hidden("redirect", target)}
      ${emailField(t.email, shown.email)}
      ${passwordField(t.newPassword, "new-password")}
      <label style="font-size:13px;color:var(--muted)"><input type="checkbox" name="terms" value="${TERMS_VERSION}" required style="width:auto"> ${escape(t.terms)} ${terms}</label>
      <button type="submit" class="primary">${escape(t.signup)}</button>
    </form>
    <div class="switch"><a href="/auth/google${escape(carry)}" class="accent">${escape(t.google)}</a><br>${escape(t.googleTerms)}</div>
    <div class="switch">${escape(t.hasAccount)} <a href="/login${escape(carry)}" class="accent">${escape(t.login)}</a></div>`, shown)
}

account.get("/signup", (c) => signupPage(c))

account.post("/signup", async (c) => {
  const body = await c.req.parseBody()
  const email = String(body.email ?? "")
  const redirect = localPath(body.redirect, "")
  if (body.terms !== TERMS_VERSION) return signupPage(c, { error: words(c).termsNeeded, status: 400, email, redirect })
  const res = await call(c, "/signup", { email, password: String(body.password ?? ""), accept_terms: true })
  if (!res.ok) return signupPage(c, { error: res.error, status: res.status, email, redirect })
  return inboxPage(c, { email, error: res.data.email_sent === false ? words(c).notSent : null })
})

function inboxPage(c: Context, shown: Shown = {}) {
  const t = words(c)
  return page(c, t.checkTitle, `
    <p class="lead">${escape(t.checkLead)}</p>
    <form method="POST" action="/verify-email/resend">
      ${emailField(t.email, shown.email)}
      <button type="submit">${escape(t.resend)}</button>
    </form>
    <div class="switch"><a href="/login" class="accent">${escape(t.login)}</a> · <a href="/forgot-password">${escape(t.forgot)}</a></div>`, shown)
}

// Opening the link changes nothing: mail scanners open links too, and would
// use up the token. The button does.
account.get("/verify-email", async (c) => {
  const t = words(c)
  const token = c.req.query("token")
  if (!token) return inboxPage(c)
  return page(c, t.verifyTitle, `
    <p class="lead">${escape(t.verifyLead)}</p>
    <form method="POST" action="/verify-email">${hidden("token", token)}<button type="submit" class="primary">${escape(t.verifyButton)}</button></form>`)
})

account.post("/verify-email", async (c) => {
  const t = words(c)
  const body = await c.req.parseBody()
  const res = await call(c, "/verify-email", { token: String(body.token ?? "") })
  if (!res.ok) return inboxPage(c, { error: res.status === 429 ? res.error : t.badLink, status: res.status })
  const session = await verifySession(getSessionToken(c))
  return page(c, t.verified, `
    <p class="lead">${escape(t.verifiedLead)}</p>
    <div class="switch"><a href="${session ? HOME : "/login"}" class="accent">${escape(session ? t.go : t.login)}</a></div>`)
})

account.post("/verify-email/resend", async (c) => {
  const body = await c.req.parseBody()
  const email = String(body.email ?? "")
  const res = await call(c, "/verify-email/resend", { email })
  return inboxPage(c, { email, error: res.error, notice: res.ok ? words(c).resent : null, status: res.status })
})

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

function forgotPage(c: Context, shown: Shown = {}) {
  const t = words(c)
  return page(c, t.forgotTitle, `
    <p class="lead">${escape(t.forgotLead)}</p>
    <form method="POST" action="/forgot-password">
      ${emailField(t.email, shown.email)}
      <button type="submit" class="primary">${escape(t.send)}</button>
    </form>
    <div class="switch"><a href="/login" class="accent">${escape(t.login)}</a></div>`, shown)
}

account.get("/forgot-password", (c) => forgotPage(c))

account.post("/forgot-password", async (c) => {
  const body = await c.req.parseBody()
  const email = String(body.email ?? "")
  const res = await call(c, "/password-reset/request", { email })
  return forgotPage(c, { email, error: res.error, notice: res.ok ? words(c).forgotDone : null, status: res.status })
})

function resetPage(c: Context, token: string, shown: Shown = {}) {
  const t = words(c)
  return page(c, t.resetTitle, `
    <form method="POST" action="/reset-password">
      ${hidden("token", token)}
      ${passwordField(t.newPassword, "new-password")}
      <button type="submit" class="primary">${escape(t.save)}</button>
    </form>`, shown)
}

account.get("/reset-password", (c) => {
  const token = c.req.query("token")
  return token ? resetPage(c, token) : forgotPage(c)
})

account.post("/reset-password", async (c) => {
  const t = words(c)
  const body = await c.req.parseBody()
  const token = String(body.token ?? "")
  const res = await call(c, "/password-reset/confirm", { token, new_password: String(body.password ?? "") })
  if (res.ok) return loginPage(c, { notice: t.resetDone })
  if (res.data.error === "invalid_or_expired_token") return forgotPage(c, { error: t.badLink, status: 400 })
  return resetPage(c, token, { error: res.data.error === "invalid_request" ? t.errors.weak_password : res.error, status: res.status })
})

// ---------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------

account.get("/terms", (c) => {
  const fr = langFor(c) === "fr"
  const text = fr
    ? ["Version provisoire. Le texte définitif sera publié avant l'ouverture du service ; vous devrez alors l'accepter.",
       "Vos messages, et le code que votre assistant y joint, sont envoyés à cette passerelle, qui les transmet à un fournisseur de modèles d'IA pour produire la réponse.",
       "L'usage consomme les crédits de votre compte selon les prix affichés. Les achats sont confirmés à la main après réception du paiement.",
       "Le service peut limiter ou suspendre un compte en cas d'abus."]
    : ["Provisional version. The final text will be published before the service opens; you will then be asked to accept it.",
       "Your messages, and the code your assistant attaches to them, are sent to this gateway, which passes them to an AI model provider to produce the answer.",
       "Usage consumes the credits of your account at the displayed prices. Purchases are confirmed by hand once the payment is received.",
       "The service may limit or suspend an account in case of abuse."]
  return page(c, fr ? "Conditions d'utilisation" : "Terms of service",
    `<p class="muted">Version ${TERMS_VERSION}</p>${text.map((line) => `<p>${escape(line)}</p>`).join("")}`)
})
