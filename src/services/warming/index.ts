/**
 * Warming: periodic keep-alive requests that preserve provider-side prompt
 * caches while a session idles between prompts.
 *
 * After a top-level model request finishes, a warming request re-sends the
 * session's current context plus a transient keep-alive prompt every
 * `interval`, until `duration` has passed since the latest real request.
 *
 * - Off unless `warming` is set in settings.
 * - Never mutates history: the keep-alive prompt is appended to a copy.
 * - Never runs while a real request is in flight.
 * - Stops early when the provider reports a prompt-cache miss.
 */

import type { ModelMessage } from 'ai'
import { logForDebugging } from '../../utils/debug.js'
import { getInitialSettings } from '../../utils/settings/settings.js'

export type WarmingSettings =
  | boolean
  | {
      prompt?: string
      interval?: string | number
      duration?: string | number
    }
  | undefined

export type WarmingConfig = {
  prompt: string
  intervalMs: number
  durationMs: number
}

/** The context a warming request re-sends: the last real request's prompt. */
export type WarmingSnapshot = {
  system?: string
  messages: ModelMessage[]
}

/** The cache counters a warming response reports, when the provider does. */
export type WarmingUsage = { cache_read_input_tokens?: number } | undefined

export const DEFAULT_WARMING_PROMPT =
  'Do not perform any work. Use no tools. Reply with exactly: OK'
export const DEFAULT_WARMING_INTERVAL_MS = 4 * 60_000
export const DEFAULT_WARMING_DURATION_MS = 30 * 60_000

const DURATION_PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|seconds?|minutes?|hours?)?$/i

/**
 * Parse a duration: a positive number of milliseconds, or a string such as
 * "30 minutes", "4m", "90s", "1 hour" or "500ms". Returns null when invalid.
 */
export function parseDurationMs(value: string | number): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null
  }
  const match = DURATION_PATTERN.exec(value.trim())
  if (!match) return null
  const amount = Number(match[1])
  const unitText = (match[2] ?? 'ms').toLowerCase()
  const unit = unitText.startsWith('ms')
    ? 1
    : unitText.startsWith('s')
      ? 1_000
      : unitText.startsWith('m')
        ? 60_000
        : 3_600_000
  const ms = amount * unit
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

/**
 * Normalize the `warming` setting. Returns null when warming is off or the
 * configuration is unusable (invalid duration, interval not shorter than the
 * duration).
 */
export function resolveWarmingConfig(
  settings: WarmingSettings,
): WarmingConfig | null {
  if (settings === undefined || settings === false) return null
  const options = settings === true ? {} : settings

  const prompt = options.prompt ?? DEFAULT_WARMING_PROMPT
  const intervalMs =
    options.interval === undefined
      ? DEFAULT_WARMING_INTERVAL_MS
      : parseDurationMs(options.interval)
  const durationMs =
    options.duration === undefined
      ? DEFAULT_WARMING_DURATION_MS
      : parseDurationMs(options.duration)
  if (intervalMs === null || durationMs === null) return null
  if (intervalMs >= durationMs) return null
  return { prompt, intervalMs, durationMs }
}

/** Append the keep-alive prompt to a copy of the snapshot's messages. */
export function buildWarmingMessages(
  snapshot: WarmingSnapshot,
  prompt: string,
): ModelMessage[] {
  return [...snapshot.messages, { role: 'user', content: prompt }]
}

type TimerHandle = ReturnType<typeof setTimeout>

export type WarmingDeps = {
  now: () => number
  setTimeout: (callback: () => void, ms: number) => TimerHandle
  clearTimeout: (handle: TimerHandle) => void
  /** Send one warming request and return its cache counters. */
  send: (snapshot: WarmingSnapshot, prompt: string) => Promise<WarmingUsage>
  log: (message: string) => void
}

/**
 * Schedules warming requests for one session. Driven by the query path:
 * `requestStarted()` when a real request begins and `requestFinished()` with
 * the latest snapshot when a top-level one succeeds.
 */
export class WarmingScheduler {
  private readonly config: WarmingConfig
  private readonly deps: WarmingDeps
  private timer: TimerHandle | undefined
  private inflight: Promise<void> | undefined
  private snapshot: WarmingSnapshot | undefined
  private lastActivityAt = 0
  private busy = false
  private generation = 0
  private stopped = false

  constructor(config: WarmingConfig, deps: WarmingDeps) {
    this.config = config
    this.deps = deps
  }

