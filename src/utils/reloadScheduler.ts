/**
 * Coalescing reload scheduler.
 *
 * A burst of change notifications (plugins finishing activation, config
 * edits, credential switches) should trigger one reload, not one per
 * notification. Requests are debounced, and a request that arrives while a
 * reload is running schedules exactly one follow-up instead of piling up.
 *
 * Timers are injectable so the behavior is deterministic in checks.
 */

export type ReloadSchedulerOptions = {
  reload: () => void | Promise<void>
  debounceMs?: number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  onError?: (error: unknown) => void
}

export type ReloadScheduler = {
  /** Ask for a reload; bursts collapse into one. */
  request: () => void
  /** Resolves once nothing is pending or running. */
  idle: () => Promise<void>
  /** Cancel pending work; a running reload still finishes. */
  dispose: () => void
}

export const DEFAULT_RELOAD_DEBOUNCE_MS = 250

export function createReloadScheduler(
  options: ReloadSchedulerOptions,
): ReloadScheduler {
  const debounceMs = options.debounceMs ?? DEFAULT_RELOAD_DEBOUNCE_MS
  const schedule = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = options.clearTimeout ?? (handle => clearTimeout(handle as never))

  let timer: unknown
  let running = false
  let requestedWhileRunning = false
  let disposed = false
  let busy: Promise<void> | undefined
  let settleBusy: (() => void) | undefined

  const markBusy = (): void => {
    if (busy) return
    busy = new Promise(resolve => {
      settleBusy = resolve
    })
  }

  const settle = (): void => {
    if (timer !== undefined || running || !busy) return
    settleBusy?.()
    busy = undefined
    settleBusy = undefined
  }

  const arm = (): void => {
    if (timer !== undefined) cancel(timer)
    timer = schedule(() => {
      timer = undefined
      void run()
    }, debounceMs)
  }

  const run = async (): Promise<void> => {
    if (disposed) return
    running = true
    try {
      await options.reload()
    } catch (error) {
      options.onError?.(error)
    } finally {
      running = false
      if (requestedWhileRunning && !disposed) {
        requestedWhileRunning = false
        arm()
      } else {
        settle()
      }
    }
  }

  return {
    request() {
      if (disposed) return
      markBusy()
      if (running) {
        requestedWhileRunning = true
        return
      }
      arm()
    },
    idle() {
      return busy ?? Promise.resolve()
    },
    dispose() {
      disposed = true
      if (timer !== undefined) {
        cancel(timer)
        timer = undefined
      }
      settle()
    },
  }
}
