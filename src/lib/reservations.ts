/**
 * Reserve, then settle (G-02, G-14).
 *
 * Money is held before the upstream call and settled to the real cost after
 * it. No transaction stays open during the call. The reservation row outlives
 * the process: whatever happens to the gateway, `recoverReservations` ends it.
 *
 * Every transaction locks `user_credits` first, then the reservation.
 */
import { sql, withDbResilience } from "./db"
import { usdToDt } from "./credits"
import { log } from "./logger"
import { calcCost } from "./pricing"
import { monthStart } from "./quota"
import type { RouteTarget } from "./routing"

/** Below this many output tokens an answer is not worth starting. */
export const MIN_USEFUL_OUTPUT = 256
/** Upstream tokenizers count up to about 25% more than ours. */
const INPUT_MARGIN = 1.25
const BUSY_WAIT_MS = 3_000

export function leaseMs(): number {
  const value = Number(process.env.RESERVATION_LEASE_MS)
  return Number.isFinite(value) && value > 0 ? value : 120_000
}

export interface Usage {
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
}

export interface Outcome extends Usage {
  modelLabel: string
  costUsd: number
  estimated: boolean
  status: "success" | "failure"
  rejectReason?: string
  latencyMs?: number
  promptHash?: string
  ip?: string
}

export function costOf(target: RouteTarget, usage: Usage): number {
  return calcCost({
    inputPricePer1M: target.inputPricePer1M,
    outputPricePer1M: target.outputPricePer1M,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    inputCacheReadPricePer1M: target.inputCacheReadPricePer1M,
    inputCacheWritePricePer1M: target.inputCacheWritePricePer1M,
    requestPriceFlat: target.requestPriceFlat,
    cachedTokens: usage.cachedTokens ?? 0,
  })
}

/** Largest output `available` DT can pay for, at most `wanted`. */
export function affordableOutput(target: RouteTarget, inputTokens: number, wanted: number, available: number): number {
  const price = (outputTokens: number) => usdToDt(costOf(target, { inputTokens, outputTokens }))
  if (price(wanted) <= available) return wanted
  if (price(0) > available) return 0
  let low = 0
  let high = wanted
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (price(mid) <= available) low = mid
    else high = mid
  }
  return low
}

export type HoldResult =
  | { ok: true; maxOutputTokens: number }
  /** `busy`: the balance is enough, but the user's other requests hold it. */
  | { ok: false; reason: "insufficient" | "busy" }

async function active(tx: any, userId: string, except: string | null): Promise<number> {
  const [row] = await tx`
    SELECT COALESCE(SUM(reserved_dt), 0) AS held FROM credit_reservations
    WHERE user_id = ${userId} AND status = 'active' AND id IS DISTINCT FROM ${except}::uuid
  `
  return Number(row?.held ?? 0)
}

const round = (dt: number) => Number(dt.toFixed(4))

/** Bill one reservation inside `tx`. The caller has locked `user_credits`. */
async function charge(tx: any, row: { id: string; user_id: string; request_id: string | null }, balance: number, outcome: Outcome) {
  const due = usdToDt(outcome.costUsd)
  // Money held for the user's other requests is not available to this one.
  const available = Math.max(0, round(balance - await active(tx, row.user_id, row.id)))
  const amount = Math.min(due, available)
  const [request] = await tx`
    INSERT INTO ai_requests (
      user_id, ip, model_label, prompt_hash, input_tokens, output_tokens, cached_tokens,
      cost_usd, latency_ms, status, reject_reason, request_id, usage_estimated
    ) VALUES (
      ${row.user_id}, ${outcome.ip ?? null}, ${outcome.modelLabel}, ${outcome.promptHash ?? null},
      ${outcome.inputTokens}, ${outcome.outputTokens}, ${outcome.cachedTokens ?? 0}, ${outcome.costUsd}, ${outcome.latencyMs ?? null},
      ${outcome.status}, ${outcome.rejectReason ?? null}, ${row.request_id}, ${outcome.estimated}
    ) RETURNING id
  `
  if (amount > 0) {
    await tx`UPDATE user_credits SET balance_dt = balance_dt - ${amount}, updated_at = now() WHERE user_id = ${row.user_id}`
    await tx`
      INSERT INTO credit_transactions (user_id, amount_dt, type, status, request_id)
      VALUES (${row.user_id}, ${-amount}, 'usage', 'completed', ${request.id})
    `
  }
  await tx`
    INSERT INTO monthly_usage (user_id, month, total_input_tokens, total_output_tokens, total_cached_tokens, total_cost_usd, request_count)
    VALUES (${row.user_id}, ${monthStart()}, ${outcome.inputTokens}, ${outcome.outputTokens}, ${outcome.cachedTokens ?? 0}, ${outcome.costUsd}, 1)
    ON CONFLICT (user_id, month) DO UPDATE SET
      total_input_tokens = monthly_usage.total_input_tokens + EXCLUDED.total_input_tokens,
      total_output_tokens = monthly_usage.total_output_tokens + EXCLUDED.total_output_tokens,
      total_cached_tokens = monthly_usage.total_cached_tokens + EXCLUDED.total_cached_tokens,
      total_cost_usd = monthly_usage.total_cost_usd + EXCLUDED.total_cost_usd,
      request_count = monthly_usage.request_count + 1
  `
  const shortfall = round(due - amount)
  await tx`
    UPDATE credit_reservations SET status = 'settled', closed_at = now(), final_dt = ${amount}, shortfall_dt = ${shortfall},
      model_label = ${outcome.modelLabel}, input_tokens = ${outcome.inputTokens}, output_tokens = ${outcome.outputTokens},
      cost_usd = ${outcome.costUsd}, ai_request_id = ${request.id}
    WHERE id = ${row.id}
  `
  if (shortfall > 0) {
    log.warn("credit reservation did not cover the final cost", {
      reservation_id: row.id, user_id: row.user_id, due_dt: due, charged_dt: amount, shortfall_dt: shortfall,
    })
  }
  return amount
}

