#!/usr/bin/env bun
/**
 * Self-checks for retryable network errors in the AI SDK provider fetch
 * (this checkout has no test framework; scripts/check-*.ts fill that role).
 *
 * Bun's fetch can surface connection failures (EHOSTUNREACH behind a flaky
 * proxy, ECONNRESET, ...) as plain Errors the AI SDK does not classify as
 * retryable. retryingFetch re-wraps those as retryable APICallErrors so the
 * SDK's built-in backoff retries them instead of failing the turn.
 *
 * Run: bun scripts/check-provider-retry.ts
 */
import { APICallError } from '@ai-sdk/provider'
import { streamText } from 'ai'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { clearModelsCatalogCache } from '../src/services/ai/modelsDev.js'
import { clampOutputTokens, getLanguageModel, retryingFetch } from '../src/services/ai/provider.js'
import { streamAssistant } from '../src/services/ai/streaming.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const originalFetch = globalThis.fetch
const realFetch = originalFetch

function stubFetch(impl: () => Promise<Response>): void {
  globalThis.fetch = (async () => impl()) as unknown as typeof fetch
}

async function catchError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return undefined
  } catch (error) {
    return error
  }
}

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code })
}

// --- success passes through -------------------------------------------------
stubFetch(async () => new Response('ok', { status: 200 }))
const okResponse = await retryingFetch('https://api.example.test/v1')
check('a successful response is returned unchanged', okResponse.status === 200)

// --- retryable network codes are wrapped ------------------------------------
for (const code of [
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ConnectionRefused',
  'UND_ERR_CONNECT_TIMEOUT',
]) {
  const original = codedError(`Unable to connect (${code})`, code)
  stubFetch(async () => {
    throw original
  })
  const error = await catchError(() => retryingFetch('https://api.example.test/v1'))
  check(
    `${code} becomes a retryable APICallError`,
    APICallError.isInstance(error) && error.isRetryable === true,
    error instanceof Error ? error.message : String(error),
  )
  check(
    `${code} keeps the original error as the cause`,
    APICallError.isInstance(error) && error.cause === original,
  )
  check(
    `${code} keeps the request URL`,
    APICallError.isInstance(error) && error.url === 'https://api.example.test/v1',
  )
}

// --- nested cause chains are inspected --------------------------------------
{
  const inner = codedError('socket closed', 'ECONNRESET')
  const outer = new Error('fetch failed', { cause: inner })
  stubFetch(async () => {
    throw outer
  })
  const error = await catchError(() => retryingFetch('https://api.example.test/v1'))
  check(
    'a retryable code nested in cause is wrapped',
    APICallError.isInstance(error) && error.isRetryable === true,
  )
}

// --- URL and Request inputs keep their URL ----------------------------------
{
  stubFetch(async () => {
    throw codedError('host unreachable', 'EHOSTUNREACH')
  })
  const error = await catchError(() =>
    retryingFetch(new URL('https://api.example.test/from-url')),
  )
  check(
    'a URL input is recorded on the error',
    APICallError.isInstance(error) && error.url === 'https://api.example.test/from-url',
  )
}
{
  stubFetch(async () => {
    throw codedError('host unreachable', 'EHOSTUNREACH')
  })
  const request = new Request('https://api.example.test/from-request')
  const error = await catchError(() => retryingFetch(request))
  check(
    'a Request input is recorded on the error',
    APICallError.isInstance(error) && error.url === 'https://api.example.test/from-request',
  )
}

// --- non-retryable errors pass through untouched ----------------------------
{
  const original = codedError('nope', 'ENOTFOUND')
  stubFetch(async () => {
    throw original
  })
  const error = await catchError(() => retryingFetch('https://api.example.test/v1'))
  check('a non-retryable network code is rethrown untouched', error === original)
}
{
  const original = new Error('bad request')
  stubFetch(async () => {
    throw original
  })
  const error = await catchError(() => retryingFetch('https://api.example.test/v1'))
  check('an unclassified error is rethrown untouched', error === original)
}
{
  const original = new DOMException('aborted', 'AbortError')
  stubFetch(async () => {
    throw original
  })
  const error = await catchError(() => retryingFetch('https://api.example.test/v1'))
  check('an AbortError is rethrown untouched', error === original)
}

globalThis.fetch = realFetch

