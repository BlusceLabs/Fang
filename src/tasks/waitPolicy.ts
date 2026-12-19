/**
 * Stop repeated wait/poll calls on a silent running process.
 *
 * Models re-issue identical wait/poll calls on a background process that has
 * printed nothing new; each repeat is a full model turn. This tracks, per
 * session, how many consecutive observations saw no new output, so after a
 * couple of them the caller can promote the process to notify-on-complete and
 * tell the model to stop checking: the exit arrives as a message.
 *
 * The baseline is the spawn (zero characters observed), so the first check on
 * a silent process already counts as one unchanged observation.
 *
 * Adapted from NousResearch/hermes-agent (tools/process_registry_wait_policy.py).
 */

export const WAIT_PROMOTE_AFTER = 2
export const WAIT_MAX_TRACKED = 512

export type WaitPolicy = {
  /**
   * Record one still-running observation and return the consecutive
   * no-new-output count. Old sessions are forgotten past `maxTracked`.
   */
  observe: (sessionId: string, totalOutputChars: number) => number
  /** Drop one session's state (on exit or when it stops being polled). */
  forget: (sessionId: string) => void
  /** Drop everything. */
  reset: () => void
  readonly size: number
}

export function createWaitPolicy(
  options: { maxTracked?: number } = {},
): WaitPolicy {
  const maxTracked = options.maxTracked ?? WAIT_MAX_TRACKED
  // Insertion order doubles as age: the oldest session is evicted first.
  const state = new Map<string, { total: number; count: number }>()

  return {
    observe(sessionId, totalOutputChars) {
      const total = Math.max(0, Math.trunc(totalOutputChars))
      // The baseline is the spawn: zero characters observed.
      const last = state.get(sessionId) ?? { total: 0, count: 0 }
      const count = last.total === total ? last.count + 1 : 0
      state.delete(sessionId)
      state.set(sessionId, { total, count })
      while (state.size > maxTracked) {
        const oldest = state.keys().next().value
        if (oldest === undefined) break
        state.delete(oldest)
      }
      return count
    },
    forget(sessionId) {
      state.delete(sessionId)
    },
    reset() {
      state.clear()
    },
    get size() {
      return state.size
    },
  }
}

/** True once repeated unchanged observations justify promoting to notify-on-complete. */
export function shouldPromote(
  unchangedCount: number,
  promoteAfter: number = WAIT_PROMOTE_AFTER,
): boolean {
  return unchangedCount >= promoteAfter
}

/** Note appended when the process was promoted: stop polling, the exit starts a new turn. */
export function waitStopNote(sessionId: string): string {
  return `The process is still running and has printed nothing new since your last check. notify_on_complete has been turned on for it: when it exits, a message with its exit code and final output starts a new turn automatically, even after you end this turn. Do NOT call wait or poll on ${sessionId} again, and do not sleep or loop to wait for it. If you have other work, do it now; otherwise end your turn with a one-line status and report the result when the completion message arrives.`
}

/** Note for a one-shot run: its stop gate hands the exit over before the run ends. */
export function finiteStopNote(sessionId: string): string {
  return `The process is still running and has printed nothing new since your last check. This is a one-shot run: when you end your turn, Fang waits for ${sessionId} and gives you its exit code and output before the run finishes. Do NOT call wait or poll on it again; do other work or end your turn.`
}

/** Note for a repeated unchanged poll that nothing will answer: point at a blocking wait. */
export function pollToWaitNote(sessionId: string): string {
  return `The process is still running and has printed nothing new since your last poll. Polling again will not help: block on it with a wait (session ${sessionId}), or do other work first.`
}
