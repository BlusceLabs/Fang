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

// ── Mapping ──────────────────────────────────────────────────────────────

function roleOf(message: InternalMessage): 'user' | 'assistant' | undefined {
  return message.message?.role ?? message.role
}

function blocksOf(message: InternalMessage): InternalContentBlock[] {
  const content = message.message?.content ?? message.content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content : []
}

/**
 * Convert internal messages to AI SDK `ModelMessage`s, grouping tool results
 * into the `tool` role the AI SDK expects. Non-conversation messages
 * (system, progress, attachment…) are skipped.
 */
export function toModelMessages(messages: readonly InternalMessage[]): ModelMessage[] {
  const out: ModelMessage[] = []

  for (const message of messages) {
    const role = roleOf(message)
    if (role !== 'user' && role !== 'assistant') continue
    const blocks = blocksOf(message)

    if (role === 'user') {
      const parts: UserModelMessage['content'] = []
      const pending = Array.isArray(parts) ? parts : []
      for (const block of blocks) {
        if (block.type === 'text') {
          pending.push({ type: 'text', text: block.text })
        } else if (block.type === 'image') {
          pending.push({
            type: 'image',
            image: block.source.data,
          })
        } else if (block.type === 'tool_result') {
          const text =
            typeof block.content === 'string'
              ? block.content
              : Array.isArray(block.content)
                ? block.content
                    .map(b => (typeof b?.text === 'string' ? b.text : ''))
                    .join('\n')
                : ''
          const toolMessage: ToolModelMessage = {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: block.tool_use_id,
                toolName: '',
                output: { type: 'text', value: text },
              },
            ],
          }
          out.push(toolMessage)
        }
      }
      if (pending.length > 0) {
        out.push({ role: 'user', content: pending })
      }
      continue
    }

    const parts: AssistantModelMessage['content'] = []
    const pending = Array.isArray(parts) ? parts : []
    for (const block of blocks) {
      if (block.type === 'text') {
        pending.push({ type: 'text', text: block.text })
      } else if (block.type === 'thinking') {
        pending.push({ type: 'reasoning', text: block.thinking })
      } else if (block.type === 'tool_use') {
        pending.push({
          type: 'tool-call',
          toolCallId: block.id,
          toolName: block.name,
          input: block.input as Record<string, unknown>,
        })
      }
    }
    if (pending.length > 0) {
      out.push({ role: 'assistant', content: pending })
    }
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
