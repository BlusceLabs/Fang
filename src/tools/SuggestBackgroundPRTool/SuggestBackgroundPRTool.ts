import { z } from 'zod/v4'
import { buildTool } from '../../Tool.js'

/**
 * Suggest a background PR (internal-only). The original implementation is not
 * part of this snapshot; this stub keeps the conditional require() in
 * `src/tools.ts` resolvable and reports itself disabled.
 */
const inputSchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
})

export const SuggestBackgroundPRTool = buildTool({
  name: 'SuggestBackgroundPR',
  maxResultSizeChars: 100_000,
  inputSchema,
  async description() {
    return 'Suggest a pull request to run in the background (internal only).'
  },
  async prompt() {
    return 'Suggest a background pull request. Internal-only and disabled in this build.'
  },
  async call() {
    throw new Error('SuggestBackgroundPRTool is not available in this build.')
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
