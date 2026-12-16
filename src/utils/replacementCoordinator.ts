/**
 * Ownership leases for replaceable runtime registrations.
 *
 * The coordinator models registration *generations*, not just value identity:
 * the same provider singleton may be registered again after an older
 * ownership generation was unloaded.
 *
 * JavaScript runs these methods synchronously on one thread, so the
 * re-entrant lock the Python original needs is unnecessary: a `restore` or
 * `finalize` callback may call back into the coordinator directly.
 */

export type SlotKey = string | number | bigint | boolean | symbol | object

/**
 * Compare opaque registry snapshots using identity only (element-wise for
 * arrays, the analog of Python tuples).
 */
export function sameRegistration(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => sameRegistration(item, right[index]))
    )
  }
  return left === right
}

/** One ownership generation in a replaceable registry slot. */
export class ReplacementLease<T = unknown> {
  readonly coordinator: ReplacementCoordinator
  readonly slot: SlotKey
  readonly current: T
  readonly previous: T
  readonly restore: (value: T) => boolean
  readonly finalize: (() => void) | undefined
  readonly predecessor: ReplacementLease | null
  active = true

  constructor(
    coordinator: ReplacementCoordinator,
    slot: SlotKey,
    current: T,
    previous: T,
    restore: (value: T) => boolean,
    finalize: (() => void) | undefined,
    predecessor: ReplacementLease | null,
  ) {
    this.coordinator = coordinator
    this.slot = slot
    this.current = current
    this.previous = previous
    this.restore = restore
    this.finalize = finalize
    this.predecessor = predecessor
  }

  dispose(): void {
    this.coordinator.dispose(this)
  }
}

export type AcquireOptions<T> = {
  current: T
  previous: T
  restore: (value: T) => boolean
  finalize?: () => void
}

// The registry erases the value type: leases of different T share a slot, and
// the coordinator only compares snapshots by identity.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ErasedLease = ReplacementLease<any>

/** Link and remove registration generations in arbitrary unload order. */
export class ReplacementCoordinator {
  private readonly active = new Map<SlotKey, ErasedLease[]>()

  /**
   * Run a registry snapshot/write/acquire as one critical section. The
   * callback runs synchronously, so no lease mutation can interleave; the
   * method exists to keep call sites structured like the lock it replaces.
   */
  transaction<T>(fn: () => T): T {
    return fn()
  }

  /** Attach a new live generation to the matching active predecessor. */
  acquire<T>(slot: SlotKey, options: AcquireOptions<T>): ReplacementLease<T> {
    const leases = this.active.get(slot) ?? []
    if (!this.active.has(slot)) this.active.set(slot, leases)
    const predecessor =
      [...leases]
        .reverse()
        .find(
          lease =>
            lease.active && sameRegistration(lease.current, options.previous),
        ) ?? null
    const lease = new ReplacementLease(
      this,
      slot,
      options.current,
      options.previous,
      options.restore,
      options.finalize,
      predecessor,
    )
    leases.push(lease)
    return lease
  }

  /**
   * Remove *lease*, restoring the nearest still-live predecessor.
   *
   * `restore` -> `finalize` -> slot pruning each run even when an earlier step
   * raises.
   */
  dispose(lease: ErasedLease): void {
    if (!lease.active) return
    const leases = this.active.get(lease.slot) ?? []
    const latest =
      [...leases].reverse().find(item => item.active) ?? null
    lease.active = false
    // An older generation can share the exact object identity of a newer one;
    // registry-level CAS cannot tell them apart, so only the latest live
    // generation may mutate the slot.
    try {
      try {
        if (latest === lease) {
          // Restore the nearest still-live predecessor, else the last dead
          // generation's previous.
          let replacement = lease.previous
          let predecessor = lease.predecessor
          while (predecessor !== null && !predecessor.active) {
            replacement = predecessor.previous
            predecessor = predecessor.predecessor
          }
          lease.restore(
            predecessor !== null ? predecessor.current : replacement,
          )
        }
      } finally {
        lease.finalize?.()
      }
    } finally {
      const live = leases.filter(item => item.active)
      if (live.length > 0) {
        this.active.set(lease.slot, live)
      } else if (leases.length > 0) {
        this.active.delete(lease.slot)
      }
    }
  }
}

export const replacementCoordinator = new ReplacementCoordinator()
