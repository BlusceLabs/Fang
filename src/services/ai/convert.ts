/**
 * Conversions between Fang's internal message shapes and AI SDK model
 * messages.
 *
 * The internal shapes follow the content-block convention used throughout
 * the codebase (text / thinking / tool_use / tool_result / image). They are
 * declared structurally here so this module stays self-contained.
 */

import type {
  AssistantModelMessage,
  ModelMessage,
  ToolModelMessage,
  UserModelMessage,
} from 'ai'

// ── Internal shapes ───────────────────────────────────────────────────────

export type InternalContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | {
      type: 'tool_result'
      tool_use_id: string
      content?: string | Array<{ type?: string; text?: string }>
    }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

export interface InternalMessage {
  // Envelope form used throughout the app: { type, message: { role, content } }
  type?: string
  message?: {
    role?: 'user' | 'assistant'
    content?: string | InternalContentBlock[]
  }
  // Bare form, accepted for convenience.
  role?: 'user' | 'assistant'
  content?: string | InternalContentBlock[]
}

type AssistantPart = Exclude<AssistantModelMessage['content'], string>[number]
type UserPart = Exclude<UserModelMessage['content'], string>[number]
type ToolResultPart = ToolModelMessage['content'][number]

// ── Mapping ──────────────────────────────────────────────────────────────

function roleOf(message: InternalMessage): 'user' | 'assistant' | undefined {
  return message.message?.role ?? message.role
}

function blocksOf(message: InternalMessage): InternalContentBlock[] {
  const content = message.message?.content ?? message.content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content : []
}

function toolResultText(
  content: Extract<InternalContentBlock, { type: 'tool_result' }>['content'],
): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(block => (typeof block?.text === 'string' ? block.text : ''))
      .join('\n')
  }
  return ''
}

/**
 * Convert internal messages to AI SDK `ModelMessage`s, grouping tool results
 * into the `tool` role the AI SDK expects. Non-conversation messages
 * (system, progress, attachment…) are skipped.
 *
 * The transcript stores one assistant message per content block, so a single
 * turn (thinking, text, several tool calls) arrives as several consecutive
 * assistant messages. OpenAI-compatible providers reject consecutive
 * assistant messages, so adjacent same-role messages are merged.
 */
export function toModelMessages(messages: readonly InternalMessage[]): ModelMessage[] {
  const out: ModelMessage[] = []
  const toolNames = new Map<string, string>()

  const appendAssistant = (parts: AssistantPart[]): void => {
    const last = out.at(-1)
    if (last?.role === 'assistant' && Array.isArray(last.content)) {
      last.content.push(...parts)
      return
    }
    out.push({ role: 'assistant', content: parts })
  }

  const appendUser = (parts: UserPart[]): void => {
    const last = out.at(-1)
    if (last?.role === 'user' && Array.isArray(last.content)) {
      last.content.push(...parts)
      return
    }
    out.push({ role: 'user', content: parts })
  }

  const appendToolResults = (parts: ToolResultPart[]): void => {
    const last = out.at(-1)
    if (last?.role === 'tool' && Array.isArray(last.content)) {
      last.content.push(...parts)
      return
    }
    out.push({ role: 'tool', content: parts })
  }

  for (const message of messages) {
    const role = roleOf(message)
    if (role !== 'user' && role !== 'assistant') continue
    const blocks = blocksOf(message)

    if (role === 'user') {
      const userParts: UserPart[] = []
      const toolResults: ToolResultPart[] = []
      for (const block of blocks) {
        if (block.type === 'text') {
          if (block.text) userParts.push({ type: 'text', text: block.text })
        } else if (block.type === 'image') {
          userParts.push({
            type: 'image',
            image: block.source.data,
          })
        } else if (block.type === 'tool_result') {
          toolResults.push({
            type: 'tool-result',
            toolCallId: block.tool_use_id,
            toolName: toolNames.get(block.tool_use_id) ?? '',
            output: { type: 'text', value: toolResultText(block.content) },
          })
        }
      }
      // Tool results must lead the user turn so they sit directly after the
      // assistant message that requested them.
      if (toolResults.length > 0) appendToolResults(toolResults)
      if (userParts.length > 0) appendUser(userParts)
      continue
    }

    const parts: AssistantPart[] = []
    for (const block of blocks) {
      if (block.type === 'text') {
        if (block.text) parts.push({ type: 'text', text: block.text })
      } else if (block.type === 'thinking') {
        if (block.thinking) parts.push({ type: 'reasoning', text: block.thinking })
      } else if (block.type === 'tool_use') {
        toolNames.set(block.id, block.name)
        parts.push({
          type: 'tool-call',
          toolCallId: block.id,
          toolName: block.name,
          input: block.input as Record<string, unknown>,
        })
      }
    }
    if (parts.length > 0) appendAssistant(parts)
  }

  return out
}

/** Map an AI SDK finish reason to the internal stop-reason vocabulary. */
export function mapFinishReason(
  reason: string | undefined,
): 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence' | 'refusal' | null {
  switch (reason) {
    case 'stop':
      return 'end_turn'
    case 'tool-calls':
      return 'tool_use'
    case 'length':
      return 'max_tokens'
    case 'content-filter':
      return 'refusal'
    default:
      return null
  }
}

export interface InternalUsage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

/** Map AI SDK usage to the internal usage shape. */
export function mapUsage(usage:
  | {
      inputTokens?: number
      outputTokens?: number
      cachedInputTokens?: number
    }
  | undefined): InternalUsage {
  return {
    input_tokens: usage?.inputTokens ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
    ...(usage?.cachedInputTokens !== undefined
      ? { cache_read_input_tokens: usage.cachedInputTokens }
      : {}),
  }
}
