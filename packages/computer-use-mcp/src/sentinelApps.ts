/**
 * Sentinel-app classification for permission warnings.
 *
 * Local build of `@ant/computer-use-mcp/sentinelApps`. Granted apps that can
 * do anything a shell could get an explicit warning in the approval dialog.
 */

export type SentinelCategory = 'shell' | 'filesystem' | 'system_settings'

const SENTINEL_BUNDLES: Readonly<Record<string, SentinelCategory>> = {
  'com.apple.Terminal': 'shell',
  'com.googlecode.iterm2': 'shell',
  'com.mitchellh.ghostty': 'shell',
  'dev.warp.Warp-Stable': 'shell',
  'net.kovidgoyal.kitty': 'shell',
  'com.microsoft.VSCode': 'filesystem',
  'com.apple.finder': 'filesystem',
  'com.apple.SystemSettings': 'system_settings',
  'com.apple.systempreferences': 'system_settings',
}

/**
 * Returns the sentinel category for a bundle id, or `null` for ordinary apps.
 */
export function getSentinelCategory(
  bundleId: string,
): SentinelCategory | null {
  return SENTINEL_BUNDLES[bundleId] ?? null
}
