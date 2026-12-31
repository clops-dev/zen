/**
 * Deletes what nobody needs any more.
 *
 * Always: counters and saved answers whose time is over.
 * Only when RETENTION_DAYS is set: requests, audit logs and closed credit holds
 * older than that. Payments, the credit ledger and the monthly totals are kept.
 */
import { sql } from "./db"
import { log } from "./logger"

const BATCH = 2_000
/** Shorter would empty the 30-day usage that customers see. */
const LEAST_DAYS = 31

export function retentionDays(): number {
  const value = Number(process.env.RETENTION_DAYS || 0)
  return Number.isSafeInteger(value) && value > 0 ? Math.max(value, LEAST_DAYS) : 0
}

/** Small batches: a long delete would hold locks that chats wait for. */
async function drain(run: () => Promise<{ count: number }>): Promise<number> {
  const total = { rows: 0 }
  while (true) {
    const { count } = await run()
    total.rows += count
    if (count < BATCH) return total.rows
    await Bun.sleep(50)
  }
}

export async function cleanUp(days = retentionDays()): Promise<Record<string, number>> {
  const counters = {
    rate_limits: await drain(() => sql`DELETE FROM rate_limits WHERE ctid = ANY(ARRAY(SELECT ctid FROM rate_limits WHERE window_start < now() - interval '1 day' LIMIT ${BATCH}))`),
    token_rate_limits: await drain(() => sql`DELETE FROM token_rate_limits WHERE ctid = ANY(ARRAY(SELECT ctid FROM token_rate_limits WHERE window_start < now() - interval '1 day' LIMIT ${BATCH}))`),
    active_stream_slots: await drain(() => sql`DELETE FROM active_stream_slots WHERE ctid = ANY(ARRAY(SELECT ctid FROM active_stream_slots WHERE expires_at < now() - interval '1 hour' LIMIT ${BATCH}))`),
    response_cache: await drain(() => sql`DELETE FROM response_cache WHERE id = ANY(ARRAY(SELECT id FROM response_cache WHERE expires_at < now() LIMIT ${BATCH}))`),
  }
  if (days === 0) return counters
  return {
    ...counters,
    credit_reservations: await drain(() => sql`DELETE FROM credit_reservations WHERE id = ANY(ARRAY(SELECT id FROM credit_reservations WHERE status <> 'active' AND closed_at < now() - ${days} * interval '1 day' LIMIT ${BATCH}))`),
    ai_requests: await drain(() => sql`DELETE FROM ai_requests WHERE id = ANY(ARRAY(SELECT id FROM ai_requests WHERE created_at < now() - ${days} * interval '1 day' LIMIT ${BATCH}))`),
    audit_logs: await drain(() => sql`DELETE FROM audit_logs WHERE id = ANY(ARRAY(SELECT id FROM audit_logs WHERE created_at < now() - ${days} * interval '1 day' LIMIT ${BATCH}))`),
  }
}

/** A few minutes after boot, then every six hours. */
export function startRetention(): void {
  const run = () => cleanUp()
    .then((rows) => log.info("old rows deleted", rows))
    .catch((err) => log.error("deleting old rows failed", { error: String(err) }))
  setTimeout(run, 5 * 60_000).unref()
  setInterval(run, 6 * 3_600_000).unref()
}
