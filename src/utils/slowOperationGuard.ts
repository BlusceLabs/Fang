/**
 * Debug guard: flag synchronous operations that block the event loop.
 *
 * The runtime is single-threaded: a synchronous storage read or write inside
 * an async flow blocks every socket, timer and keystroke handler for as long
 * as it takes. On slow storage (a network filesystem) one call stalls the
 * whole TUI. Async code should use the async API instead.
 *
 * Off by default and free when off: nothing is checked until install runs.
 * The event-loop stall detector reports the stall after the fact; this guard
 * reports the call site that caused it.
 *
 * Modes (FANG_SLOW_OPERATION_GUARD):
 * - warn: log each call site once with its stack
 * - raise: throw SlowOperationError at the call
 * - record: collect entries (capped) for tests; read them with recorded()
 */
import { logForDebugging } from './debug.js'

export const SLOW_OPERATION_GUARD_ENV = 'FANG_SLOW_OPERATION_GUARD'

export type SlowOperationMode = 'warn' | 'raise' | 'record'

const MODES: readonly SlowOperationMode[] = ['warn', 'raise', 'record']

export const RECORD_MAX = 2000

export type SlowOperationRecord = {
  kind: string
  durationMs: number
  /** `file:line` of the innermost frame outside the guard and slowOperations. */
  site: string
  functionName: string
  stack: string
}

export class SlowOperationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlowOperationError'
  }
}

let activeMode: SlowOperationMode | null = null
const records: SlowOperationRecord[] = []
const warned = new Set<string>()

type Frame = { functionName: string; file: string; line: number }

function parseFrame(line: string): Frame | null {
  const match = /^\s*at\s+(?:(.*?)\s+\()?(.+?):(\d+):\d+\)?$/.exec(line)
  if (!match) return null
  return {
    functionName: (match[1] ?? '<anonymous>').replace(/^async\s+/, ''),
    file: match[2] ?? '',
    line: Number(match[3]),
  }
}

/**
 * The innermost frame outside the guard and the slowOperations wrappers: the
 * code that made the call.
 */
function callerSite(stack: string | undefined): Frame | null {
  const frames = (stack ?? new Error().stack ?? '')
    .split('\n')
    .map(parseFrame)
    .filter((frame): frame is Frame => frame !== null)
  for (const frame of frames) {
    if (frame.file.includes('slowOperationGuard')) continue
    if (frame.file.includes('slowOperations')) continue
    return frame
  }
  return frames[frames.length - 1] ?? null
}

/**
 * Report one synchronous operation. Called only for operations already past
 * the slow-operation threshold, so it is never on a fast path.
 */
export function noteSlowOperation(
  kind: string,
  durationMs: number,
  stack?: string,
): void {
  if (activeMode === null) return
  const caller = callerSite(stack)
  const site = caller ? `${caller.file}:${caller.line}` : '<unknown>'

  if (activeMode === 'raise') {
    throw new SlowOperationError(
      `Slow operation "${kind}" blocked the event loop for ${durationMs.toFixed(1)}ms at ${site}`,
    )
  }

  if (activeMode === 'record') {
    if (records.length < RECORD_MAX) {
      records.push({
        kind,
        durationMs,
        site,
        functionName: caller?.functionName ?? '<anonymous>',
        stack: stack ?? '',
      })
    }
    return
  }

  if (warned.has(site)) return
  warned.add(site)
  logForDebugging(
    `[slow-operation] ${kind} blocked the event loop for ${durationMs.toFixed(1)}ms at ${site} (${caller?.functionName ?? '<anonymous>'})\n${(stack ?? '')
      .split('\n')
      .slice(-12)
      .join('\n')}`,
    { level: 'warn' },
  )
}

/**
 * Install the guard in `mode`. Idempotent: a second call only changes the
 * mode. An unknown mode changes nothing and returns the active mode.
 */
export function installSlowOperationGuard(
  mode: string | null | undefined,
): SlowOperationMode | null {
  const normalized =
    typeof mode === 'string' ? mode.trim().toLowerCase() : ''
  if (!MODES.includes(normalized as SlowOperationMode)) {
    logForDebugging(
      `${SLOW_OPERATION_GUARD_ENV}=${String(mode)} is not one of ${MODES.join('/')}; guard not installed`,
      { level: 'warn' },
    )
    return activeMode
  }
  activeMode = normalized as SlowOperationMode
  return activeMode
}

/** Install from FANG_SLOW_OPERATION_GUARD; unset, empty or off does nothing. */
export function installSlowOperationGuardFromEnv(): SlowOperationMode | null {
  const value = (process.env[SLOW_OPERATION_GUARD_ENV] ?? '').trim().toLowerCase()
  if (value === '' || value === 'off' || value === 'false' || value === '0' || value === 'none') {
    return null
  }
  return installSlowOperationGuard(value)
}

/** Turn the guard off and forget records and warnings. */
export function uninstallSlowOperationGuard(): void {
  activeMode = null
  clearSlowOperationRecords()
}

/** Entries collected in record mode. */
export function recordedSlowOperations(): readonly SlowOperationRecord[] {
  return [...records]
}

export function clearSlowOperationRecords(): void {
  records.length = 0
  warned.clear()
}
