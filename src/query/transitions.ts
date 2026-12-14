/**
 * Transition records explaining why the query loop continued or returned.
 * `Continue` is stored on the loop state so later iterations (and tests) can
 * tell which recovery path just fired without inspecting message contents.
 */

/** Why the previous iteration continued the loop. */
export type Continue = {
  /**
   * Machine-readable reason. Known values include 'collapse_drain_retry',
   * 'reactive_compact_retry', 'max_output_tokens_escalate',
   * 'max_output_tokens_recovery', 'stop_hook_blocking',
   * 'token_budget_continuation' and 'next_turn'.
   */
  reason: string
  /** Recovery attempt number for 'max_output_tokens_recovery'. */
  attempt?: number
  /** Bytes committed by the drain for 'collapse_drain_retry'. */
  committed?: unknown
}

/** Why the query loop returned instead of continuing. */
export type Terminal = {
  /**
   * Machine-readable reason. Known values include 'completed',
   * 'blocking_limit', 'image_error', 'model_error', 'aborted_streaming',
   * 'aborted_tools', 'prompt_too_long', 'stop_hook_prevented',
   * 'hook_stopped' and 'max_turns'.
   */
  reason: string
  /** The error that ended the query for 'model_error'. */
  error?: unknown
  /** Turn count reached for 'max_turns'. */
  turnCount?: number
}