/** The money side of one customer request, across its fallback attempts. */
export class Reservation {
  private id: string | null = null
  private closed = false
  private timer: ReturnType<typeof setInterval> | null = null
  private progress: () => (Usage & { costUsd: number }) | null = () => null

  constructor(private readonly userId: string, private readonly requestId: string) {}

  /** Hold the worst-case cost of a call to `target`. A later call moves the
   * same reservation to another target. Lowers the output when the balance pays
   * for only part of it. Waits briefly when only the user's own parallel
   * requests are in the way. */
  async hold(target: RouteTarget, inputTokens: number, wanted: number): Promise<HoldResult> {
    if (this.closed) throw new Error("credit reservation is already closed")
    const deadline = Date.now() + BUSY_WAIT_MS
    while (true) {
      const result = await this.tryHold(target, Math.ceil(inputTokens * INPUT_MARGIN), wanted)
      if (result.ok || result.reason === "insufficient" || Date.now() >= deadline) return result
      await Bun.sleep(100 + Math.random() * 100)
    }
  }

  private async tryHold(target: RouteTarget, input: number, wanted: number): Promise<HoldResult> {
    const least = Math.min(wanted, MIN_USEFUL_OUTPUT)
    // Fixed before the first attempt, so a retry after a lost answer reuses it.
    const id = (this.id ??= crypto.randomUUID())
    const result = await withDbResilience(() => sql.begin(async (tx): Promise<HoldResult> => {
      const [credits] = await tx`SELECT balance_dt FROM user_credits WHERE user_id = ${this.userId} FOR UPDATE`
      const balance = Number(credits?.balance_dt ?? 0)
      const available = round(balance - await active(tx, this.userId, id))
      const output = affordableOutput(target, input, wanted, available)
      if (output < least) {
        return { ok: false, reason: affordableOutput(target, input, wanted, balance) < least ? "insufficient" : "busy" }
      }
      const amount = usdToDt(costOf(target, { inputTokens: input, outputTokens: output }))
      await tx`
        INSERT INTO credit_reservations (id, user_id, request_id, model_label, reserved_dt, expires_at)
        VALUES (${id}, ${this.userId}, ${this.requestId}, ${target.label}, ${amount}, now() + ${leaseMs()} * interval '1 millisecond')
        ON CONFLICT (id) DO UPDATE SET
          model_label = EXCLUDED.model_label, reserved_dt = EXCLUDED.reserved_dt, expires_at = EXCLUDED.expires_at, status = 'active'
      `
      return { ok: true, maxOutputTokens: output }
    }))
    if (result.ok) this.keepAlive()
    return result
  }

  /** From now on, record what `progress` reports with every lease renewal, and
   * once immediately, so that a crash is still billed. */
  track(progress: () => (Usage & { costUsd: number }) | null): void {
    this.progress = progress
    void this.renew()
  }

  private keepAlive(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.renew(), Math.min(5_000, leaseMs() / 4))
    this.timer.unref?.()
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async renew(): Promise<void> {
    const done = this.progress()
    await sql`
      UPDATE credit_reservations SET expires_at = now() + ${leaseMs()} * interval '1 millisecond',
        input_tokens = ${done?.inputTokens ?? null}, output_tokens = ${done?.outputTokens ?? null}, cached_tokens = ${done?.cachedTokens ?? null}, cost_usd = ${done?.costUsd ?? null}
      WHERE id = ${this.id} AND status = 'active'
    `.catch((err) => log.warn("credit reservation renewal failed", { reservation_id: this.id, error: String(err) }))
  }

