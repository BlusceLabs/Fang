/**
 * View-model types for the /mcp settings UI.
 */
import type {
  ConfigScope,
  MCPServerConnection,
  McpClaudeAIProxyServerConfig,
  McpHTTPServerConfig,
  McpSSEServerConfig,
  McpStdioServerConfig,
} from '../../services/mcp/types.js'

type BaseServerInfo = {
  name: string
  client: MCPServerConnection
  scope: ConfigScope
}

/** A stdio MCP server shown in the settings UI. */
export type StdioServerInfo = BaseServerInfo & {
  transport: 'stdio'
  config: McpStdioServerConfig
}

/** An SSE MCP server shown in the settings UI. */
export type SSEServerInfo = BaseServerInfo & {
  transport: 'sse'
  isAuthenticated: boolean | undefined
  config: McpSSEServerConfig
}

/** An HTTP MCP server shown in the settings UI. */
export type HTTPServerInfo = BaseServerInfo & {
  transport: 'http'
  isAuthenticated: boolean | undefined
  config: McpHTTPServerConfig
}

/** A Claude.ai proxy MCP server shown in the settings UI. */
export type ClaudeAIServerInfo = BaseServerInfo & {
  transport: 'claudeai-proxy'
  isAuthenticated: boolean
  config: McpClaudeAIProxyServerConfig
}

/** Any MCP server entry shown in the settings UI. */
export type ServerInfo =
  | StdioServerInfo
  | SSEServerInfo
  | HTTPServerInfo
  | ClaudeAIServerInfo

/** An MCP server declared inline by an agent definition. */
export type AgentMcpServerInfo = {
  name: string
  /** Agent types that declare this server. */
  sourceAgents: string[]
  transport: 'stdio' | 'sse' | 'http' | 'ws'
  command?: string
  url?: string
  needsAuth: boolean
  isAuthenticated?: boolean
}

/** Navigation state of the /mcp settings dialog. */
export type MCPViewState =
  | { type: 'list'; defaultTab?: string }
  | { type: 'server-menu'; server: ServerInfo }
  | { type: 'server-tools'; server: ServerInfo }
  | { type: 'server-tool-detail'; server: ServerInfo; toolIndex: number }
  | { type: 'agent-server-menu'; agentServer: AgentMcpServerInfo }