  /** True while a warming request is scheduled. */
  isActive(): boolean {
    return !this.stopped && this.timer !== undefined
  }

  isStopped(): boolean {
    return this.stopped
  }

  /** A real model request started: cancel the pending warm and ignore results already in flight. */
  requestStarted(): void {
    this.generation++
    this.busy = true
    this.clearTimer()
  }

  /**
   * A real model request finished. A snapshot restarts the warming window;
   * null (subagent, aborted or failed request) leaves the current one as is.
   */
  requestFinished(snapshot: WarmingSnapshot | null): void {
    this.busy = false
    if (snapshot !== null && !this.stopped) {
      this.snapshot = snapshot
      this.lastActivityAt = this.deps.now()
    }
    this.schedule()
  }

  stop(reason?: string): void {
    if (this.stopped) return
    this.stopped = true
    this.generation++
    this.clearTimer()
    if (reason) this.deps.log(`Warming stopped: ${reason}`)
  }

  /** Test hook: resolve once the in-flight warming request settles. */
  async flush(): Promise<void> {
    await this.inflight
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.deps.clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private schedule(): void {
    if (this.stopped || this.busy || !this.snapshot) return
    this.clearTimer()
    const remaining = this.config.durationMs - (this.deps.now() - this.lastActivityAt)
    if (remaining <= 0) {
      this.stop('idle window elapsed')
      return
    }
    this.timer = this.deps.setTimeout(() => {
      this.timer = undefined
      this.tick()
    }, Math.min(this.config.intervalMs, remaining))
  }

  private tick(): void {
    if (this.stopped || this.busy || !this.snapshot) return
    if (this.deps.now() - this.lastActivityAt >= this.config.durationMs) {
      this.stop('idle window elapsed')
      return
    }
    this.inflight = this.warm(this.generation)
  }

  private async warm(generation: number): Promise<void> {
    try {
      const usage = await this.deps.send(this.snapshot!, this.config.prompt)
      if (generation !== this.generation) return
      if (usage?.cache_read_input_tokens === 0) {
        this.stop('provider reported a prompt-cache miss')
        return
      }
    } catch (error) {
      if (generation !== this.generation) return
      this.deps.log(
        `Warming request failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (generation !== this.generation) return
    this.schedule()
  }
}

let scheduler: WarmingScheduler | undefined
let schedulerConfig = ''

function createDefaultDeps(): WarmingDeps {
  return {
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: handle => clearTimeout(handle),
    log: message => logForDebugging(`[warming] ${message}`),
    send: async (snapshot, prompt) => {
      const { queryText } = await import('../ai/query.js')
      const result = await queryText({
        ...(snapshot.system ? { system: snapshot.system } : {}),
        messages: buildWarmingMessages(snapshot, prompt),
        maxOutputTokens: 16,
      })
      return result.usage
    },
  }
}

/** True when the merged settings enable warming with a usable configuration. */
export function isWarmingEnabled(): boolean {
  return resolveWarmingConfig(
    getInitialSettings().warming as WarmingSettings,
  ) !== null
}

/** Rebuild the scheduler when the merged configuration changed. */
function currentScheduler(): WarmingScheduler | undefined {
  const config = resolveWarmingConfig(
    getInitialSettings().warming as WarmingSettings,
  )
  if (!config) {
    scheduler?.stop()
    scheduler = undefined
    schedulerConfig = ''
    return undefined
  }
  const serialized = JSON.stringify(config)
  if (scheduler && serialized !== schedulerConfig) {
    scheduler.stop('configuration changed')
    scheduler = undefined
  }
  if (!scheduler) {
    scheduler = new WarmingScheduler(config, createDefaultDeps())
    schedulerConfig = serialized
  }
  return scheduler
}

/** Call when a top-level model request starts. */
export function warmingRequestStarted(): void {
  scheduler?.requestStarted()
}

/**
 * Call when a top-level model request finishes. `snapshot` is the prompt that
 * was sent, or null when the request was aborted or failed.
 */
export function warmingRequestFinished(snapshot: WarmingSnapshot | null): void {
  const current = currentScheduler()
  if (!current) return
  current.requestFinished(snapshot)
}

/** Test hook: drop the module-level scheduler. */
export function resetWarmingScheduler(): void {
  scheduler?.stop()
  scheduler = undefined
  schedulerConfig = ''
}
