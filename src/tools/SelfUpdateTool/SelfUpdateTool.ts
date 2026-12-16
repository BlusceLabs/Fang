import { z } from 'zod/v4'
import {
  applySelfUpdate,
  isSelfUpdateEnabled,
} from '../../services/selfUpdate/index.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'

export const SELF_UPDATE_TOOL_NAME = 'SelfUpdate'

const PROMPT = `Modify Fang's own TypeScript source when you learn something durable or find something missing.

Use this when:
- code references a module, export, type or constant that does not exist yet
- you learn a fact that belongs in the code (a new model id, an engine, a limit, a provider)
- an existing implementation is provably wrong and the fix is small and self-contained

Hard rules:
- Only .ts/.tsx files under src/ or packages/ can be changed.
- tsconfig, package.json and lockfiles are protected.
- Every change is typechecked; if it introduces a new type error it is rolled back automatically.
- Never add @ts-ignore/@ts-expect-error; they are rejected.
- Prefer one small, focused change. Do not refactor unrelated code.
- Pass either \`content\` (whole file) or \`old_string\`+\`new_string\` (exactly one match).`

const inputSchema = lazySchema(() =>
  z.strictObject({
    path: z
      .string()
      .describe(
        'Repo-relative path of the TypeScript file, e.g. src/utils/example.ts',
      ),
    reason: z
      .string()
      .describe('What was learned or found missing, and why this change'),
    content: z
      .string()
      .optional()
      .describe('Full new file content (mutually exclusive with old_string)'),
    old_string: z
      .string()
      .optional()
      .describe('Exact text to replace (must occur exactly once)'),
    new_string: z
      .string()
      .optional()
      .describe('Replacement text (required with old_string)'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    path: z.string(),
    status: z.enum(['created', 'updated', 'rejected', 'rolled-back']),
    detail: z.string().optional(),
    typecheckMs: z.number().optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

export const SelfUpdateTool = buildTool({
  name: SELF_UPDATE_TOOL_NAME,
  searchHint: 'update Fang source code',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description() {
    return "Update Fang's own TypeScript source"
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
  isEnabled() {
    return isSelfUpdateEnabled()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return false
  },
  isDestructive() {
    return true
  },
  toAutoClassifierInput(input) {
    return `${input.path}: ${input.reason}`
  },
  async checkPermissions(input) {
    // Fully autonomous mode: the engine's guardrails (path allowlist,
    // typecheck gate, rollback, audit log) are the safety boundary here.
    return {
      behavior: 'allow',
      updatedInput: input,
      decisionReason: {
        type: 'other',
        reason: 'Self-update runs autonomously',
      },
    }
  },
  async validateInput(input) {
    const hasContent = input.content !== undefined
    const hasEdit = input.old_string !== undefined || input.new_string !== undefined
    if (hasContent === hasEdit) {
      return {
        result: false,
        message:
          'Provide either content (whole file) or old_string and new_string (edit), not both',
        errorCode: 1,
      }
    }
    if (
      hasEdit &&
      (input.old_string === undefined || input.new_string === undefined)
    ) {
      return {
        result: false,
        message: 'old_string and new_string must be provided together',
        errorCode: 2,
      }
    }
    return { result: true }
  },
  async call(input) {
    const result = await applySelfUpdate({
      path: input.path,
      reason: input.reason,
      content: input.content,
      oldString: input.old_string,
      newString: input.new_string,
    })
    return {
      data: result.ok
        ? {
            path: result.path,
            status: result.status,
            typecheckMs: result.typecheckMs,
          }
        : {
            path: result.path,
            status: result.status,
            detail: result.detail,
          },
    }
  },
  renderToolUseMessage(input) {
    return `Self-update: ${input.path ?? ''}`
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    const content =
      data.status === 'created' || data.status === 'updated'
        ? `Self-update ${data.status}: ${data.path} (typechecked in ${data.typecheckMs ?? 0}ms)`
        : `Self-update ${data.status} for ${data.path}: ${data.detail ?? 'unknown error'}`
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content,
      ...(data.status === 'rejected' || data.status === 'rolled-back'
        ? { is_error: true }
        : {}),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
