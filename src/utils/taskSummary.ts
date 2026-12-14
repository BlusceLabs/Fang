/**
 * Periodic task summary for `claude ps`.
 *
 * Fires mid-turn (throttled) so a long-running agent still refreshes what
 * it's working on. Only the top-level conversation generates summaries;
 * subagents and forks don't.
 */
import type { BetaTextBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { UUID } from 'crypto'
import { getSessionId } from '../bootstrap/state.js'
import type { ToolUseContext } from '../Tool.js'
import type { Message } from '../types/message.js'
import { logForDebugging } from './debug.js'
import { getSmallFastModel } from './model/model.js'
import { saveTaskSummary } from './sessionStorage.js'
import { sideQuery } from './sideQuery.js'
import type { SystemPrompt } from './systemPromptType.js'

/** Minimum time between two summaries. */
const MIN_INTERVAL_MS = 60_000
/** Cap on the transcript text sent to the summarizer. */
const MAX_TRANSCRIPT_CHARS = 12_000

let lastGeneratedAt = 0
let inFlight = false

/** Whether enough time has passed (and nothing is in flight) for a new summary. */
export function shouldGenerateTaskSummary(): boolean {
  return !inFlight && Date.now() - lastGeneratedAt >= MIN_INTERVAL_MS
}

const SUMMARY_INSTRUCTIONS =
  'Summarize what the coding agent is doing right now in one short sentence of at most 12 words. ' +
  'This is shown in a `ps` task list. No quotes, no markdown, no trailing period.'

function extractText(message: Message): string {
  if (message.type === 'assistant') {
    return message.message.content
      .map(block =>
        block.type === 'text'
          ? block.text
          : block.type === 'tool_use'
            ? `[tool: ${block.name}]`
            : '',
      )
      .filter(Boolean)
      .join('\n')
  }
  if (message.type === 'user') {
    const content = message.message.content
    if (typeof content === 'string') return content
    return content
      .map(block =>
        block.type === 'text'
          ? block.text
          : block.type === 'tool_result'
            ? '[tool result]'
            : '',
      )
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

async function generateTaskSummary(params: {
  systemPrompt: SystemPrompt
  toolUseContext: ToolUseContext
  forkContextMessages: Message[]
}): Promise<void> {
  const transcript = params.forkContextMessages
    .map(message => {
      const text = extractText(message)
      return text ? `${message.type}: ${text}` : ''
    })
    .filter(Boolean)
    .join('\n')
    .slice(-MAX_TRANSCRIPT_CHARS)

  if (!transcript.trim()) return

  const response = await sideQuery({
    model: getSmallFastModel(),
    system: [
      SUMMARY_INSTRUCTIONS,
      params.systemPrompt.join('\n').slice(0, 4000),
    ].join('\n\n'),
    messages: [{ role: 'user', content: transcript }],
    max_tokens: 64,
    signal: params.toolUseContext.abortController.signal,
    querySource: 'task_summary',
  })

  const text = response.content
    .find((block): block is BetaTextBlock => block.type === 'text')
    ?.text.trim()
  if (text) {
    // SessionId is a branded string; saveTaskSummary predates the brand and
    // still types its parameter as UUID.
    saveTaskSummary(getSessionId() as unknown as UUID, text)
  }
}

/**
 * Kick off a task summary if one is due. Fire-and-forget; failures are
 * logged and never affect the query loop.
 */
export function maybeGenerateTaskSummary(params: {
  systemPrompt: SystemPrompt
  userContext: Record<string, string>
  systemContext: Record<string, string>
  toolUseContext: ToolUseContext
  forkContextMessages: Message[]
}): void {
  if (!shouldGenerateTaskSummary()) return
  lastGeneratedAt = Date.now()
  inFlight = true
  void generateTaskSummary(params)
    .catch(error => {
      logForDebugging(`[task-summary] failed: ${error}`)
    })
    .finally(() => {
      inFlight = false
    })
}
