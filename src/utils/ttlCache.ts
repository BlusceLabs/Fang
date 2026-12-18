/**
 * A small TTL + LRU cache for expensive reads.
 *
 * Semantics chosen for update-style lookups:
 * - a value is reused for `ttlMs`, then read again;
 * - concurrent misses are NOT coalesced: each caller runs its own load,
 *   because some backends (D1 result streams) reject two requests sharing one
 *   in-flight read;
 * - a failed load caches nothing, so the next caller retries;
 * - expired entries are pruned on write, and the least recently used entries
 *   are evicted beyond `maxEntries`, so cold keys never clear hot ones.
 */

export type TtlCacheOptions = {
  ttlMs: number
  maxEntries?: number
  /** Injectable clock for deterministic checks. */
  now?: () => number
}

export type TtlCache<K, V> = {
  /** Cached value when fresh, otherwise `load`, storing its result. */
  get: (key: K, load: (key: K) => Promise<V>) => Promise<V>
  /** The cached value without loading or touching recency. */
  peek: (key: K) => V | undefined
  readonly size: number
  clear: () => void
}

export function createTtlCache<K, V>(options: TtlCacheOptions): TtlCache<K, V> {
  const ttlMs = options.ttlMs
  const maxEntries = options.maxEntries ?? Infinity
  const now = options.now ?? Date.now

  const entries = new Map<K, { value: V; at: number }>()

  const touch = (key: K, entry: { value: V; at: number }): void => {
    // Re-insert to move the key to the end (most recently used).
    entries.delete(key)
    entries.set(key, entry)
  }

  const prune = (): void => {
    const time = now()
    for (const [key, entry] of entries) {
      if (time - entry.at >= ttlMs) entries.delete(key)
    }
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  return {
    async get(key, load) {
      const cached = entries.get(key)
      if (cached && now() - cached.at < ttlMs) {
        touch(key, cached)
        return cached.value
      }
      const value = await load(key)
      entries.set(key, { value, at: now() })
      touch(key, entries.get(key)!)
      prune()
      return value
    },
    peek(key) {
      const cached = entries.get(key)
      return cached && now() - cached.at < ttlMs ? cached.value : undefined
    },
    get size() {
      prune()
      return entries.size
    },
    clear() {
      entries.clear()
    },
  }
}
