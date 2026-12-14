/**
 * Watches the terminal background color (OSC 11) so the 'auto' theme setting
 * can react to live light/dark changes.
 */
import type { TerminalQuerier } from '../ink/terminal-querier.js'
import { oscColor } from '../ink/terminal-querier.js'
import { logForDebugging } from './debug.js'
import {
  setCachedSystemTheme,
  type SystemTheme,
  themeFromOscColor,
} from './systemTheme.js'

/** How often to re-query the terminal background color. */
const POLL_INTERVAL_MS = 5_000

/**
 * Start watching the terminal background color. Calls `setSystemTheme`
 * immediately with the current value and again on every change.
 *
 * @returns cleanup function that stops the watcher
 */
export function watchSystemTheme(
  querier: TerminalQuerier,
  setSystemTheme: (theme: SystemTheme) => void,
): () => void {
  let stopped = false
  let lastTheme: SystemTheme | undefined

  const poll = async (): Promise<void> => {
    if (stopped) return
    try {
      const [response] = await Promise.all([
        querier.send(oscColor(11)),
        querier.flush(),
      ])
      if (stopped || !response || response.type !== 'osc') return
      const theme = themeFromOscColor(response.data)
      if (!theme) {
        logForDebugging(
          `[auto-theme] unrecognized OSC 11 response: ${response.data}`,
        )
        return
      }
      setCachedSystemTheme(theme)
      if (theme !== lastTheme) {
        lastTheme = theme
        setSystemTheme(theme)
      }
    } catch (error) {
      logForDebugging(`[auto-theme] OSC 11 query failed: ${error}`, {
        level: 'warn',
      })
    }
  }

  void poll()
  const timer = setInterval(() => void poll(), POLL_INTERVAL_MS)

  return () => {
    stopped = true
    clearInterval(timer)
  }
}
