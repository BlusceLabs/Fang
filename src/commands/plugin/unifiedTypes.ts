/**
 * Unified list items shown in the /plugin "Installed" tab, mixing plugins,
 * MCP servers, failed plugins and flagged (delisted) plugins.
 */
import type { MCPServerConnection } from '../../services/mcp/types.js'
import type { LoadedPlugin, PluginError } from '../../types/plugin.js'

/** Scope shown for an installed plugin or MCP server. */
export type UnifiedInstalledScope =
  | 'user'
  | 'project'
  | 'local'
  | 'managed'
  | 'builtin'
  | 'flagged'
  | 'enterprise'
  | 'dynamic'
  | 'claudeai'

type UnifiedInstalledBase = {
  id: string
  name: string
  description?: string
  scope: UnifiedInstalledScope
}

/** An installed (possibly enabled/disabled) plugin. */
export type UnifiedPluginItem = UnifiedInstalledBase & {
  type: 'plugin'
  marketplace: string
  isEnabled: boolean
  errorCount: number
  errors: PluginError[]
  plugin: LoadedPlugin
  /** Pending toggle state shown in the list. */
  pendingToggle?: 'will-enable' | 'will-disable'
  pendingEnable?: boolean
  pendingUpdate?: boolean
}

/** An MCP server, either standalone or a child of a plugin. */
export type UnifiedMcpItem = UnifiedInstalledBase & {
  type: 'mcp'
  status: 'connected' | 'disabled' | 'pending' | 'needs-auth' | 'failed'
  client: MCPServerConnection
  /** Rendered as a child of the plugin above it. */
  indented?: boolean
}

/** A plugin that failed to load entirely. */
export type UnifiedFailedPluginItem = UnifiedInstalledBase & {
  type: 'failed-plugin'
  marketplace: string
  errorCount: number
  errors: PluginError[]
}

/** A plugin that was removed from its marketplace but is still installed. */
export type UnifiedFlaggedPluginItem = UnifiedInstalledBase & {
  type: 'flagged-plugin'
  marketplace: string
  scope: 'flagged'
  reason: string
  text: string
  /** Unix timestamp (ms) when the plugin was flagged. */
  flaggedAt: number
}

/** Any row of the unified installed list. */
export type UnifiedInstalledItem =
  | UnifiedPluginItem
  | UnifiedMcpItem
  | UnifiedFailedPluginItem
  | UnifiedFlaggedPluginItem
