/**
 * Unified list items shown in the /plugin "Installed" tab, mixing plugins,
 * MCP servers, failed plugins and flagged (delisted) plugins.
 */
import type {
  ConfigScope,
  MCPServerConnection,
} from '../../services/mcp/types.js'
import type { LoadedPlugin, PluginError } from '../../types/plugin.js'
import type {
  ExtendedPluginScope,
  PersistablePluginScope,
} from '../../utils/plugins/pluginIdentifier.js'

type UnifiedInstalledBase<S extends string> = {
  id: string
  name: string
  description?: string
  scope: S
}

/** An installed (possibly enabled/disabled) plugin. */
export type UnifiedPluginItem = UnifiedInstalledBase<
  PersistablePluginScope | 'builtin'
> & {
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
export type UnifiedMcpItem = UnifiedInstalledBase<ConfigScope> & {
  type: 'mcp'
  status: 'connected' | 'disabled' | 'pending' | 'needs-auth' | 'failed'
  client: MCPServerConnection
  /** Rendered as a child of the plugin above it. */
  indented?: boolean
}

/** A plugin that failed to load entirely. */
export type UnifiedFailedPluginItem =
  UnifiedInstalledBase<PersistablePluginScope> & {
    type: 'failed-plugin'
    marketplace: string
    errorCount: number
    errors: PluginError[]
  }

/** A plugin that was removed from its marketplace but is still installed. */
export type UnifiedFlaggedPluginItem = UnifiedInstalledBase<'flagged'> & {
  type: 'flagged-plugin'
  marketplace: string
  reason: string
  text: string
  /** ISO timestamp when the plugin was flagged. */
  flaggedAt: string
}

/** Any row of the unified installed list. */
export type UnifiedInstalledItem =
  | UnifiedPluginItem
  | UnifiedMcpItem
  | UnifiedFailedPluginItem
  | UnifiedFlaggedPluginItem

/** Re-exported for consumers that need the plugin scope domain. */
export type { ExtendedPluginScope, PersistablePluginScope }