// --- the openai-compatible provider uses the retrying fetch ------------------
const sandbox = await mkdtemp(join(tmpdir(), 'fang-provider-retry-'))
const savedEnv: Record<string, string | undefined> = {}
for (const key of [
  'HOME',
  'USERPROFILE',
  'FANG_CONFIG_DIR',
  'FANG_PROVIDER',
  'FANG_MODEL',
  'FANG_API_KEY',
  'FANG_BASE_URL',
  'FANG_DISCOVERY',
  'FANG_DISCOVERY_PATH',
]) {
  savedEnv[key] = process.env[key]
}
try {
  process.env.HOME = sandbox
  process.env.USERPROFILE = sandbox
  process.env.FANG_CONFIG_DIR = sandbox
  process.env.FANG_PROVIDER = 'acme'
  process.env.FANG_MODEL = 'acme-chat'
  process.env.FANG_API_KEY = 'test-key'
  delete process.env.FANG_BASE_URL
  delete process.env.FANG_DISCOVERY
  delete process.env.FANG_DISCOVERY_PATH
  clearModelsCatalogCache()

  const catalog = {
    acme: {
      id: 'acme',
      name: 'Acme',
      api: 'https://api.acme.test/v1',
      npm: '@ai-sdk/openai-compatible',
      env: ['ACME_API_KEY'],
      models: {
        'acme-chat': {
          id: 'acme-chat',
          name: 'Acme Chat',
          limit: { context: 128_000, output: 4096 },
        },
      },
    },
  }
  const sse = [
    'data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"acme-chat","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null}]}',
    '',
    'data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"acme-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
    '',
    'data: [DONE]',
    '',
  ].join('\n')

  let chatAttempts = 0
  let requestBody: Record<string, unknown> | undefined
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as { url: string }).url
    if (url === 'https://models.dev/api.json') {
      return new Response(JSON.stringify(catalog), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url === 'https://api.acme.test/v1/chat/completions') {
      chatAttempts++
      if (chatAttempts === 1) {
        throw codedError('Unable to connect. Is the computer able to access the url?', 'EHOSTUNREACH')
      }
      requestBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(sse, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch

  const model = await getLanguageModel()
  let text = ''
  let errorPart: unknown
  let finishUsage: { inputTokens?: number; outputTokens?: number } | undefined
  for await (const part of streamText({ model, prompt: 'hi' }).fullStream) {
    if (part.type === 'text-delta') text += part.text
    if (part.type === 'finish') finishUsage = part.totalUsage
    if (part.type === 'error') errorPart = part.error
  }
  check(
    'openai-compatible retries a transient network error',
    chatAttempts === 2 && errorPart === undefined,
    `attempts=${chatAttempts} error=${errorPart instanceof Error ? errorPart.message : String(errorPart)}`,
  )
  check('the retried stream returns the reply', text === 'hello', JSON.stringify(text))
  check(
    'openai-compatible requests ask for stream usage',
    JSON.stringify(requestBody?.stream_options) === JSON.stringify({ include_usage: true }),
    JSON.stringify(requestBody?.stream_options),
  )
  check(
    'finish usage carries token counts',
    finishUsage?.inputTokens === 5 && finishUsage?.outputTokens === 2,
    JSON.stringify(finishUsage),
  )

  // --- the streaming assistant path: clamping, history merge, final metadata --
  const clamped = await clampOutputTokens(32000)
  check('output budget clamps to the catalog limit', clamped === 4096, String(clamped))

  const streamed: Array<{
    message: {
      content: Array<{ type: string; text?: string }>
      usage: { input_tokens: number; output_tokens: number }
      stop_reason: string | null
    }
  }> = []
  for await (const item of streamAssistant({
    messages: [
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'list files' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan' }] } },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'ls' } }],
        },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'a.txt' }],
        },
      },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Bad Request' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'retrying' }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'reply' }] } },
    ],
    system: 'be helpful',
    tools: [
      {
        name: 'Bash',
        description: 'Run a command',
        inputJSONSchema: { type: 'object', properties: { command: { type: 'string' } } },
      },
    ],
    model: 'acme-chat',
    signal: new AbortController().signal,
    maxOutputTokens: 32000,
  })) {
    if (item.type === 'assistant') streamed.push(item)
  }

  const sent = (requestBody?.messages ?? []) as Array<{
    role: string
    tool_call_id?: string
    reasoning_content?: string
    tool_calls?: unknown[]
  }>
  check(
    'streamAssistant sends the clamped output budget',
    requestBody?.max_tokens === 4096,
    String(requestBody?.max_tokens),
  )
  const sentAssistants = sent.filter(m => m.role === 'assistant')
  check(
    'streamAssistant sends no consecutive assistant messages',
    sentAssistants.length === 2 && sent.map(m => m.role).join(',') === 'system,user,assistant,tool,assistant,user',
    sent.map(m => m.role).join(','),
  )
  check(
    'the merged assistant message keeps reasoning and the tool call',
    sentAssistants[0]?.reasoning_content === 'plan' &&
      (sentAssistants[0]?.tool_calls?.length ?? 0) === 1,
    JSON.stringify(sentAssistants[0]),
  )
  check(
    'the tool result follows with the matching tool_call_id',
    sent[3]?.role === 'tool' && sent[3]?.tool_call_id === 'call_1',
    JSON.stringify(sent[3]),
  )
  check(
    'streamAssistant yields the reply text',
    streamed.length === 1 && streamed[0]?.message.content[0]?.text === 'hello',
    JSON.stringify(streamed.map(m => m.message.content)),
  )
  check(
    'streamed blocks are stamped with final usage and stop reason',
    streamed.every(
      m =>
        m.message.usage.input_tokens === 5 &&
        m.message.usage.output_tokens === 2 &&
        m.message.stop_reason === 'end_turn',
    ),
    JSON.stringify(streamed.map(m => ({ usage: m.message.usage, stop: m.message.stop_reason }))),
  )
} finally {
  globalThis.fetch = realFetch
  clearModelsCatalogCache()
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
