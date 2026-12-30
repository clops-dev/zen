/**
 * Second-factor checks and enrolment, shared by login, the admin ticket flow
 * and the customer portal so that no entry point has weaker rules.
 */
import { NAME } from "./brand"
import { createHash } from "node:crypto"
import { sql, withDbResilience } from "./db"
import {
  generateOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from "./totp"

export const MFA_TICKET_ATTEMPTS = 5
export const MFA_USER_ATTEMPTS = 10
const WINDOW_SECONDS = 15 * 60

export type MfaFailure =
  | { ok: false; reason: "rate_limited"; retryAfterSec: number }
  | { ok: false; reason: "invalid_code" | "already_enabled" | "not_initialized" }
export type MfaResult = { ok: true } | MfaFailure

export interface MfaCode {
  totp_code?: string
  recovery_code?: string
}

/** HTTP status and body for a refused MFA step. */
export function mfaError(failure: MfaFailure): { status: 400 | 401 | 403 | 429; body: { error: string; message: string } } {
  switch (failure.reason) {
    case "rate_limited":
      return { status: 429, body: { error: "too_many_requests", message: "Too many MFA attempts. Please log in again later." } }
    case "already_enabled":
      return { status: 403, body: { error: "mfa_already_enabled", message: "MFA is already enabled. Supply a valid current_code to replace it." } }
    case "not_initialized":
      return { status: 400, body: { error: "mfa_not_initialized", message: "Start MFA setup first." } }
    case "invalid_code":
      return { status: 401, body: { error: "invalid_mfa_code", message: "Invalid MFA code" } }
  }
}

/** Count one attempt and say whether it may proceed. Counting happens before
 * the code is checked, in a single statement, so parallel guesses cannot all
 * read the same old count. */
async function attempt(type: "mfa_ticket" | "mfa_user", value: string, limit: number): Promise<MfaResult> {
  const [row] = await withDbResilience(() => sql`
    INSERT INTO auth_rate_limits (key_type, key_value, endpoint, attempt_count, window_start, updated_at)
    VALUES (${type}, ${value}, 'mfa', 1, now(), now())
    ON CONFLICT (key_type, key_value, endpoint) DO UPDATE SET
      attempt_count = CASE
        WHEN auth_rate_limits.window_start < now() - make_interval(secs => ${WINDOW_SECONDS}) THEN 1
        ELSE auth_rate_limits.attempt_count + 1 END,
      window_start = CASE
        WHEN auth_rate_limits.window_start < now() - make_interval(secs => ${WINDOW_SECONDS}) THEN now()
        ELSE auth_rate_limits.window_start END,
      updated_at = now()
    RETURNING attempt_count,
      CEIL(EXTRACT(EPOCH FROM window_start + make_interval(secs => ${WINDOW_SECONDS}) - now()))::int AS retry_after
  `)
  if (row && Number(row.attempt_count) <= limit) return { ok: true }
  return { ok: false, reason: "rate_limited", retryAfterSec: Math.max(1, Number(row?.retry_after ?? WINDOW_SECONDS)) }
}

async function allow(userId: string, ticket?: string): Promise<MfaResult> {
  if (ticket) {
    const key = createHash("sha256").update(ticket).digest("hex")
    const result = await attempt("mfa_ticket", key, MFA_TICKET_ATTEMPTS)
    if (!result.ok) return result
  }
  return attempt("mfa_user", userId, MFA_USER_ATTEMPTS)
}

async function clear(userId: string): Promise<void> {
  await withDbResilience(() => sql`
    UPDATE auth_rate_limits SET attempt_count = 0, updated_at = now()
    WHERE key_type = 'mfa_user' AND key_value = ${userId} AND endpoint = 'mfa'
  `)
}

/** Check a TOTP or recovery code against the enrolled factor. A recovery code
 * is consumed by the statement that validates it, so it works once. */
export async function checkMfaCode(userId: string, code: MfaCode, ticket?: string): Promise<MfaResult> {
  const allowed = await allow(userId, ticket)
  if (!allowed.ok) return allowed

  const valid = await (async () => {
    if (code.totp_code) {
      const [row] = await withDbResilience(() => sql`
        SELECT totp_secret, enabled FROM user_mfa WHERE user_id = ${userId} LIMIT 1
      `)
      return Boolean(row?.enabled) && verifyTotpCode(row.totp_secret, code.totp_code)
    }
    if (!code.recovery_code) return false
    const used = await sql`
      UPDATE user_mfa_recovery_codes SET used = true, used_at = now()
      WHERE user_id = ${userId} AND code_hash = ${hashRecoveryCode(code.recovery_code)} AND NOT used
      RETURNING id
    `
    return used.length > 0
  })()
  if (!valid) return { ok: false, reason: "invalid_code" }
  await clear(userId)
  return { ok: true }
}

/** `current_code` accepts either form. */
function parseCurrent(code: string): MfaCode {
  return /^\d{6}$/.test(code.trim()) ? { totp_code: code } : { recovery_code: code }
}

/** Create a new secret. An enrolled account must prove its current factor, and
 * keeps using it until `enableMfa` proves the new one. */
export async function setupMfa(user: { id: string; email: string }, current?: string, ticket?: string): Promise<
  { ok: true; secret: string; otpauth_uri: string; recovery_codes: string[] } | MfaFailure
> {
  const [row] = await withDbResilience(() => sql`SELECT enabled FROM user_mfa WHERE user_id = ${user.id} LIMIT 1`)
  if (row?.enabled) {
    if (!current) return { ok: false, reason: "already_enabled" }
    const proof = await checkMfaCode(user.id, parseCurrent(current), ticket)
    if (!proof.ok) return proof
  }

  const secret = generateTotpSecret()
  const codes = generateRecoveryCodes(8)
  // The conditions on `enabled` close the race with a concurrent enable.
  await withDbResilience(() => sql`
    INSERT INTO user_mfa (user_id, totp_secret, enabled, pending_secret, pending_recovery_hashes, updated_at)
    VALUES (${user.id}, ${secret}, false, ${secret}, ${codes.map(hashRecoveryCode)}, now())
    ON CONFLICT (user_id) DO UPDATE SET
      totp_secret = CASE WHEN user_mfa.enabled THEN user_mfa.totp_secret ELSE EXCLUDED.totp_secret END,
      pending_secret = EXCLUDED.pending_secret,
      pending_recovery_hashes = EXCLUDED.pending_recovery_hashes,
      updated_at = now()
  `)
  return { ok: true, secret, otpauth_uri: generateOtpAuthUri(user.email, secret, NAME), recovery_codes: codes }
}

/** Prove the pending secret and make it the account's factor. */
export async function enableMfa(userId: string, code: string, current?: string, ticket?: string): Promise<MfaResult> {
  const [row] = await withDbResilience(() => sql`
    SELECT enabled, pending_secret FROM user_mfa WHERE user_id = ${userId} LIMIT 1
  `)
  if (!row) return { ok: false, reason: "not_initialized" }
  if (row.enabled) {
    if (!current || !row.pending_secret) return { ok: false, reason: "already_enabled" }
    const proof = await checkMfaCode(userId, parseCurrent(current), ticket)
    if (!proof.ok) return proof
  }
  if (!row.pending_secret) return { ok: false, reason: "not_initialized" }

  const allowed = await allow(userId, ticket)
  if (!allowed.ok) return allowed
  if (!verifyTotpCode(row.pending_secret, code)) return { ok: false, reason: "invalid_code" }

  const done = await sql.begin(async (tx) => {
    const [mfa] = await tx`
      SELECT pending_recovery_hashes FROM user_mfa
      WHERE user_id = ${userId} AND pending_secret = ${row.pending_secret} AND enabled = ${row.enabled}
      FOR UPDATE
    `
    if (!mfa) return false
    await tx`
      UPDATE user_mfa SET totp_secret = pending_secret, enabled = true,
        pending_secret = NULL, pending_recovery_hashes = NULL, updated_at = now()
      WHERE user_id = ${userId}
    `
    await tx`DELETE FROM user_mfa_recovery_codes WHERE user_id = ${userId}`
    for (const hash of mfa.pending_recovery_hashes ?? []) {
      await tx`INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES (${userId}, ${hash})`
    }
    return true
  })
  if (!done) return { ok: false, reason: "not_initialized" }
  await clear(userId)
  return { ok: true }
}
