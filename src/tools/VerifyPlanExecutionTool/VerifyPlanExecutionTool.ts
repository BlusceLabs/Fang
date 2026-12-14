import { z } from 'zod/v4'
import { buildTool } from '../../Tool.js'

/**
 * Verify a plan's execution (gated behind CLAUDE_CODE_VERIFY_PLAN). The
 * original implementation is not part of this snapshot; this stub keeps the
 * conditional require() in `src/tools.ts` resolvable and reports itself
 * disabled.
 */
const inputSchema = z.object({
  plan: z.string().optional().describe('The plan to verify'),
})

export const VerifyPlanExecutionTool = buildTool({
  name: 'VerifyPlanExecution',
  maxResultSizeChars: 100_000,
  inputSchema,
  async description() {
    return 'Verify that a plan was executed correctly.'
  },
  async prompt() {
    return 'Verify plan execution. Disabled in this build.'
  },
  async call() {
    throw new Error('VerifyPlanExecutionTool is not available in this build.')
  },
  isConcurrencySafe() {
    return false
  },
  isEnabled() {
    return false
  },
  isReadOnly() {
    return true
  },
})
