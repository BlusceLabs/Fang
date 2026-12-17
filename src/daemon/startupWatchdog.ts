/**
 * Startup watchdog for daemon workers: kill a worker that never reaches its
 * event loop, so the supervisor's restart logic can respawn it.
 *
 * The supervisor is the external agent here: a worker wedged before its loop
 * (an import-time deadlock, a hung synchronous init) cannot watch itself, and
 * the main-thread stall detector can't fire either. A worker reports through a
 * lease file (src/utils/startupProgress.ts): a fresh lease extends the
 * deadline, a `ready` marker disarms it.
 */
import type { ChildProcess } from 'child_process'
import { rmSync } from 'fs'
import { readFileSync } from 'fs'

export const STARTUP_WATCHDOG_ENV = 'FANG_STARTUP_WATCHDOG'
export const STARTUP_WATCHDOG_TIMEOUT_ENV = 'FANG_STARTUP_WATCHDOG_TIMEOUT_S'

export const DEFAULT_STARTUP_WATCHDOG_TIMEOUT_MS = 300_000
export const MIN_STARTUP_WATCHDOG_TIMEOUT_MS = 30_000
/** Per-lease cap, so one buggy caller cannot silence the watchdog indefinitely. */
export const MAX_LEASE_MS = 900_000

const POLL_MS = 1_000
const FALSEY = new Set(['0', 'false', 'no', 'off'])

export type StartupWatchdogConfig = {
  enabled: boolean
  timeoutMs: number
}

/** Env-only config: the startup it guards may predate config loading. */
export function resolveStartupWatchdogConfig(
  env: Record<string, string | undefined> = process.env,
): StartupWatchdogConfig {
  const enabled = !FALSEY.has((env[STARTUP_WATCHDOG_ENV] ?? '').trim().toLowerCase())
  const raw = (env[STARTUP_WATCHDOG_TIMEOUT_ENV] ?? '').trim()
  const parsed = Number(raw)
  const timeoutMs =
    raw && Number.isFinite(parsed) && parsed > 0
      ? Math.max(parsed * 1000, MIN_STARTUP_WATCHDOG_TIMEOUT_MS)
      : DEFAULT_STARTUP_WATCHDOG_TIMEOUT_MS
  return { enabled, timeoutMs }
}

export type StartupLease = {
  pid: number
  until: number
  phase: string
  ready: boolean
  at: number
}

/** The worker's lease file, or null when absent or unreadable. */
export function readStartupLease(file: string): StartupLease | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as StartupLease
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Deadline for one startup window: the base timeout, stretched by a phase
 * lease (each lease capped relative to now). `now` is explicit for the check.
 */
export function startupDeadline(
  now: number,
  armedAt: number,
  timeoutMs: number,
  leaseUntil: number | null,
): number {
  const leased =
    leaseUntil !== null && leaseUntil > 0
      ? Math.min(leaseUntil, now + MAX_LEASE_MS)
      : 0
  return Math.max(armedAt + timeoutMs, leased)
}

export type WorkerStartupWatchOptions = {
  timeoutMs?: number
  pollMs?: number
  /** Called once when the deadline expires; the child is killed right after. */
  onExpire: (detail: string) => void
}

/**
 * Watch one spawned worker. Returns an idempotent disarm function that also
 * removes the lease file.
 */
export function watchWorkerStartup(
  child: ChildProcess,
  leaseFile: string,
  options: WorkerStartupWatchOptions,
): () => void {
  const timeoutMs =
    options.timeoutMs ?? resolveStartupWatchdogConfig().timeoutMs
  const pollMs = options.pollMs ?? POLL_MS
  const armedAt = Date.now()
  let timer: NodeJS.Timeout | null = null
  let done = false

  const disarm = (): void => {
    if (done) return
    done = true
    if (timer) clearInterval(timer)
    timer = null
    rmSync(leaseFile, { force: true })
  }

  timer = setInterval(() => {
    if (done) return
    const lease = readStartupLease(leaseFile)
    if (lease?.ready) {
      disarm()
      return
    }
    const now = Date.now()
    if (now < startupDeadline(now, armedAt, timeoutMs, lease?.until ?? null)) {
      return
    }
    const detail = `no startup progress for ${Math.round((now - armedAt) / 1000)}s (phase ${
      lease?.phase || 'unknown'
    })`
    disarm()
    options.onExpire(detail)
    try {
      child.kill('SIGKILL')
    } catch {
      // Already gone; the exit handler covers it.
    }
  }, pollMs)
  timer.unref?.()
  child.once('exit', () => disarm())
  return disarm
}
