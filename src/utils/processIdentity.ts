/**
 * Process identity of lock and lease holders.
 *
 * A `pid=<n>` holder is relative to its writer's PID namespace; a reader in a
 * sibling namespace (two containers on one volume, systemd `PrivatePIDs=`,
 * WSL beside a Windows install) sees a live holder as absent and would
 * reclaim its unexpired row. Holders are stamped with `pidns=<inode of
 * /proc/self/ns/pid>` and a foreign stamp is never probed. Unstamped
 * (pre-upgrade) records differ by policy:
 *
 * - {@link holderPidCheckable} - STRICT, for TTL rows (leases): unstamped
 *   defers to expiry (a false defer self-heals, a false reclaim ends a live
 *   turn).
 * - {@link persistentRecordPidnsCheckable} - LEGACY, for no-expiry records:
 *   unstamped keeps probing so orphaned-lock cleanup still works.
 *
 * Platforms without PID namespaces (macOS, Windows) keep the plain pid
 * probe for unstamped records. Unlike the original, a *stamped* record read
 * on a platform that cannot produce a stamp (Windows beside WSL on one
 * volume) is treated as unverifiable, not as locally probeable.
 */
import { readlinkSync } from 'fs'
import { isProcessRunning } from './genericProcessUtils.js'

export type LocalPidNamespace = {
  /** Inode of this process' PID namespace, or null when unknown. */
  id: string | null
  /** False when the platform has no PID namespace identity at all. */
  supported: boolean
}

const UNSUPPORTED: LocalPidNamespace = { id: null, supported: false }

// A process cannot move itself into another PID namespace (setns applies to
// future children), so a definite answer never changes for us. A failed read
// is NOT cached: it may be transient, and while it lasts every stamped holder
// is unverifiable.
let cached: LocalPidNamespace | undefined

function resolveLocalPidNamespace(): LocalPidNamespace {
  if (process.platform !== 'linux') {
    return UNSUPPORTED
  }
  try {
    const link = readlinkSync('/proc/self/ns/pid') // "pid:[4026532534]"
    const match = /\[(\d+)\]/.exec(link)
    return { id: match ? match[1]! : null, supported: true }
  } catch {
    return { id: null, supported: true }
  }
}

/** This process' PID-namespace identity. */
export function localPidNamespace(): LocalPidNamespace {
  if (cached === undefined || (cached.supported && cached.id === null)) {
    const local = resolveLocalPidNamespace()
    if (local.id !== null || !local.supported) {
      cached = local
    }
    return local
  }
  return cached
}

/**
 * What a holder records: the `/proc/self/ns/pid` inode on Linux, null where
 * there is no namespace identity or the lookup failed. A holder never
 * asserts a namespace it cannot prove.
 */
export function pidNamespaceId(): string | null {
  return localPidNamespace().id
}

/**
 * The `:pidns=<id>` fragment to append to a new holder string, or `""`.
 * Callers build `pid=${process.pid}${holderNamespaceToken()}:...`.
 */
export function holderNamespaceToken(): string {
  const id = pidNamespaceId()
  return id ? `:pidns=${id}` : ''
}

const PIDNS_TOKEN_RE = /(?:^|:)pidns=(\d+)(?::|$)/

/** The `pidns=` stamp from a holder string, or null when it carries none. */
export function recordedPidNamespace(
  holder: string | null | undefined,
): string | null {
  const match = PIDNS_TOKEN_RE.exec(holder ?? '')
  return match ? match[1]! : null
}

function qualify(
  recorded: string | null,
  unstampedCheckable: boolean,
  local: LocalPidNamespace,
): boolean {
  if (recorded === null) {
    // Unstamped (pre-upgrade) record: the policy decides.
    return local.supported ? unstampedCheckable : true
  }
  // A stamped holder can only be verified against our own stamp. No local
  // identity means no authority to judge it.
  return local.id !== null && recorded === local.id
}

/**
 * STRICT: may a structured holder string's `pid=` be probed here?
 *
 * For TTL-bounded rows (leases). A foreign-namespace or unstamped holder is
 * never probed; it defers to the row's own expiry instead.
 *
 * `local` is injectable for the check script.
 */
export function holderPidCheckable(
  holder: string | null | undefined,
  local: LocalPidNamespace = localPidNamespace(),
): boolean {
  return qualify(recordedPidNamespace(holder), false, local)
}

/**
 * LEGACY ROLLOUT: may a persistent record (no expiry) be probed here?
 *
 * For lock records that never expire: a foreign-namespace record is never
 * probed, while an unstamped one keeps the old behavior - refusing to probe
 * it would permanently disable orphaned-lock cleanup.
 */
export function persistentRecordPidnsCheckable(
  recorded: string | null | undefined,
  local: LocalPidNamespace = localPidNamespace(),
): boolean {
  return qualify(recorded ?? null, true, local)
}

const PID_TOKEN_RE = /(?:^|:)pid=(\d+)(?::|$)/

/**
 * True only when a `pid=<n>` holder's local PID is provably gone.
 *
 * Reclaim on proof only: unstructured/same-process holders and any probe
 * doubt keep the record (PID reuse must never steal a live lease; a wrongly
 * kept one self-heals). Foreign or unverifiable namespaces defer: see
 * {@link holderPidCheckable}.
 */
export function holderProcessIsDead(
  holder: string | null | undefined,
  local: LocalPidNamespace = localPidNamespace(),
): boolean {
  const match = PID_TOKEN_RE.exec(holder ?? '')
  const pid = match ? Number(match[1]) : 0
  if (pid <= 0 || pid === process.pid) {
    return false
  }
  if (!holderPidCheckable(holder, local)) {
    return false
  }
  return !isProcessRunning(pid)
}
