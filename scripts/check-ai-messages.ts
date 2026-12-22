#!/usr/bin/env bun
/**
 * Self-checks for AI SDK message conversion and provider error formatting
 * (this checkout has no test framework; scripts/check-*.ts fill that role).
 *
 * The transcript stores one assistant message per content block. Strict
 * OpenAI-compatible providers (SiliconFlow/DeepSeek, ...) reject consecutive
 * assistant messages, so toModelMessages must merge adjacent same-role
 * messages before sending history. Provider failures should also surface
 * the API's own explanation instead of a bare "Bad Request".
 *
 * Run: bun scripts/check-ai-messages.ts
 */
import { APICallError } from '@ai-sdk/provider'
import { toModelMessages, type InternalMessage } from '../src/services/ai/convert.js'
import { describeAIError, toProviderError } from '../src/services/ai/errors.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const envelope = (
  role: 'user' | 'assistant',
  content: Extract<InternalMessage['message'], object>['content'],
): InternalMessage => ({ type: role, message: { role, content } })

// --- a split assistant turn collapses into one message ----------------------
{
  const splitTurn: InternalMessage[] = [
    envelope('user', [{ type: 'text', text: 'lets work on fang' }]),
    envelope('assistant', [{ type: 'thinking', thinking: 'plan first' }]),
    envelope('assistant', [
      { type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'ls' } },
    ]),
    envelope('assistant', [
      { type: 'tool_use', id: 'call_2', name: 'Read', input: { file_path: 'a.ts' } },
    ]),
    envelope('user', [
      { type: 'tool_result', tool_use_id: 'call_1', content: 'one' },
      { type: 'tool_result', tool_use_id: 'call_2', content: [{ type: 'text', text: 'two' }] },
    ]),
  ]
  const messages = toModelMessages(splitTurn)
  check(
    'consecutive assistant blocks merge into one assistant message',
    messages.map(m => m.role).join(',') === 'user,assistant,tool',
    messages.map(m => m.role).join(','),
  )
  const assistant = messages[1]
  const parts = assistant?.role === 'assistant' && Array.isArray(assistant.content)
    ? assistant.content
    : []
  check(
    'merged assistant keeps reasoning and both tool calls in order',
    parts.map(p => p.type).join(',') === 'reasoning,tool-call,tool-call',
    parts.map(p => p.type).join(','),
  )
  check(
    'merged tool calls keep their ids',
    parts
      .filter(p => p.type === 'tool-call')
      .map(p => (p as { toolCallId: string }).toolCallId)
      .join(',') === 'call_1,call_2',
  )

  const toolMessage = messages[2]
  const results = toolMessage?.role === 'tool' ? toolMessage.content : []
  check(
    'consecutive tool results group into one tool message',
    results.length === 2,
    `results=${results.length}`,
  )
  check(
    'tool results carry the tool name from their tool call',
    results
      .map(r => (r.type === 'tool-result' ? r.toolName : ''))
      .join(',') === 'Bash,Read',
  )
  check(
    'array tool result content is joined',
    results[1]?.type === 'tool-result' &&
      results[1].output.type === 'text' &&
      results[1].output.value === 'two',
  )
}

// --- ordering and grouping edge cases --------------------------------------
{
  const skipped = { type: 'system', content: 'skip me' } as InternalMessage
  const messages = toModelMessages([
    envelope('user', [{ type: 'text', text: 'first' }]),
    envelope('user', [{ type: 'text', text: 'second' }]),
    envelope('assistant', [{ type: 'tool_use', id: 't1', name: 'Grep', input: {} }]),
    envelope('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'hit' }]),
    envelope('user', [{ type: 'tool_result', tool_use_id: 'missing', content: 'late' }]),
    envelope('assistant', [{ type: 'text', text: 'answer' }]),
    skipped,
  ])
  check(
    'message roles collapse to one message per role turn',
    messages.map(m => m.role).join(',') === 'user,assistant,tool,assistant',
    messages.map(m => m.role).join(','),
  )
  const mergedUser = messages[0]
  check(
    'consecutive user texts merge into one user message',
    mergedUser?.role === 'user' &&
      Array.isArray(mergedUser.content) &&
      mergedUser.content.map(p => (p.type === 'text' ? p.text : '')).join('|') === 'first|second',
  )
  const mergedTools = messages[2]
  const toolResults =
    mergedTools?.role === 'tool'
      ? mergedTools.content.filter(r => r.type === 'tool-result')
      : []
  check(
    'separate tool result turns merge and unknown names stay empty',
    toolResults.length === 2 && toolResults[1]?.toolName === '',
  )
  const bare = toModelMessages([{ role: 'assistant', content: 'bare string' }])
  check(
    'bare string assistant content is accepted',
    bare.length === 1 &&
      bare[0]?.role === 'assistant' &&
      Array.isArray(bare[0].content) &&
      bare[0].content[0]?.type === 'text' &&
      bare[0].content[0].text === 'bare string',
  )
}

// --- internal user text with a tool result keeps tool results first --------
{
  const messages = toModelMessages([
    envelope('assistant', [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }]),
    envelope('user', [
      { type: 'text', text: 'reminder' },
      { type: 'tool_result', tool_use_id: 'x', content: 'done' },
    ]),
  ])
  check(
    'tool results precede the user text in the same turn',
    messages.map(m => m.role).join(',') === 'assistant,tool,user',
    messages.map(m => m.role).join(','),
  )
}

