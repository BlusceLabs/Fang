import { z } from 'zod/v4'
import {
  listSecretSummaries,
  validateSecretName,
} from '../../services/secrets/index.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { REQUEST_SECRET_TOOL_NAME } from './constants.js'
import { DESCRIPTION, PROMPT } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    name: z
      .string()
      .min(1)
      .max(128)
      .describe(
        'Environment variable name to request (uppercase POSIX identifier, e.g. ELEVENLABS_API_KEY)',
      ),
    reason: z
      .string()
      .max(500)
      .optional()
      .describe('Short explanation shown to the user describing why the secret is needed'),
    scope: z
      .enum(['project', 'global'])
      .optional()
      .describe('Where to store the secret: project (default) or global'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    status: z.enum(['already_set', 'set', 'missing']),
    scope: z.enum(['project', 'global']),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

export const RequestSecretTool = buildTool({
  name: REQUEST_SECRET_TOOL_NAME,
  searchHint: 'request an API key or environment secret from the user',
  maxResultSizeChars: 2_000,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return false
  },
  isDestructive() {
    return false
  },
  async validateInput(input) {
    const nameError = validateSecretName(input.name)
    if (nameError) {
      return { result: false, message: nameError, errorCode: 1 }
    }
    return { result: true }
  },
  async checkPermissions(input) {
    // The permission dialog is where the value is collected. It writes the
    // secret to the local store, then allows the call; the tool only reports
    // what the store now contains.
    return {
      behavior: 'ask',
      message: `Provide ${input.name}?`,
      updatedInput: input,
    }
  },
  toAutoClassifierInput(input) {
    return input.name
  },
  async call(input) {
    const existing = listSecretSummaries().find(
      summary => summary.name === input.name,
    )
    if (existing) {
      return {
        data: {
          name: existing.name,
          status: 'already_set' as const,
          scope: existing.scope,
        },
      }
    }
    return {
      data: {
        name: input.name,
        status: 'missing' as const,
        scope: input.scope ?? 'project',
      },
    }
  },
  renderToolUseMessage(input) {
    return `Provide ${input.name}`
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    if (data.status === 'missing') {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: `The secret ${data.name} is still not set. Ask the user to run Fang in an interactive terminal and retry, or to set ${data.name} in their environment before starting Fang. Do not ask them to paste the value into chat.`,
        is_error: true,
      }
    }
    const verb = data.status === 'already_set' ? 'was already set' : 'is now set'
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `${data.name} ${verb} (${data.scope} scope) and is available to shell commands. Retry the command that needed it.`,
    }
  },
} satisfies ToolDef<InputSchema, Output>)
