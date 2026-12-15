/**
 * Reactive compaction: when the API rejects a request because the prompt is
 * too long (or media is too large), summarize the conversation once and
 * retry, instead of failing the turn.
 *
 * Proactive auto-compact runs before the request; this is the after-the-fact
 * path. Both are single-shot per turn (callers track `hasAttempted`).
 */
import type { Message, StreamEvent } from '../../types/message.js'
import { logForDebugging } from '../../utils/debug.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../analytics/growthbook.js'
import {
  isMediaSizeError,
  isMediaSizeErrorMessage,
  isPromptTooLongMessage,
} from '../api/errors.js'
import { type CompactionResult, compactConversation } from './compact.js'

/** Below this many messages there is nothing worth summarizing. */
const MIN_MESSAGES_FOR_RETRY = 2

/** Result of a reactive compaction attempt. */
export type ReactiveCompactOutcome =
  | { ok: true; result: CompactionResult }
  | {
      ok: false
      reason:
        | 'too_few_groups'
        | 'aborted'
        | 'exhausted'
        | 'error'
        | 'media_unstrippable'
    }

/** Whether reactive compaction is enabled by remote config. */
export function isReactiveCompactEnabled(): boolean {
  return getFeatureValue_CACHED_MAY_BE_STALE<boolean>(
    'tengu_reactive_compact',
    true,
  )
}

/** Whether compaction should *only* happen reactively (no proactive auto). */
export function isReactiveOnlyMode(): boolean {
  return getFeatureValue_CACHED_MAY_BE_STALE<boolean>(
    'tengu_reactive_compact_only',
    false,
  )
}

/** Whether this streamed item is a withheld prompt-too-long error. */
export function isWithheldPromptTooLong(
  message: Message | StreamEvent | undefined,
): boolean {
  return message?.type === 'assistant' && isPromptTooLongMessage(message)
}

/** Whether this streamed item is a withheld media-size error. */
export function isWithheldMediaSizeError(
  message: Message | StreamEvent | undefined,
): boolean {
  return message?.type === 'assistant' && isMediaSizeErrorMessage(message)
}

/**
 * Attempt compaction after a rejected request. Returns null when no attempt
 * should be made or the attempt failed - callers then surface the error.
 */
export async function tryReactiveCompact(params: {
  hasAttempted: boolean
  querySource: string
  aborted: boolean
  messages: Message[]
  cacheSafeParams: CacheSafeParams
}): Promise<CompactionResult | null> {
  if (params.hasAttempted || params.aborted) return null
  if (!isReactiveCompactEnabled()) return null
  if (params.messages.length < MIN_MESSAGES_FOR_RETRY) {
    logForDebugging('[reactive-compact] skipped: too few messages')
    return null
  }
  try {
    return await compactConversation(
      params.messages,
      params.cacheSafeParams.toolUseContext,
      params.cacheSafeParams,
      false,
      undefined,
      true,
    )
  } catch (error) {
    logForDebugging(`[reactive-compact] failed: ${error}`)
    return null
  }
}

/**
 * Manual-path variant used by /compact when the request is rejected for
 * prompt length. Distinguishes failure reasons so the caller can show a
 * specific message.
 */
export async function reactiveCompactOnPromptTooLong(
  messages: Message[],
  cacheSafeParams: CacheSafeParams,
  options: {
    customInstructions?: string
    trigger?: 'manual' | 'auto'
  } = {},
): Promise<ReactiveCompactOutcome> {
  if (messages.length < MIN_MESSAGES_FOR_RETRY) {
    return { ok: false, reason: 'too_few_groups' }
  }
  try {
    const result = await compactConversation(
      messages,
      cacheSafeParams.toolUseContext,
      cacheSafeParams,
      false,
      options.customInstructions,
      options.trigger !== 'manual',
    )
    return { ok: true, result }
  } catch (error) {
    if (cacheSafeParams.toolUseContext.abortController.signal.aborted) {
      return { ok: false, reason: 'aborted' }
    }
    if (error instanceof Error && isMediaSizeError(error.message)) {
      return { ok: false, reason: 'media_unstrippable' }
    }
    logForDebugging(`[reactive-compact] manual compaction failed: ${error}`)
    return { ok: false, reason: 'error' }
  }
}
