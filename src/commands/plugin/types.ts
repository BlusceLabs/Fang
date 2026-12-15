/**
 * Shared types for the /plugin settings UI.
 */
import type { LocalJSXCommandOnDone } from '../../types/command.js'

/** Props for the top-level PluginSettings component. */
export type PluginSettingsProps = {
  onComplete: LocalJSXCommandOnDone
  /** Raw command arguments, e.g. "manage" or "install foo@bar". */
  args?: string
  /** Show the banner pointing MCP users at /mcp. */
  showMcpRedirectMessage?: boolean
}

type ViewStateBase = {
  targetMarketplace?: string
  targetPlugin?: string
}

/** Which screen the plugin settings should show. */
export type ViewState = ViewStateBase &
  (
    | { type: 'help' }
    | { type: 'menu' }
    | { type: 'validate'; path?: string }
    | {
        type: 'browse-marketplace'
        targetMarketplace?: string
        targetPlugin?: string
      }
    | { type: 'discover-plugins'; targetPlugin?: string }
    | {
        type: 'manage-plugins'
        targetPlugin?: string
        targetMarketplace?: string
        action?: 'uninstall' | 'enable' | 'disable'
      }
    | { type: 'marketplace-list' }
    | { type: 'marketplace-menu' }
    | { type: 'add-marketplace'; initialValue?: string }
    | {
        type: 'manage-marketplaces'
        targetMarketplace?: string
        action?: 'remove' | 'update'
      }
  )
