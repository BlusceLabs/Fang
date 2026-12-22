/**
 * Native AI SDK streaming for assistant turns.
 *
 * Emits the app's internal stream items directly from `streamText`:
 *  - `stream_event` items wrap the AI SDK's own stream parts (no translation)
 *  - `assistant` items carry completed content blocks (text / thinking /
 *    tool_use) so downstream tool execution and the transcript work unchanged
 */

import { jsonSchema, streamText, tool, type ToolSet } from 'ai'
import { randomUUID } from 'crypto'

import { toModelMessages, type InternalMessage } from './convert.js'
import { toProviderError } from './errors.js'
import { clampOutputTokens, getLanguageModel } from './provider.js'
import { recordRequestUsage } from '../../utils/requestMetrics.js'

// ── Tool input ───────────────────────────────────────────────────────────

export interface NativeTool {
  name: string
  description: string
  /** Plain JSON schema, when the tool provides one. */
  inputJSONSchema?: Record<string, unknown>
  /** Zod (or other Standard Schema) validator, when the tool provides one. */
  inputSchema?: unknown
}

function toToolSet(tools: readonly NativeTool[]): ToolSet | undefined {
  if (tools.length === 0) return undefined
  const set: ToolSet = {}
  for (const def of tools) {
    // The AI SDK requires an input schema; default to an open object schema.
    const inputSchema = def.inputJSONSchema
      ? jsonSchema(def.inputJSONSchema)
      : def.inputSchema
        ? (def.inputSchema as never)
        : jsonSchema({ type: 'object', properties: {} })
    set[def.name] = tool({
      description: def.description,
      inputSchema,
    })
  }
  return set
}

// ── Stream items ────────────────────────────────────────────────────────

export interface AssistantContentBlock {
  type: 'text' | 'thinking' | 'tool_use'
  [key: string]: unknown
}

export interface NativeAssistantMessage {
  type: 'assistant'
  message: {
    id: string
    type: 'message'
    role: 'assistant'
    model: string
    content: AssistantContentBlock[]
    stop_reason: string | null
    stop_sequence: null
    usage: {
      input_tokens: number
      output_tokens: number
      cache_read_input_tokens: number
      cache_creation_input_tokens: number
    }
  }
  requestId?: string
  uuid: string
  timestamp: string
}

export type NativeStreamItem =
  | { type: 'stream_event'; event: unknown; ttftMs?: number }
  | NativeAssistantMessage

export interface NativeStreamOptions {
  messages: InternalMessage[]
  system: string
  tools: readonly NativeTool[]
  model: string
  signal: AbortSignal
  maxOutputTokens?: number
  temperature?: number
}

// ── Streaming ───────────────────────────────────────────────────────────

/**
 * Run one assistant turn through the AI SDK, yielding stream parts and
 * completed content blocks.
 */
export async function* streamAssistant(
  opts: NativeStreamOptions,
): AsyncGenerator<NativeStreamItem> {
  const startedAt = Date.now()
  let firstChunkAt: number | undefined

  const tools = toToolSet(opts.tools)
  const maxOutputTokens = await clampOutputTokens(opts.maxOutputTokens)
  const result = streamText({
    model: await getLanguageModel(),
    system: opts.system,
    messages: toModelMessages(opts.messages),
    ...(tools ? { tools } : {}),
    abortSignal: opts.signal,
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(opts.temperature !== undefined
      ? { temperature: opts.temperature }
      : {}),
    // The default handler dumps the raw error (and stack) to stderr, which
    // corrupts the TUI and bypasses log redaction. The error part is yielded
    // and normalized below instead.
    onError: () => {},
  })

  // Accumulators for the content block currently being produced.
  let text = ''
  let thinking = ''

  const usage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  }
  let stopReason: string | null = null
  // Blocks are yielded as they complete, before the provider reports usage
  // and the finish reason. Keep references so the final metadata can be
  // stamped onto every message from this turn, matching the transcript's
  // existing convention (one assistant message per content block, final
  // usage/stop_reason on each).
  const emitted: NativeAssistantMessage[] = []

  const makeMessage = (block: AssistantContentBlock): NativeAssistantMessage => ({
    type: 'assistant',
    message: {
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model: opts.model,
      content: [block],
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { ...usage },
    },
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
  })

  const trackMessage = (message: NativeAssistantMessage): NativeAssistantMessage => {
    emitted.push(message)
    return message
  }

  for await (const part of result.fullStream) {
    if (firstChunkAt === undefined) firstChunkAt = Date.now()
    const ttftMs = firstChunkAt - startedAt
    yield {
      type: 'stream_event',
      event: part,
      ...(part.type === 'start' ? { ttftMs } : {}),
    }

    switch (part.type) {
      case 'text-delta':
        text += part.text
        break
      case 'text-end':
        if (text) {
          yield trackMessage(makeMessage({ type: 'text', text }))
          text = ''
        }
        break
      case 'reasoning-delta':
        thinking += part.text
        break
      case 'reasoning-end':
        if (thinking) {
          yield trackMessage(
            makeMessage({
              type: 'thinking',
              thinking,
              signature: '',
            }),
          )
          thinking = ''
        }
        break
      case 'tool-call':
        yield trackMessage(
          makeMessage({
            type: 'tool_use',
            id: part.toolCallId,
            name: part.toolName,
            input: part.input,
          }),
        )
        break
      case 'finish': {
        const total = part.totalUsage
        // The provider's exact prompt size replaces the estimate the
        // spinner showed while streaming.
        recordRequestUsage(total?.inputTokens)
        usage.input_tokens = total?.inputTokens ?? 0
        usage.output_tokens = total?.outputTokens ?? 0
        // Cached-input reporting varies by AI SDK version; read it loosely.
        usage.cache_read_input_tokens =
          (total as { cachedInputTokens?: number } | undefined)
            ?.cachedInputTokens ?? 0
        stopReason =
          part.finishReason === 'tool-calls'
            ? 'tool_use'
            : part.finishReason === 'length'
              ? 'max_tokens'
              : 'end_turn'
        for (const message of emitted) {
          message.message.usage = { ...usage }
          message.message.stop_reason = stopReason
        }
        break
      }
      case 'error': {
        throw toProviderError(part.error)
      }
    }
  }
}
