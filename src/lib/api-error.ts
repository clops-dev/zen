/**
 * Errors of the public /v1 API: always plain JSON in the OpenAI shape, also
 * when the client asked for a stream. The codes are a contract, documented in
 * docs/api-errors.md. Clients branch on `code`, never on `message`.
 */
import type { Context } from "hono"
import { canSeeBalance } from "./credits"
import { siteUrl } from "./mailer"
import { PORTAL } from "./brand"

const TYPES: Record<number, string> = {
  401: "authentication_error",
  402: "billing_error",
  403: "permission_error",
  429: "rate_limit_error",
}

export type ErrorStatus = 400 | 401 | 402 | 403 | 404 | 413 | 422 | 429 | 500 | 501 | 503

export function apiError(
  c: Context,
  status: ErrorStatus,
  code: string,
  message: string,
  extra: { retryAfter?: number } & Record<string, unknown> = {},
) {
  const { retryAfter, ...rest } = extra
  if (retryAfter !== undefined) c.header("Retry-After", String(Math.max(1, Math.ceil(retryAfter))))
  c.header("Cache-Control", "no-store")
  const type = TYPES[status] ?? (status >= 500 ? "server_error" : "invalid_request_error")
  return c.json({
    error: { message, type, code, param: null, ...rest, ...(retryAfter === undefined ? {} : { retry_after: Math.max(1, Math.ceil(retryAfter)) }) },
  }, status)
}

export const topUpUrl = () => `${siteUrl()}${PORTAL}/app/credits`

/** 402 for a balance that is used up. Someone who never paid had a trial, and
 * is told so without any amount. */
export async function outOfCredits(c: Context, userId: string) {
  return await canSeeBalance(userId)
    ? apiError(c, 402, "insufficient_credits", "Your credits are used up. Add credits to continue.", { top_up_url: topUpUrl() })
    : apiError(c, 402, "trial_finished", "Your free trial is finished. Add credits to continue.", { top_up_url: topUpUrl() })
}
