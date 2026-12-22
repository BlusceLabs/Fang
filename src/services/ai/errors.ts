/**
 * Error normalization for the AI SDK layer.
 *
 * Provider failures arrive as APICallErrors whose message is often just the
 * HTTP status text ("Bad Request"), with the actionable text inside
 * `responseBody` or `data`. After retries are exhausted the AI SDK wraps the
 * last failure in a RetryError. Both are turned into one readable message so
 * the UI and transcripts explain what actually went wrong.
 */

import { APICallError } from '@ai-sdk/provider'
import { redactLogText } from '../../utils/logRedaction.js'

const MAX_DETAIL_LENGTH = 400
const MAX_UNWRAP_DEPTH = 5

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined
}

function textField(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function messageFromRecord(record: JsonRecord | undefined): string | undefined {
  if (!record) return undefined
  const nested = asRecord(record.error)
  return (
    textField(nested?.message) ??
    textField(record.message) ??
    textField(record.detail) ??
    textField(record.msg) ??
    textField(record.error)
  )
}

function codeFromRecord(record: JsonRecord | undefined): string | undefined {
  if (!record) return undefined
  const nested = asRecord(record.error)
  return textField(nested?.code) ?? textField(record.code)
}

function truncate(text: string): string {
  return text.length > MAX_DETAIL_LENGTH
    ? `${text.slice(0, MAX_DETAIL_LENGTH)}…`
    : text
}

function providerDetail(error: APICallError): {
  message?: string
  code?: string
} {
  const records: JsonRecord[] = []
  const data = asRecord(error.data)
  if (data) records.push(data)

  const body = error.responseBody
  if (typeof body === 'string' && body.trim() !== '') {
    try {
      const parsed = asRecord(JSON.parse(body))
      if (parsed) records.push(parsed)
    } catch {
      // Non-JSON bodies (HTML error pages, plain text) are handled below.
    }
  }

  let message: string | undefined
  let code: string | undefined
  for (const record of records) {
    message ??= messageFromRecord(record)
    code ??= codeFromRecord(record)
  }

  if (!message && typeof body === 'string') {
    const text = body.includes('<') ? body.replace(/<[^>]*>/g, ' ') : body
    const compact = text.replace(/\s+/g, ' ').trim()
    if (compact !== '') message = compact
  }

  return {
    ...(message ? { message: truncate(message) } : {}),
    ...(code ? { code } : {}),
  }
}

function unwrapRetryError(error: unknown): {
  error: unknown
  attempts?: number
} {
  let current = error
  let attempts: number | undefined
  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    if (!(current instanceof Error)) break
    const candidate = current as Error & {
      lastError?: unknown
      errors?: unknown[]
    }
    if (candidate.name !== 'AI_RetryError' || candidate.lastError === undefined) {
      break
    }
    if (Array.isArray(candidate.errors)) attempts = candidate.errors.length
    current = candidate.lastError
  }
  return { error: current, ...(attempts !== undefined ? { attempts } : {}) }
}

// Same names the AI SDK treats as aborts: never wrap these, the UI handles
// cancellation/timeouts separately and a wrapped error loses its identity.
const ABORT_ERROR_NAMES = new Set([
  'AbortError',
  'ResponseAborted',
  'TimeoutError',
  'APIUserAbortError',
])

function isAbortLike(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const name = (error as { name?: unknown }).name
  return typeof name === 'string' && ABORT_ERROR_NAMES.has(name)
}

function remediationForStatus(statusCode: number | undefined): string | undefined {
  if (statusCode === 400 || statusCode === 422) {
    return 'the provider rejected the request; check the model id, tool schemas, and context size'
  }
  if (statusCode === 401 || statusCode === 403) {
    return 'check the provider API key and permissions'
  }
  if (statusCode === 404) {
    return 'check the provider base URL and model id'
  }
  if (statusCode === 408) {
    return 'the provider timed out; try again'
  }
  if (statusCode === 429) {
    return 'rate limited; wait and try again'
  }
  if (statusCode !== undefined && statusCode >= 500) {
    return 'provider-side failure; try again shortly'
  }
  return undefined
}

/** One-line explanation of a provider/network failure, ready for the UI. */
export function describeAIError(error: unknown): string {
  const unwrapped = unwrapRetryError(error)
  const current = unwrapped.error
  let text: string

  if (APICallError.isInstance(current)) {
    const { message, code } = providerDetail(current)
    const base = message ?? current.message
    text =
      current.statusCode !== undefined
        ? `Provider request failed (HTTP ${current.statusCode}): ${base}`
        : base
    if (code && !text.includes(code)) text += ` (code ${code})`
    const remediation = remediationForStatus(current.statusCode)
    if (remediation) text += ` — ${remediation}`
  } else if (current instanceof Error) {
    text = current.message
  } else {
    text = String(current)
  }

  if (unwrapped.attempts !== undefined && unwrapped.attempts > 1) {
    text += ` (after ${unwrapped.attempts} attempts)`
  }
  return redactLogText(text)
}

/** Keep the original error when nothing was gained; never wrap aborts. */
export function toProviderError(error: unknown): Error {
  if (isAbortLike(error)) return error as Error
  const message = describeAIError(error)
  if (error instanceof Error) {
    if (error.message === message) return error
    return new Error(message, { cause: error })
  }
  return new Error(message)
}
