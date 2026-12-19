/**
 * In-memory memo for web search responses.
 *
 * Sits *after* every safety and configuration check, so a hit only ever
 * skips the paid vendor call. TTL-bounded, single-flighted (concurrent
 * identical queries share one paid request), and limits are bucketed so
 * near-identical requests share an entry.
 *
 * Only successful, non-rescued responses are stored: caching a one-shot
 * keyless rescue would make it sticky for a whole TTL.
 */

/** Requested limits round UP to a bucket so cache keys collide on purpose. */
export const LIMIT_BUCKETS = [10, 20, 50, 100] as const

export const DEFAULT_TTL_MINUTES = 20
const MIN_TTL_MINUTES = 1
const MAX_TTL_MINUTES = 1440

/** Round a requested result count up to the nearest bucket. */
export function bucketLimit(limit: number): number {
  return LIMIT_BUCKETS.find(bucket => limit <= bucket) ?? LIMIT_BUCKETS[LIMIT_BUCKETS.length - 1]!
}

/** Case-fold and collapse whitespace so trivial variants share an entry. */
export function normalizeQuery(query: string): string {
  return (query ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Clamp the configured TTL (minutes) into the supported range. */
export function clampTtlMinutes(raw: unknown): number {
  const parsed = Number(raw)
  const minutes = Number.isFinite(parsed) ? parsed : DEFAULT_TTL_MINUTES
  return Math.max(MIN_TTL_MINUTES, Math.min(minutes, MAX_TTL_MINUTES))
}

function deepCopy<T>(value: T): T {
  return structuredClone(value)
}

type Entry<T> = { expiresAt: number; value: T }

/**
 * TTL memo + single-flight coalescer.
 *
 * The store and the in-flight table are guarded by one lock; JavaScript runs
 * the critical sections synchronously, so there is no torn read.
 */
export class SearchMemo<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private readonly flights = new Map<string, Promise<T>>()
  private readonly now: () => number
  private readonly ttlMs: () => number
  private readonly enabled: () => boolean

  constructor(options: {
    /** Monotonic clock in ms (default performance.now). */
    now?: () => number
    /** TTL in ms; 0 disables storing (default 20 minutes). */
    ttlMs?: () => number
    enabled?: () => boolean
  } = {}) {
    this.now = options.now ?? (() => performance.now())
    this.ttlMs = options.ttlMs ?? (() => DEFAULT_TTL_MINUTES * 60_000)
    this.enabled = options.enabled ?? (() => true)
  }

  private key(provider: string, query: string, limit: number): string {
    return JSON.stringify([provider, normalizeQuery(query), bucketLimit(limit)])
  }

  /** A fresh cached value, or null. Returned deep-copied, so a caller mutating a hit never corrupts the entry. */
  lookup(provider: string, query: string, limit: number): T | null {
    if (!this.enabled()) return null
    const key = this.key(provider, query, limit)
    const hit = this.entries.get(key)
    if (hit === undefined) return null
    if (this.now() >= hit.expiresAt) {
      this.entries.delete(key)
      return null
    }
    return deepCopy(hit.value)
  }

  /** Cache a value for the bucketed key. A zero TTL or a disabled memo stores nothing. */
  store(provider: string, query: string, limit: number, value: T): void {
    if (!this.enabled()) return
    const ttl = this.ttlMs()
    if (!(ttl > 0)) return
    const key = this.key(provider, query, limit)
    const now = this.now()
    // Opportunistic expiry sweep bounds memory.
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) this.entries.delete(key)
    }
    this.entries.set(key, { expiresAt: now + ttl, value: deepCopy(value) })
  }

  /**
   * Run `produce` at most once per key across concurrent callers and share
   * its result (or its rejection). The flight is cleared when it settles, so
   * a failure is retried by the next call.
   */
  flight(
    provider: string,
    query: string,
    limit: number,
    produce: () => Promise<T>,
  ): Promise<T> {
    if (!this.enabled()) return produce()
    const key = this.key(provider, query, limit)
    const existing = this.flights.get(key)
    if (existing !== undefined) return existing
    const started = produce()
    this.flights.set(key, started)
    const settle = (): void => {
      if (this.flights.get(key) === started) this.flights.delete(key)
    }
    void started.then(settle, settle)
    return started
  }

  /** Drop every cached entry and pending flight (tests; config changes). */
  clear(): void {
    this.entries.clear()
    this.flights.clear()
  }

  get size(): number {
    return this.entries.size
  }
}
