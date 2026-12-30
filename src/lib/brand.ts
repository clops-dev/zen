/**
 * Who we are, in one place. Every page, email and message that a customer sees
 * takes its name and contacts from here.
 *
 * TEMPORARY until the release: the two capital words are placeholders.
 * `scripts/check-release.ts` fails as long as one of them is here.
 */
export const NAME = "NezCode"
export const SUPPORT_EMAIL = "SUPPORT_EMAIL"
export const SELLER_NAME = "SELLER_NAME"

/** Where the website lives on this host. */
export const PORTAL = "/nezcode"
export const HOME = `${PORTAL}/app/dashboard`

export const DEFAULT_MODEL = "nezcode/auto"

/** The current name of a model. Beta clients still send `zen/…`: it keeps
 * working, but no list and no message shows it. */
export function modelName(name: string): string {
  const clean = name.trim().toLowerCase()
  if (clean === "auto") return DEFAULT_MODEL
  return clean.startsWith("zen/") ? `nezcode/${clean.slice(4)}` : clean
}

/** Whether a name is one of ours, that the gateway routes itself. */
export const isOurModel = (name: string) => modelName(name).startsWith("nezcode/")