{
  const messages = toModelMessages([
    envelope('assistant', [{ type: 'thinking', thinking: '' }]),
    envelope('user', [{ type: 'tool_result', tool_use_id: 'nope', content: 'orphan' }]),
  ])
  check(
    'empty assistant content does not emit an assistant message',
    messages.map(m => m.role).join(',') === 'tool',
    messages.map(m => m.role).join(','),
  )
}

// --- provider error formatting -----------------------------------------------
{
  const original = new APICallError({
    message: 'Bad Request',
    url: 'https://api.siliconflow.com/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    responseBody: JSON.stringify({
      code: 20015,
      message: 'The model could not process this request. (request id: abc)',
      data: null,
    }),
  })
  const text = describeAIError(original)
  check(
    '400 errors include the status, provider message, and a remediation hint',
    text.includes('HTTP 400') &&
      text.includes('The model could not process this request.') &&
      text.includes('code 20015') &&
      text.includes('check the model id'),
    text,
  )
  const wrapped = toProviderError(original)
  check(
    'toProviderError returns an error with the readable message',
    wrapped.message === text && wrapped !== original && (wrapped as Error & { cause?: unknown }).cause === original,
  )
  check('the original APICallError message is not mutated', original.message === 'Bad Request')
}

{
  const original = new APICallError({
    message: 'Unauthorized',
    url: 'https://api.example.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 401,
    responseBody: JSON.stringify({ error: { message: 'Invalid API key', code: 'invalid_api_key' } }),
  })
  const text = describeAIError(original)
  check(
    'nested OpenAI-style errors are read with an auth hint',
    text.includes('Invalid API key') &&
      text.includes('invalid_api_key') &&
      text.includes('check the provider API key'),
    text,
  )
}

{
  const original = new APICallError({
    message: 'Bad Gateway',
    url: 'https://api.example.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 502,
    responseBody: '<html><body><h1>502 Bad Gateway</h1></body></html>',
  })
  const text = describeAIError(original)
  check(
    'HTML error pages are reduced to text with a retry hint',
    text.includes('502 Bad Gateway') &&
      !text.includes('<') &&
      text.includes('try again shortly'),
    text,
  )
}

{
  const original = new APICallError({
    message: 'Bad Request',
    url: 'https://api.example.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    responseBody: '',
  })
  const text = describeAIError(original)
  check(
    'errors without a body still name the HTTP status',
    text.startsWith('Provider request failed (HTTP 400): Bad Request — the provider rejected the request'),
    text,
  )
}

{
  const network = new APICallError({
    message: 'Unable to connect. Is the computer able to access the url?',
    url: 'https://api.example.test/v1/chat/completions',
    requestBodyValues: {},
    isRetryable: true,
    cause: Object.assign(new Error('unreachable'), { code: 'EHOSTUNREACH' }),
  })
  const retryError = Object.assign(
    new Error('Failed after 3 attempts. Last error: Unable to connect.'),
    { name: 'AI_RetryError', errors: [network, network, network], lastError: network },
  )
  const text = describeAIError(retryError)
  check(
    'retry failures explain the last error and attempt count',
    text.includes('Unable to connect') && text.includes('after 3 attempts'),
    text,
  )
}

{
  const plain = new Error('plain failure')
  check('a plain error is described unchanged', describeAIError(plain) === 'plain failure')
  check('toProviderError returns an unchanged error as-is', toProviderError(plain) === plain)
  const abort = new DOMException('aborted', 'AbortError')
  check('AbortError is never wrapped', toProviderError(abort) === abort)
  const responseAborted = Object.assign(new Error('response aborted'), {
    name: 'ResponseAborted',
  })
  check(
    'ResponseAborted is never wrapped',
    toProviderError(responseAborted) === responseAborted,
  )
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
