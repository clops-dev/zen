/**
 * Outgoing email. `Mailer` is the only thing the rest of the code knows about
 * the provider; Resend is the first implementation. RESEND_API_URL lets tests
 * and local development point it at test/harness/fake-mail.ts.
 *
 * Mail contents hold one-time links: never log them.
 */
import { NAME } from "./brand"
import { env } from "./env"
import { escape } from "./html"
import { log } from "./logger"

export type Lang = "fr" | "en"

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
}

export interface Mailer {
  send(mail: Mail): Promise<void>
}

const resend: Mailer = {
  async send(mail) {
    const key = process.env.RESEND_API_KEY
    const from = process.env.MAIL_FROM
    if (!key || !from) throw new Error("RESEND_API_KEY and MAIL_FROM are not configured")
    const res = await fetch(`${process.env.RESEND_API_URL ?? "https://api.resend.com"}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(10_000),
    })
    // The body may echo the message, so only the status is reported.
    if (!res.ok) throw new Error(`Resend answered HTTP ${res.status}`)
  },
}

export const mailer: Mailer = resend

/** Public address of the website, without a trailing slash. */
export function siteUrl(): string {
  return (process.env.WEB_URL || env.APP_URL).replace(/\/$/, "")
}

/** Language of a request: explicit choice first, then the browser's preference. */
export function langOf(header: string | undefined, choice?: string): Lang {
  if (choice === "fr" || choice === "en") return choice
  return /^\s*fr\b/i.test(header ?? "") ? "fr" : "en"
}

interface Text {
  subject: string
  body: string[]
  action?: string
}

export type Notice =
  | { kind: "verify"; url: string }
  | { kind: "reset"; url: string }
  | { kind: "purchase_confirmed"; amountDt: number; reference: string | null; url: string }
  | { kind: "purchase_rejected"; amountDt: number; reference: string | null; reason: string; url: string }

function texts(notice: Notice, lang: Lang): Text {
  const fr = lang === "fr"
  switch (notice.kind) {
    case "verify":
      return fr
        ? { subject: "Confirmez votre adresse email", body: [`Bienvenue sur ${NAME}.`, "Confirmez votre adresse pour activer votre essai. Le lien est valable 24 heures.", "Si vous n'avez pas créé de compte, ignorez ce message."], action: "Confirmer mon adresse" }
        : { subject: "Confirm your email address", body: [`Welcome to ${NAME}.`, "Confirm your address to start your trial. The link is valid for 24 hours.", "If you did not create an account, ignore this message."], action: "Confirm my address" }
    case "reset":
      return fr
        ? { subject: "Réinitialisez votre mot de passe", body: ["Vous avez demandé un nouveau mot de passe. Le lien est valable 1 heure.", "Si ce n'était pas vous, ignorez ce message : votre mot de passe ne change pas."], action: "Choisir un mot de passe" }
        : { subject: "Reset your password", body: ["You asked for a new password. The link is valid for 1 hour.", "If this was not you, ignore this message: your password stays the same."], action: "Choose a password" }
    case "purchase_confirmed": {
      const ref = notice.reference
      return fr
        ? { subject: "Votre achat est confirmé", body: [`Nous avons reçu votre paiement. ${notice.amountDt} DT de crédits ont été ajoutés à votre compte.`, ...(ref ? [`Référence du paiement : ${ref}`] : [])], action: "Voir mes crédits" }
        : { subject: "Your purchase is confirmed", body: [`We received your payment. ${notice.amountDt} DT of credits were added to your account.`, ...(ref ? [`Payment reference: ${ref}`] : [])], action: "See my credits" }
    }
    case "purchase_rejected": {
      const ref = notice.reference
      return fr
        ? { subject: "Votre achat n'a pas été confirmé", body: [`Nous n'avons pas pu confirmer votre achat de ${notice.amountDt} DT.`, `Raison : ${notice.reason}`, ...(ref ? [`Référence du paiement : ${ref}`] : [])], action: "Voir mes achats" }
        : { subject: "Your purchase was not confirmed", body: [`We could not confirm your purchase of ${notice.amountDt} DT.`, `Reason: ${notice.reason}`, ...(ref ? [`Payment reference: ${ref}`] : [])], action: "See my purchases" }
    }
  }
}

export function compose(to: string, notice: Notice, lang: Lang): Mail {
  const text = texts(notice, lang)
  return {
    to,
    subject: text.subject,
    text: [...text.body, `${text.action}: ${notice.url}`].join("\n\n"),
    html: `<!doctype html><html lang="${lang}"><body style="font-family:sans-serif;font-size:15px;line-height:1.5">
${text.body.map((line) => `<p>${escape(line)}</p>`).join("\n")}
<p><a href="${escape(notice.url)}">${escape(text.action)}</a></p>
</body></html>`,
  }
}

// What the last attempt looked like. An unknown address gets the same answer,
// after the same time, so that nobody can test which addresses have an account.
const last = { ok: true, ms: 0 }

/** Send one message. Returns false, and logs why without the content, on failure. */
export async function notify(to: string, notice: Notice, lang: Lang): Promise<boolean> {
  const start = Date.now()
  try {
    await mailer.send(compose(to, notice, lang))
    last.ok = true
  } catch (err) {
    last.ok = false
    log.error("mail_not_sent", { kind: notice.kind }, err)
  }
  last.ms = Date.now() - start
  return last.ok
}

/** Behave like `notify` for an address that has no account. */
export async function pretend(): Promise<boolean> {
  await Bun.sleep(last.ms)
  return last.ok
}
