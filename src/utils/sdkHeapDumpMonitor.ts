/**
 * Memory monitor for long-running SDK sessions. Takes a heap snapshot when
 * the process grows past a threshold so leaks can be diagnosed after the
 * fact (ant-only).
 */
import { join } from 'path'
import { tmpdir } from 'os'
import { writeHeapSnapshot } from 'v8'
import { logForDebugging } from './debug.js'

const CHECK_INTERVAL_MS = 60_000
const HEAP_DUMP_THRESHOLD_BYTES = 1.5 * 1024 * 1024 * 1024
const MAX_DUMPS_PER_SESSION = 3

/**
 * Start monitoring SDK process memory.
 *
 * @returns cleanup function that stops monitoring
 */
export function startSdkMemoryMonitor(
  thresholdBytes: number = HEAP_DUMP_THRESHOLD_BYTES,
): () => void {
  let dumpsWritten = 0

  const timer = setInterval(() => {
    if (dumpsWritten >= MAX_DUMPS_PER_SESSION) return
    const { heapUsed, rss } = process.memoryUsage()
    if (heapUsed < thresholdBytes) return

    dumpsWritten++
    const file = join(
      tmpdir(),
      `fang-heap-${process.pid}-${Date.now()}.heapsnapshot`,
    )
    try {
      writeHeapSnapshot(file)
      logForDebugging(
        `[memory] heapUsed=${Math.round(heapUsed / 1024 / 1024)}MB rss=${Math.round(rss / 1024 / 1024)}MB, wrote ${file}`,
        { level: 'warn' },
      )
    } catch (error) {
      logForDebugging(`[memory] failed to write heap snapshot: ${error}`, {
        level: 'warn',
      })
    }
  }, CHECK_INTERVAL_MS)
  timer.unref?.()

  return () => clearInterval(timer)
}