  /** Bill the call. Never throws: when the database is unavailable it keeps
   * trying in the background, and the recovery job finishes what a dead
   * process leaves. */
  async settle(outcome: Outcome): Promise<void> {
    if (this.closed || !this.id) return
    this.closed = true
    this.progress = () => outcome
    for (const delay of [0, 100, 400]) {
      if (delay) await Bun.sleep(delay)
      if (await this.trySettle(outcome)) return
    }
    void (async () => {
      const deadline = Date.now() + 10 * 60_000
      while (Date.now() < deadline) {
        await Bun.sleep(2_000)
        if (await this.trySettle(outcome)) return
      }
      this.stop()
      log.error("credit settlement abandoned to the recovery job", { reservation_id: this.id, user_id: this.userId, cost_usd: outcome.costUsd })
    })()
  }

  private async trySettle(outcome: Outcome): Promise<boolean> {
    try {
      const status = await sql.begin(async (tx) => {
        const [credits] = await tx`SELECT balance_dt FROM user_credits WHERE user_id = ${this.userId} FOR UPDATE`
        const [row] = await tx`SELECT id, user_id, request_id, status FROM credit_reservations WHERE id = ${this.id} FOR UPDATE`
        // Settled already: our own commit whose answer was lost, or recovery.
        if (!row || (row.status !== "active" && row.status !== "expired")) return row?.status ?? "missing"
        await charge(tx, row as any, Number(credits?.balance_dt ?? 0), outcome)
        return "done"
      })
      if (status !== "done") log.warn("credit reservation was already closed", { reservation_id: this.id, status })
      this.stop()
      return true
    } catch (err) {
      log.error("credit settlement failed, will retry", { reservation_id: this.id, user_id: this.userId, error: String(err) })
      return false
    }
  }

  /** Nothing was delivered: give the money back. No effect once settled. */
  async release(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.stop()
    if (!this.id) return
    await sql`
      UPDATE credit_reservations SET status = 'released', closed_at = now(), final_dt = 0
      WHERE id = ${this.id} AND status = 'active'
    `.catch((err) => log.error("credit release failed, recovery will do it", { reservation_id: this.id, error: String(err) }))
  }
}

/** End reservations whose gateway stopped renewing them: bill the output that
 * was recorded, or give the money back. Safe to run on several replicas: each
 * row is locked and checked again before it is touched. */
export async function recoverReservations(): Promise<{ settled: number; expired: number }> {
  const count = { settled: 0, expired: 0 }
  const rows = await sql`
    SELECT id, user_id FROM credit_reservations
    WHERE status = 'active' AND expires_at < now() ORDER BY expires_at LIMIT 200
  `
  for (const { id, user_id } of rows) {
    const result = await sql.begin(async (tx) => {
      const [credits] = await tx`SELECT balance_dt FROM user_credits WHERE user_id = ${user_id} FOR UPDATE`
      const [row] = await tx`
        SELECT * FROM credit_reservations WHERE id = ${id} AND status = 'active' AND expires_at < now() FOR UPDATE
      `
      if (!row) return null
      if (row.cost_usd == null) {
        await tx`UPDATE credit_reservations SET status = 'expired', closed_at = now(), final_dt = 0 WHERE id = ${id}`
        return { kind: "expired" as const, charged: 0, request: row.request_id }
      }
      const charged = await charge(tx, row as any, Number(credits?.balance_dt ?? 0), {
        modelLabel: row.model_label, inputTokens: Number(row.input_tokens), outputTokens: Number(row.output_tokens), cachedTokens: Number(row.cached_tokens ?? 0),
        costUsd: Number(row.cost_usd), estimated: true, status: "failure", rejectReason: "gateway_restarted_before_settlement",
      })
      return { kind: "settled" as const, charged, request: row.request_id }
    }).catch((err) => {
      log.error("credit reservation recovery failed", { reservation_id: id, error: String(err) })
      return null
    })
    if (!result) continue
    count[result.kind]++
    log.warn(`credit reservation recovered: ${result.kind}`, {
      reservation_id: id, user_id, request_id: result.request, charged_dt: result.charged,
    })
  }
  return count
}

/** Recover at boot, then regularly. */
export function startReservationRecovery(): void {
  const run = () => recoverReservations().catch((err) => log.error("credit reservation recovery failed", { error: String(err) }))
  void run()
  setInterval(run, Math.min(30_000, leaseMs())).unref()
}
