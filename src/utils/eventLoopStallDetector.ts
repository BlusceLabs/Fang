/**
 * Event-loop stall detector. Logs when the main thread is blocked long
 * enough to hurt UI responsiveness (ant-only debug aid).
 */
import { monitorEventLoopDelay } from 'perf_hooks'
import { logForDebugging } from './debug.js'

/** A stall is a block longer than this. */
const DEFAULT_THRESHOLD_MS = 500
/** How often to inspect the histogram. */
const CHECK_INTERVAL_MS = 5_000

/**
 * Start monitoring the event loop for stalls.
 *
 * @returns cleanup function that stops monitoring
 */
export function startEventLoopStallDetector(
  thresholdMs: number = DEFAULT_THRESHOLD_MS,
): () => void {
  const histogram = monitorEventLoopDelay({ resolution: 20 })
  histogram.enable()

  const timer = setInterval(() => {
    const maxMs = histogram.max / 1e6
    if (maxMs >= thresholdMs) {
      logForDebugging(
        `[event-loop] main thread blocked ~${Math.round(maxMs)}ms (threshold ${thresholdMs}ms)`,
        { level: 'warn' },
      )
    }
    histogram.reset()
  }, CHECK_INTERVAL_MS)
  timer.unref?.()

  return () => {
    clearInterval(timer)
    histogram.disable()
  }
}
