/**
 * Start the maintenance pass in a detached child process.
 *
 * A pass can take seconds to minutes (walking a large tree, removing a
 * multi-GB entry). Inline it holds up the session; on a thread it dies with a
 * short-lived command, its throttle stamp already spent. A detached child
 * outlives the command that launched it, and the pass's own cross-process lock
 * and marker make concurrent children skip, so each due pass runs with the
 * same rules as an inline one.
 */
import { spawn } from 'child_process'

/** Internal CLI flag: run one maintenance pass and exit. */
export const MAINTENANCE_PASS_FLAG = '--maintenance-pass'

/**
 * Spawn one detached pass through the CLI entrypoint. Best-effort: returns
 * false when no entrypoint is known or the spawn fails immediately.
 */
export function startDetachedMaintenancePass(
  entry: string | undefined = process.argv[1],
): boolean {
  if (!entry) {
    return false
  }
  try {
    const child = spawn(process.execPath, [entry, MAINTENANCE_PASS_FLAG], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    // An async spawn failure (ENOENT, EAGAIN) must not crash the parent.
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}
