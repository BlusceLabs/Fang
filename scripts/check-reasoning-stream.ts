#!/usr/bin/env bun
/**
 * Self-checks for the AI SDK stream parts feeding the live view (this
 * checkout has no test framework; scripts/check-*.ts fill that role).
 *
 * streamAssistant forwards raw AI SDK parts as stream_event messages. These
 * checks make sure reasoning deltas reach the streaming-thinking state and
 * text deltas reach the streaming text, instead of only the spinner mode.
 *
 * Run: bun scripts/check-reasoning-stream.ts
 */
import { handleMessageFromStream, type StreamingThinking } from '../src/utils/messages.js'
import {
  beginRequest,
  getRequestInputTokens,
  hasExactInputTokens,
  recordRequestUsage,
} from '../src/utils/requestMetrics.js'
import type { SpinnerMode } from '../src/components/Spinner/types.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

type StreamInput = Parameters<typeof handleMessageFromStream>[0]
const part = (event: Record<string, unknown>): StreamInput =>
  ({ type: 'stream_event', event }) as unknown as StreamInput
const assistant = (content: Array<Record<string, unknown>>): StreamInput =>
  ({ type: 'assistant', message: { content } }) as unknown as StreamInput

let mode: SpinnerMode = 'responding'
let thinking: StreamingThinking | null = null
let text: string | null = null
let length = ''

const feed = (message: StreamInput): void =>
  handleMessageFromStream(
    message,
    () => {},
    delta => {
      length += delta
    },
    next => {
      mode = next
    },
    () => {},
    undefined,
    update => {
      thinking = update(thinking)
    },
    undefined,
    update => {
      text = update(text)
    },
  )

feed(part({ type: 'reasoning-start', id: 'r1' }))
check('reasoning-start enters thinking mode', mode === 'thinking')
check('reasoning-start opens an empty streaming block', thinking?.thinking === '' && thinking?.isStreaming === true)

feed(part({ type: 'reasoning-delta', id: 'r1', text: 'step one, ' }))
feed(part({ type: 'reasoning-delta', id: 'r1', text: 'step two' }))
check(
  'reasoning deltas accumulate',
  thinking?.thinking === 'step one, step two' && thinking?.isStreaming === true,
  thinking?.thinking,
)
check('reasoning deltas count toward the response length', length === 'step one, step two', length)

feed(part({ type: 'reasoning-end', id: 'r1' }))
check('reasoning-end stops streaming but keeps the block', thinking?.thinking === 'step one, step two' && thinking?.isStreaming === false && thinking?.streamingEndedAt !== undefined)

feed(part({ type: 'text-start', id: 't1' }))
check('text-start returns to responding mode', mode === 'responding')

feed(part({ type: 'text-delta', id: 't1', text: 'hello' }))
feed(part({ type: 'text-delta', id: 't1', text: ' world' }))
check('text deltas reach the live text', text === 'hello world', String(text))

feed(part({ type: 'tool-input-start', id: 'call1', toolName: 'Read' }))
check('tool input switches the spinner mode', mode === 'tool-input')

feed(assistant([{ type: 'thinking', thinking: 'step one, step two' }]))
check(
  'the completed thinking block replaces the streaming one',
  thinking?.thinking === 'step one, step two' && thinking?.isStreaming === false,
)
check('a completed assistant message clears the live text', text === null)

beginRequest(1234)
check(
  'a request start records an estimate',
  getRequestInputTokens() === 1234 && !hasExactInputTokens(),
)
recordRequestUsage(undefined)
check(
  'missing usage keeps the estimate',
  getRequestInputTokens() === 1234 && !hasExactInputTokens(),
)
recordRequestUsage(1500)
check(
  'reported usage replaces the estimate',
  getRequestInputTokens() === 1500 && hasExactInputTokens(),
)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
