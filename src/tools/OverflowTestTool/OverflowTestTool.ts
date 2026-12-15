/**
 * Test-only tool that produces oversized output. Gated by
 * OVERFLOW_TEST_TOOL; used to exercise truncation/persistence paths.
 */
import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import {
  DESCRIPTION,
  OVERFLOW_TEST_TOOL_NAME,
  PROMPT,
} from './prompt.js'

export { OVERFLOW_TEST_TOOL_NAME } from './prompt.js'

const DEFAULT_LINES = 500
const DEFAULT_LINE_LENGTH = 200

const inputSchema = lazySchema(() =>
  z.strictObject({
    lines: z
      .number()
      .int()
      .min(1)
      .max(100_000)
      .optional()
      .describe(`Number of lines to generate (default ${DEFAULT_LINES})`),
    line_length: z
      .number()
      .int()
      .min(1)
      .max(10_000)
      .optional()
      .describe(`Characters per line (default ${DEFAULT_LINE_LENGTH})`),
    kind: z
      .enum(['text', 'json'])
      .optional()
      .describe('Shape of the generated output (default text)'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    content: z.string().describe('The generated oversized output'),
    lines: z.number().describe('Number of lines generated'),
    bytes: z.number().describe('Size of the output in bytes'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

/** Build `lines` lines of deterministic filler. */
function generateText(lines: number, lineLength: number): string {
  const out: string[] = []
  for (let i = 0; i < lines; i++) {
    const prefix = `${String(i + 1).padStart(6)} `
    out.push(prefix + 'x'.repeat(Math.max(0, lineLength - prefix.length)))
  }
  return out.join('\n')
}

export const OverflowTestTool = buildTool({
  name: OVERFLOW_TEST_TOOL_NAME,
  searchHint: 'generate oversized output for testing',
  maxResultSizeChars: 100_000,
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
  userFacingName() {
    return 'Overflow test'
  },
  isEnabled() {
    return true
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  async checkPermissions(input) {
    return { behavior: 'allow', updatedInput: input }
  },
  renderToolUseMessage({ lines, line_length }) {
    return `Generating ${lines ?? DEFAULT_LINES} lines × ${line_length ?? DEFAULT_LINE_LENGTH} chars`
  },
  async call(input) {
    const lines = input.lines ?? DEFAULT_LINES
    const lineLength = input.line_length ?? DEFAULT_LINE_LENGTH
    const content =
      input.kind === 'json'
        ? JSON.stringify(
            Array.from({ length: lines }, (_, i) => ({
              index: i,
              text: 'x'.repeat(Math.max(0, lineLength - 20)),
            })),
            null,
            2,
          )
        : generateText(lines, lineLength)
    return {
      data: {
        content,
        lines: content.split('\n').length,
        bytes: Buffer.byteLength(content),
      },
    }
  },
  mapToolResultToToolResultBlockParam({ content, lines, bytes }, toolUseID) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: `Generated ${lines} lines (${bytes} bytes):\n${content}`,
    }
  },
} satisfies ToolDef<InputSchema, Output>)
