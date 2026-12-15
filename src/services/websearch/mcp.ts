/**
 * Minimal MCP-over-HTTP JSON-RPC client used by web search providers.
 *
 * Providers such as Exa, Parallel, Firecrawl and TinyFish expose their search
 * as an MCP `tools/call` endpoint. Responses may be plain JSON or an SSE
 * stream, and servers can send notifications before the actual result, so the
 * parser looks for the message that has an id and no method.
 */

import { fetchText, type WebSearchFetchOptions } from './http.js'

export type McpToolResult = {
  content?: Array<{ type?: string; text?: string }>
  structuredContent?: unknown
  isError?: boolean
}

type JsonRpcMessage = {
  id?: unknown
  method?: unknown
  result?: unknown
  error?: { message?: unknown }
}

function parseMessage(payload: string): JsonRpcMessage | undefined {
  try {
    const value: unknown = JSON.parse(payload)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return undefined
    }
    return value as JsonRpcMessage
  } catch {
    return undefined
  }
}

/** Find the JSON-RPC response in a JSON or SSE body. */
export function extractJsonRpcResult(
  body: string,
): JsonRpcMessage | undefined {
  const messages: JsonRpcMessage[] = []
  const trimmed = body.trim()
  if (trimmed.startsWith('{')) {
    const whole = parseMessage(trimmed)
    if (whole) messages.push(whole)
  }
  for (const line of body.split(/\r?\n/)) {
    const match = /^data:\s?(.*)$/.exec(line)
    if (!match?.[1]) continue
    const message = parseMessage(match[1])
    if (message) messages.push(message)
  }
  return messages.find(
    message => message.id !== undefined && message.method === undefined,
  )
}

/** Concatenate the text blocks of an MCP tool result. */
export function mcpTextContent(result: McpToolResult): string | undefined {
  const text = result.content
    ?.filter(
      (item): item is { type?: string; text: string } =>
        typeof item.text === 'string',
    )
    .map(item => item.text)
    .join('\n')
  return text && text.length > 0 ? text : undefined
}

async function postMcp(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
  options: WebSearchFetchOptions,
): Promise<{ message?: JsonRpcMessage; headers: Headers }> {
  const { text, headers: responseHeaders } = await fetchText(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify(payload),
    },
    options,
  )
  return { message: extractJsonRpcResult(text), headers: responseHeaders }
}

export type McpCallOptions = {
  url: string
  tool: string
  args: Record<string, unknown>
  headers?: Record<string, string>
} & WebSearchFetchOptions

/** Call one MCP tool and return its (successful) result. */
export async function callMcpTool(
  options: McpCallOptions,
): Promise<McpToolResult> {
  const { message } = await postMcp(
    options.url,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: options.tool, arguments: options.args },
    },
    options.headers ?? {},
    {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      label: options.label ?? options.tool,
    },
  )
  if (!message) {
    throw new Error(`${options.tool} returned no response`)
  }
  if (message.error) {
    throw new Error(
      typeof message.error.message === 'string'
        ? message.error.message
        : `${options.tool} request failed`,
    )
  }
  const result = message.result as McpToolResult | undefined
  if (!result) {
    throw new Error(`${options.tool} returned no result`)
  }
  // MCP servers report tool failures as a 200 response with isError.
  if (result.isError) {
    throw new Error(mcpTextContent(result) ?? `${options.tool} returned an error`)
  }
  return result
}

/**
 * Initialize an MCP session (initialize + initialized notification) and
 * return the Mcp-Session-Id header some servers require on later calls.
 */
export async function initializeMcpSession(
  options: {
    url: string
    headers?: Record<string, string>
  } & WebSearchFetchOptions,
): Promise<string> {
  const { message, headers } = await postMcp(
    options.url,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fang', version: '1.0' },
      },
    },
    options.headers ?? {},
    {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      label: 'MCP initialize',
    },
  )
  if (!message) {
    throw new Error('MCP initialize returned no response')
  }
  const session = headers.get('mcp-session-id')
  if (!session) {
    throw new Error('MCP initialize did not return an Mcp-Session-Id header')
  }
  await postMcp(
    options.url,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { ...(options.headers ?? {}), 'Mcp-Session-Id': session },
    {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      label: 'MCP initialized notification',
    },
  )
  return session
}
