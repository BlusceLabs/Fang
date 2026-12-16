/**
 * Plugin-scoped MCP server names, `plugin:<plugin>:<server>`.
 *
 * Same key shape as a gateway session key (`agent:<profile>:...`): a
 * validated prefix, a namespace segment, then a remainder that may itself
 * contain ':'. Centralized so every consumer splits the name the same way.
 */

/** Namespace used when the key's namespace segment is empty. */
export const DEFAULT_PLUGIN_NAMESPACE = 'main'

/** Normalize a plugin namespace segment; an empty segment means the default. */
export function normalizePluginNamespace(
  namespace: string | null | undefined,
): string {
  return namespace || DEFAULT_PLUGIN_NAMESPACE
}

export type PluginServerName = {
  pluginName: string
  serverName: string
}

/**
 * Parse `plugin:<plugin>:<server>`.
 *
 * Returns null when the key is empty or carries a different prefix. The
 * server segment keeps any further ':' it contains.
 */
export function parsePluginServerName(
  key: string | null | undefined,
): PluginServerName | null {
  if (!key) {
    return null
  }
  const parts = String(key).split(':')
  if (parts.length < 2 || parts[0] !== 'plugin') {
    return null
  }
  return {
    pluginName: normalizePluginNamespace(parts[1]),
    serverName: parts.slice(2).join(':'),
  }
}
