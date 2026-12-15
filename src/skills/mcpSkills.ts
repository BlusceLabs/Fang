/**
 * MCP skills: expose `skill://` resources published by MCP servers as
 * prompt commands, so they can be invoked like any other skill.
 */
import {
  ListResourcesResultSchema,
  ReadResourceResultSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { Command } from '../commands.js'
import { normalizeNameForMCP } from '../services/mcp/normalization.js'
import type { MCPServerConnection } from '../services/mcp/types.js'
import { logForDebugging } from '../utils/debug.js'
import { memoizeWithLRU } from '../utils/memoize.js'

const MCP_SKILLS_CACHE_SIZE = 50
const SKILL_URI_PREFIX = 'skill://'

/** Extract the skill name from a skill:// resource. */
function skillNameFromUri(uri: string, fallback: string): string {
  const raw = uri.slice(SKILL_URI_PREFIX.length).replace(/\/SKILL\.md$/, '')
  return raw || fallback
}

/**
 * Fetch the skills exposed by an MCP server. Memoized per server name;
 * callers clear `.cache` when the server's resources change.
 */
export const fetchMcpSkillsForClient = memoizeWithLRU(
  async (client: MCPServerConnection): Promise<Command[]> => {
    if (client.type !== 'connected') return []
    if (!client.capabilities?.resources) return []

    try {
      const result = await client.client.request(
        { method: 'resources/list' },
        ListResourcesResultSchema,
      )
      const skillResources = (result.resources ?? []).filter(resource =>
        resource.uri.startsWith(SKILL_URI_PREFIX),
      )

      const commands: Command[] = []
      for (const resource of skillResources) {
        const skillName = skillNameFromUri(
          resource.uri,
          resource.name || 'skill',
        )
        let text: string
        try {
          const read = await client.client.request(
            {
              method: 'resources/read',
              params: { uri: resource.uri },
            },
            ReadResourceResultSchema,
          )
          text = read.contents
            .map(entry => ('text' in entry && typeof entry.text === 'string' ? entry.text : ''))
            .join('\n')
        } catch (error) {
          logForDebugging(
            `[mcp-skills] Failed to read ${resource.uri} from ${client.name}: ${error}`,
          )
          continue
        }
        if (!text.trim()) continue

        commands.push({
          type: 'prompt' as const,
          name: `mcp__${normalizeNameForMCP(client.name)}__${skillName}`,
          description: resource.description ?? '',
          hasUserSpecifiedDescription: !!resource.description,
          contentLength: text.length,
          isEnabled: () => true,
          isHidden: false,
          isMcp: true,
          progressMessage: 'running',
          userFacingName() {
            return `${client.name}:${skillName} (MCP skill)`
          },
          source: 'mcp',
          async getPromptForCommand() {
            return [{ type: 'text', text }]
          },
        })
      }
      return commands
    } catch (error) {
      logForDebugging(
        `[mcp-skills] Failed to fetch skills for ${client.name}: ${error}`,
      )
      return []
    }
  },
  (client: MCPServerConnection) => client.name,
  MCP_SKILLS_CACHE_SIZE,
)
