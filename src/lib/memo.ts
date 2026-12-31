/**
 * Answers of the database kept in memory for a few seconds, so that a chat
 * does not wait for data that almost never changes: models, routes, aliases,
 * and who owns an API key.
 *
 * Money and permissions are never decided from here. `checkQuota` reads the
 * balance, the state of the account and of the key from the database on every
 * request, so a revoked key or a frozen account stops at once.
 */
import { log } from "./logger"

/** How long an answer is fresh. 0 switches the memory off. Up to twelve times
 * longer, the old answer is still used while a new one is fetched. */
export function memoMs(): number {
  const value = Number(process.env.ROUTE_CACHE_MS || 5_000)
  return Number.isFinite(value) && value >= 0 ? value : 5_000
}
const STALE = 12
const MAX = 2_000

interface Entry { value: unknown; at: number }

export class Memo {
  private readonly entries = new Map<string, Entry>()
  private readonly pending = new Map<string, Promise<unknown>>()
  private readonly marks = new Map<string, number>()
  /** Changes with every `clear`: an answer asked for before it is not kept. */
  private age = 0

  async get<T>(key: string, load: () => Promise<T>): Promise<T> {
    const ms = memoMs()
    if (ms === 0) return load()
    const entry = this.entries.get(key)
    const old = entry ? Date.now() - entry.at : Infinity
    if (entry && old < ms) return entry.value as T
    const next = this.fetch(key, load)
    if (!entry || old >= ms * STALE) return next
    next.catch((err) => log.warn("could not refresh, the last known answer is used", { key: key.split(":")[0], error: String(err) }))
    return entry.value as T
  }

  /** One read at a time for the same key, however many requests wait for it. */
  private fetch<T>(key: string, load: () => Promise<T>): Promise<T> {
    const running = this.pending.get(key)
    if (running) return running as Promise<T>
    const age = this.age
    const next = load().then((value) => {
      if (age === this.age) {
        if (this.entries.size >= MAX) this.entries.delete(this.entries.keys().next().value!)
        this.entries.set(key, { value, at: Date.now() })
      }
      return value
    }).finally(() => {
      if (this.pending.get(key) === next) this.pending.delete(key)
    })
    this.pending.set(key, next)
    return next
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  clear(): void {
    this.age++
    this.entries.clear()
    this.pending.clear()
    this.marks.clear()
  }

  /** True when `key` was not seen in the last `ms`. For writes that may be
   * skipped when the same one was just made. */
  due(key: string, ms: number): boolean {
    if (memoMs() === 0) return true
    const now = Date.now()
    if (now - (this.marks.get(key) ?? -Infinity) < ms) return false
    if (this.marks.size >= MAX) this.marks.delete(this.marks.keys().next().value!)
    this.marks.set(key, now)
    return true
  }
}

/** Models, providers, routes and aliases. Cleared by every change an
 * administrator makes and by every provider failure. */
export const catalog = new Memo()
/** Owners of API keys, by hash of the key. */
export const owners = new Memo()
