/**
 * ReviewArtifactTool (feature REVIEW_ARTIFACT): asks the user to review a
 * produced artifact before the agent continues. The permission dialog shows
 * the artifact; approval returns success, rejection surfaces the user's
 * feedback as a tool error.
 */
import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'

export const REVIEW_ARTIFACT_TOOL_NAME = 'ReviewArtifact'

const inputSchema = lazySchema(() =>
  z.strictObject({
    artifact: z
      .string()
      .min(1)
      .describe('Path of the artifact (file) the user should review'),
    description: z
      .string()
      .optional()
      .describe('Short description of what the user should check'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    approved: z.boolean(),
    artifact: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const ReviewArtifactTool = buildTool({
  name: REVIEW_ARTIFACT_TOOL_NAME,
  searchHint: 'ask the user to review an artifact',
  maxResultSizeChars: 10_000,
  async description() {
    return 'Ask the user to review an artifact'
  },
  async prompt() {
    return `Ask the user to review a file you produced (plan, document, diff export, ...).

Use this before acting on a long artifact: the user sees its content and can approve it or reject it with feedback. Rejection feedback comes back as a tool error - address it before retrying.`
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName() {
    return 'Review artifact'
  },
  isEnabled() {
    return true
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return true
  },
  async checkPermissions() {
    return {
      behavior: 'ask',
      message: 'Review this artifact before continuing?',
    }
  },
  renderToolUseMessage({ artifact, description }) {
    return `${description ?? 'Review'} ${artifact}`
  },
  async call({ artifact }) {
    return { data: { approved: true, artifact } }
  },
  mapToolResultToToolResultBlockParam({ approved, artifact }, toolUseID) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: approved
        ? `User approved the artifact at ${artifact}.`
        : `User did not approve the artifact at ${artifact}.`,
    }
  },
} satisfies ToolDef<InputSchema, Output>)
