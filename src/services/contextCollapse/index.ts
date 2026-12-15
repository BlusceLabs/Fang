/**
 * Context-collapse store (original not part of this snapshot). Exposes the
 * stats shape read by `TokenWarning.tsx` plus a subscription hook; with no
 * collapse engine, stats stay at zero.
 */
import type { QuerySource } from '../../constants/querySource.js'
import type { ToolUseContext } from '../../Tool.js'
import type {
  AssistantMessage,
  Message,
  StreamEvent,
} from '../../types/message.js'

export interface ContextCollapseStats {
  collapsedSpans: number
  collapsedMessages: number
  stagedSpans: number
  health: {
    totalSpawns: number
    totalErrors: number
    totalEmptySpawns: number
    emptySpawnWarningEmitted: boolean
    lastError?: string
  }
}

const stats: ContextCollapseStats = {
  collapsedSpans: 0,
  collapsedMessages: 0,
  stagedSpans: 0,
  health: {
    totalSpawns: 0,
    totalErrors: 0,
    totalEmptySpawns: 0,
    emptySpawnWarningEmitted: false,
  },
}

export function getStats(): ContextCollapseStats {
  return stats
}

/** Whether the collapse strategy is active for this session. */
export function isContextCollapseEnabled(): boolean {
  return false
}

/** Initialize the collapse engine. No-op without an engine. */
export function initContextCollapse(): void {}

/** Reset collapse state (e.g. on /clear). No-op without an engine. */
export function resetContextCollapse(): void {}

/** Subscribe to stats changes. Returns an unsubscribe function. */
export function subscribe(_listener: () => void): () => void {
  return () => {}
}

export type CollapseResult = { messages: Message[] }

/**
 * Project the collapsed view and stage new collapses. With no collapse engine
 * the view is the input unchanged.
 */
export async function applyCollapsesIfNeeded(
  messages: Message[],
  _toolUseContext: ToolUseContext,
  _querySource: QuerySource,
): Promise<CollapseResult> {
  return { messages }
}

/** Whether a prompt-too-long error should be withheld pending collapse recovery. */
export function isWithheldPromptTooLong(
  _message: Message | StreamEvent | undefined,
  _isPromptTooLongMessage: (msg: AssistantMessage) => boolean,
  _querySource: QuerySource,
): boolean {
  return false
}

/** Drain staged collapses after an overflow error. Nothing is staged here. */
export function recoverFromOverflow(
  messages: Message[],
  _querySource: QuerySource,
): { messages: Message[]; committed: number } {
  return { messages, committed: 0 }
}
