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
import { retryingFetch } from '../src/services/ai/provider.js'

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

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
