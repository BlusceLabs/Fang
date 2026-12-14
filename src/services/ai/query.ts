/**
 * AI SDK-backed model queries for Fang.
 *
 * This is the replacement for the Anthropic SDK call path: requests are sent
 * through the Vercel AI SDK (`streamText` / `generateText`), so the provider
 * is whatever `getLanguageModel()` resolves to.
 */

import {
  generateText,
  jsonSchema,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai'

import { mapFinishReason, mapUsage, type InternalUsage } from './convert.js'
import { getLanguageModel } from './provider.js'

// ── Tool definitions ─────────────────────────────────────────────────────

export interface FangToolDef {
  name: string
  description: string
  input_schema: Record<string, unknown>
}

function toToolSet(tools: readonly FangToolDef[] | undefined): ToolSet | undefined {
  if (!tools || tools.length === 0) return undefined
  const set: ToolSet = {}
  for (const def of tools) {
    set[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema(def.input_schema),
    })
  }
  return set
}

// ── Results ───────────────────────────────────────────────────────────────

export interface FangToolCall {
  id: string
  name: string
  input: unknown
}

export interface FangQueryResult {
  text: string
  reasoning: string
  toolCalls: FangToolCall[]
  usage: InternalUsage
  finishReason: string | undefined
  stopReason: ReturnType<typeof mapFinishReason>
}

export interface FangQueryOptions {
  system?: string
  messages: ModelMessage[]
  tools?: readonly FangToolDef[]
  signal?: AbortSignal
  maxOutputTokens?: number
  temperature?: number
  model?: LanguageModel
}

// ── Queries ──────────────────────────────────────────────────────────────

/** Single-shot (non-streaming) query. */
export async function queryText(
  options: FangQueryOptions,
): Promise<FangQueryResult> {
  const result = await generateText({
    model: options.model ?? (await getLanguageModel()),
    ...(options.system ? { system: options.system } : {}),
    messages: options.messages,
    ...(options.tools ? { tools: toToolSet(options.tools) } : {}),
    ...(options.signal ? { abortSignal: options.signal } : {}),
    ...(options.maxOutputTokens !== undefined
      ? { maxOutputTokens: options.maxOutputTokens }
      : {}),
    ...(options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
  })

  return {
    text: result.text,
    reasoning: result.reasoningText ?? '',
    toolCalls: result.toolCalls.map(call => ({
      id: call.toolCallId,
      name: call.toolName,
      input: call.input,
    })),
    usage: mapUsage(result.usage),
    finishReason: result.finishReason,
    stopReason: mapFinishReason(result.finishReason),
  }
}

export interface FangStreamHandlers {
  onText?(delta: string): void
  onReasoning?(delta: string): void
  onToolCall?(call: FangToolCall): void
}

/** Streaming query. Resolves with the accumulated result once the stream ends. */
export async function queryStream(
  options: FangQueryOptions,
  handlers: FangStreamHandlers = {},
): Promise<FangQueryResult> {
  const result = streamText({
    model: options.model ?? (await getLanguageModel()),
    ...(options.system ? { system: options.system } : {}),
    messages: options.messages,
    ...(options.tools ? { tools: toToolSet(options.tools) } : {}),
    ...(options.signal ? { abortSignal: options.signal } : {}),
    ...(options.maxOutputTokens !== undefined
      ? { maxOutputTokens: options.maxOutputTokens }
      : {}),
    ...(options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
  })

  let text = ''
  let reasoning = ''
  const toolCalls: FangToolCall[] = []
  let finishReason: string | undefined
  let usage: InternalUsage = { input_tokens: 0, output_tokens: 0 }

  for await (const part of result.fullStream) {
    switch (part.type) {
      case 'text-delta':
        text += part.text
        handlers.onText?.(part.text)
        break
      case 'reasoning-delta':
        reasoning += part.text
        handlers.onReasoning?.(part.text)
        break
      case 'tool-call': {
        const call: FangToolCall = {
          id: part.toolCallId,
          name: part.toolName,
          input: part.input,
        }
        toolCalls.push(call)
        handlers.onToolCall?.(call)
        break
      }
      case 'finish':
        finishReason = part.finishReason
        usage = mapUsage(part.totalUsage)
        break
      case 'error':
        throw part.error instanceof Error
          ? part.error
          : new Error(String(part.error))
    }
  }

  return {
    text,
    reasoning,
    toolCalls,
    usage,
    finishReason,
    stopReason: mapFinishReason(finishReason),
  }
}
