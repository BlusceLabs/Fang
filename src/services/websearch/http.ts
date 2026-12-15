/**
 * Small fetch helpers for web search providers: a request timeout that
 * composes with the caller's abort signal, and a bounded body read.
 */

import { createCombinedAbortSignal } from '../../utils/combinedAbortSignal.js'
import { readBoundedResponseBody } from '../../utils/responseBody.js'

export const WEB_SEARCH_TIMEOUT_MS = 25_000
export const MAX_WEB_SEARCH_RESPONSE_BYTES = 256 * 1024

export type WebSearchFetchOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  maximumBytes?: number
  label?: string
}

export async function fetchText(
  url: string,
  init: RequestInit,
  options: WebSearchFetchOptions = {},
): Promise<{ text: string; headers: Headers; status: number }> {
  const label = options.label ?? 'Web search request'
  const { signal, cleanup } = createCombinedAbortSignal(options.signal, {
    timeoutMs: options.timeoutMs ?? WEB_SEARCH_TIMEOUT_MS,
  })
  try {
    const response = await fetch(url, { ...init, signal })
    if (!response.ok) {
      throw new Error(
        `${label} failed with HTTP ${response.status}${
          response.statusText ? ` ${response.statusText}` : ''
        }`,
      )
    }
    const body = await readBoundedResponseBody(
      response,
      options.maximumBytes ?? MAX_WEB_SEARCH_RESPONSE_BYTES,
      label,
    )
    return {
      text: body.toString('utf8'),
      headers: response.headers,
      status: response.status,
    }
  } finally {
    cleanup()
  }
}

export async function fetchJson<T>(
  url: string,
  init: RequestInit,
  options: WebSearchFetchOptions = {},
): Promise<T> {
  const { text } = await fetchText(url, init, options)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`${options.label ?? 'Web search request'} returned invalid JSON`)
  }
}
