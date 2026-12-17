/**
 * Startup progress leases for the daemon startup watchdog.
 *
 * Import-light on purpose (fs only): callable from the earliest startup
 * phases, before the application is loaded. No-ops when the supervisor did
 * not provide a lease file, and never throws - a failed write must never
 * affect the startup it reports on.
 */
import { writeFileSync } from 'fs'

export const STARTUP_LEASE_FILE_ENV = 'FANG_STARTUP_LEASE_FILE'

export type StartupLease = {
  pid: number
  /** Epoch-ms the phase claims to be busy until (0: no lease). */
  until: number
  /** Phase label, or 'ready' once the loop is live. */
  phase: string
  ready: boolean
  at: number
}

function writeLease(patch: Partial<StartupLease>): void {
  const file = process.env[STARTUP_LEASE_FILE_ENV]
  if (!file) return
  const lease: StartupLease = {
    pid: process.pid,
    until: 0,
    phase: '',
    ready: false,
    at: Date.now(),
    ...patch,
  }
  try {
    writeFileSync(file, JSON.stringify(lease))
  } catch {
    // Best-effort: the watchdog falls back to its base timeout.
  }
}

/**
 * Claim `expectedMs` more of startup work for `phase`.
 *
 * The authoritative "still making progress" signal: owned by the startup path,
 * so it works for I/O-bound phases with ~zero CPU. Callers renew for
 * multi-step phases; the watchdog caps how far one lease can reach.
 */
export function reportStartupProgress(expectedMs: number, phase = ''): void {
  if (!(expectedMs > 0)) return
  writeLease({ until: Date.now() + expectedMs, phase })
}

/** Declare the worker loop live; this disarms the startup watchdog. */
export function markStartupReady(): void {
  writeLease({ phase: 'ready', ready: true, until: 0 })
}
