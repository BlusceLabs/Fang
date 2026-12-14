/**
 * History-snip runtime helpers (feature-gated `HISTORY_SNIP`). The original
 * implementation is not part of this snapshot; snips report disabled so the
 * nudge and the Snip tool stay off.
 */

export function isSnipRuntimeEnabled(): boolean {
  return false
}

export function shouldNudgeForSnips(_messages: unknown[]): boolean {
  return false
}
