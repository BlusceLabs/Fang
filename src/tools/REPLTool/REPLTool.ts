import { z } from 'zod/v4'
import { buildTool } from '../../Tool.js'

/**
 * Internal-only REPL tool. The original implementation is not part of this
 * snapshot; this stub keeps the module importable and reports itself
 * disabled so it is never offered to the model.
 */
const inputSchema = z.object({
  code: z.string().optional().describe('Code to evaluate'),
})

export const REPLTool = buildTool({
  name: 'REPL',
  maxResultSizeChars: 100_000,
  inputSchema,
  async description() {
    return 'Evaluate code in a REPL (internal only).'
  },
  async prompt() {
    return 'Evaluate code in a REPL. Internal-only and disabled in this build.'
  },
  async call() {
    throw new Error('REPLTool is not available in this build.')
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
