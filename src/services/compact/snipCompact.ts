/**
 * History-snip runtime helpers (feature-gated `HISTORY_SNIP`). The original
 * implementation is not part of this snapshot; snips report disabled so the
 * nudge and the Snip tool stay off.
 */
import type { Message } from '../../types/message.js'

export type SnipCompactResult = {
  messages: Message[]
  tokensFreed: number
  boundaryMessage?: Message
  /** Whether a snip actually ran (vs. a no-op). */
  executed: boolean
}

export function isSnipRuntimeEnabled(): boolean {
  return false
}

export function shouldNudgeForSnips(_messages: unknown[]): boolean {
  return false
}

/**
 * Nudge shown when history snips are available. Inert in this build: the
 * snip engine is absent, so the feature gate never surfaces it.
 */
export const SNIP_NUDGE_TEXT =
  'Older conversation history can be snipped to free context. Continue working normally \u2014 snipping happens automatically when needed.'

/** No snip engine in this build, so nothing is removed from the view. */
export function snipCompactIfNeeded(
  messages: Message[],
  _opts?: { force?: boolean },
): SnipCompactResult {
  return { messages, tokensFreed: 0, executed: false }
}

/** True when a message is an internal snip registration marker. */
export function isSnipMarkerMessage(_message: Message): boolean {
  return false
}
