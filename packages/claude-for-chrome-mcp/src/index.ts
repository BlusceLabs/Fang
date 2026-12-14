/**
 * Local build of `@ant/claude-for-chrome-mcp`.
 *
 * Exposes the surface the CLI imports: `BROWSER_TOOLS` (tool name list used to
 * build `mcp__claude-in-chrome__*` names), the `ClaudeForChromeContext` /
 * `Logger` / `PermissionMode` types, and `createClaudeForChromeMcpServer`.
 *
 * The real package talks to the Claude browser extension over native
 * messaging / a bridge socket. This build keeps the server constructible so
 * the in-process MCP path starts cleanly, but tool calls fail with a
 * descriptive error instead of driving a browser.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'

// ── Tools ─────────────────────────────────────────────────────────────────

export interface BrowserToolDef {
  name: string
  description?: string
}

/**
 * Browser automation tools. Keep in sync with `ChromeToolName` in
 * `src/utils/claudeInChrome/toolRendering.tsx`.
 */
export const BROWSER_TOOLS: readonly BrowserToolDef[] = [
  { name: 'javascript_tool' },
  { name: 'read_page' },
  { name: 'find' },
  { name: 'form_input' },
  { name: 'computer' },
  { name: 'navigate' },
  { name: 'resize_window' },
  { name: 'gif_creator' },
  { name: 'upload_image' },
  { name: 'get_page_text' },
  { name: 'tabs_context_mcp' },
  { name: 'tabs_create_mcp' },
  { name: 'update_plan' },
  { name: 'read_console_messages' },
  { name: 'read_network_requests' },
  { name: 'shortcuts_list' },
  { name: 'shortcuts_execute' },
] as const

// ── Context types ────────────────────────────────────────────────────────

export interface Logger {
  silly(message: string, ...args: unknown[]): void
  debug(message: string, ...args: unknown[]): void
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

export type PermissionMode =
  | 'ask'
  | 'skip_all_permission_checks'
  | 'follow_a_plan'

export interface ClaudeForChromeBridgeConfig {
  url: string
  getUserId: () => Promise<string | undefined>
  getOAuthToken: () => Promise<string>
  devUserId?: string
}

export interface AnthropicMessagesRequest {
  model: string
  max_tokens: number
  system: string
  // `any[]` keeps the CLI's concrete message type assignable under
  // strictFunctionTypes (contravariant parameter check).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  messages: any[]
  stop_sequences?: string[]
  signal?: AbortSignal
}

export interface AnthropicMessagesResponse {
  content: Array<{ type: 'text'; text: string }>
  stop_reason: string | null
  usage?: { input_tokens: number; output_tokens: number }
}

export type TrackEventMetadata = Record<
  string,
  string | number | boolean | undefined
>

export interface ClaudeForChromeContext {
  serverName: string
  logger: Logger
  socketPath: string
  getSocketPaths: () => string[]
  clientTypeId: string
  onAuthenticationError: () => void
  onToolCallDisconnected: () => string
  onExtensionPaired: (deviceId: string, name: string) => void
  getPersistedDeviceId: () => string | undefined
  bridgeConfig?: ClaudeForChromeBridgeConfig
  initialPermissionMode?: PermissionMode
  callAnthropicMessages?: (
    req: AnthropicMessagesRequest,
  ) => Promise<AnthropicMessagesResponse>
  // `any` keeps the CLI's branded metadata type assignable.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trackEvent: (eventName: string, metadata?: any) => void
}

// ── Server factory ───────────────────────────────────────────────────────

/**
 * Create the Claude-in-Chrome MCP server. The real implementation wires
 * browser-extension tools; the local build registers a failing CallTool
 * handler so the in-process transport still connects.
 */
export function createClaudeForChromeMcpServer(
  context: ClaudeForChromeContext,
): Server {
  const server = new Server(
    { name: context.serverName, version: '0.0.0-local' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(CallToolRequestSchema, async request => {
    throw new Error(
      `[claude-for-chrome-mcp] Tool "${request.params.name}" is not available: the local build of @ant/claude-for-chrome-mcp does not include the browser-extension bridge.`,
    )
  })
  return server
}
