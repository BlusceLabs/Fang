import { z } from 'zod/v4'
import { buildTool } from '../../Tool.js'

/**
 * Tungsten is an internal-only tmux panel tool. The original implementation
 * is not part of this snapshot; this stub keeps the module importable (it is
 * referenced unconditionally by `src/tools.ts`) and reports itself disabled
 * so it is never offered to the model.
 */
const inputSchema = z.object({
  command: z.string().optional().describe('Command to send to the tmux panel'),
})

export const TungstenTool = buildTool({
  name: 'Tungsten',
  maxResultSizeChars: 100_000,
  inputSchema,
  async description() {
    return 'Control a tmux session panel (internal only).'
  },
  async prompt() {
    return 'Control a tmux session panel. This tool is internal-only and disabled in this build.'
  },
  async call() {
    throw new Error('TungstenTool is not available in this build.')
  },
  isConcurrencySafe() {
    return false
  },
  isEnabled() {
    return false
  },
  isReadOnly() {
    return false
  },
  renderToolUseMessage() {
    return null
  },
  mapToolResultToToolResultBlockParam(content, toolUseID) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: String(content),
    }
  },
})

/** Clear per-session tungsten usage tracking. No-op without a tmux engine. */
export function clearSessionsWithTungstenUsage(): void {}

/** Reset initialization state. No-op without a tmux engine. */
export function resetInitializationState(): void {}
