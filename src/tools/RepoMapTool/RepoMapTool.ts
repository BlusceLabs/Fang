import { z } from 'zod/v4'
import {
  buildRepoMap,
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_FILES,
  MAX_MAX_CHARS,
  MAX_MAX_FILES,
  MIN_MAX_CHARS,
} from '../../services/repoMap/index.js'
import { buildTool, type ToolDef, type ValidationResult } from '../../Tool.js'
import { getCwd } from '../../utils/cwd.js'
import { isENOENT } from '../../utils/errors.js'
import { getFsImplementation } from '../../utils/fsOperations.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { expandPath } from '../../utils/path.js'
import {
  checkReadPermissionForTool,
  matchingRuleForInput,
} from '../../utils/permissions/filesystem.js'
import type { PermissionDecision } from '../../utils/permissions/PermissionResult.js'
import { REPO_MAP_TOOL_NAME } from './constants.js'
import { DESCRIPTION, REPO_MAP_PROMPT } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    path: z
      .string()
      .optional()
      .describe(
        'Directory to map, relative to the working directory. Defaults to the working directory.',
      ),
    query: z
      .string()
      .optional()
      .describe(
        'Case-insensitive substring filter on file paths (e.g. "secret" or "src/commands"). Omit to map everything.',
      ),
    max_files: z
      .number()
      .int()
      .min(1)
      .max(MAX_MAX_FILES)
      .optional()
      .describe(
        `Maximum files to include (default ${DEFAULT_MAX_FILES}, max ${MAX_MAX_FILES}).`,
      ),
    max_chars: z
      .number()
      .int()
      .min(MIN_MAX_CHARS)
      .max(MAX_MAX_CHARS)
      .optional()
      .describe(
        `Character budget for the returned text (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}).`,
      ),
    refresh: z
      .boolean()
      .optional()
      .describe(
        'Re-walk the directory tree instead of using the 30-second walk cache.',
      ),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const entrySchema = z.object({
  path: z.string(),
  lines: z.number().int(),
  symbols: z.array(z.string()),
})

const outputSchema = lazySchema(() =>
  z.object({
    root: z.string(),
    entries: z.array(entrySchema),
    scannedFiles: z.number().int(),
    matchedFiles: z.number().int(),
    omittedFiles: z.number().int(),
    text: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const RepoMapTool = buildTool({
  name: REPO_MAP_TOOL_NAME,
  searchHint: 'map repository files and their top-level symbols in one call',
  maxResultSizeChars: MAX_MAX_CHARS,
  strict: true,
  shouldDefer: true,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return REPO_MAP_PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.query ? `repo map: ${input.query}` : 'repo map'
  },
  isSearchOrReadCommand() {
    return { isSearch: true, isRead: true }
  },
  getPath({ path }): string {
    return path ? expandPath(path) : getCwd()
  },
  renderToolUseMessage(input) {
    const target = input?.path ?? '.'
    return input?.query
      ? `Mapping ${target} for "${input.query}"`
      : `Mapping ${target}`
  },
  getActivityDescription(input) {
    return input?.query
      ? `Mapping ${input.path ?? 'repository'} for "${input.query}"`
      : `Mapping ${input?.path ?? 'repository'}`
  },
  async validateInput({ path }): Promise<ValidationResult> {
    if (path === undefined) return { result: true }

    const absolutePath = expandPath(path)
    // SECURITY: Skip filesystem operations for UNC paths to prevent NTLM
    // credential leaks (same guard as GlobTool).
    if (absolutePath.startsWith('\\\\') || absolutePath.startsWith('//')) {
      return { result: true }
    }

    let stats
    try {
      stats = await getFsImplementation().stat(absolutePath)
    } catch (error: unknown) {
      if (isENOENT(error)) {
        return {
          result: false,
          message: `Directory does not exist: ${path}`,
          errorCode: 1,
        }
      }
      throw error
    }

    if (!stats.isDirectory()) {
      return {
        result: false,
        message: `Path is not a directory: ${path}`,
        errorCode: 2,
      }
    }

    return { result: true }
  },
  async checkPermissions(input, context): Promise<PermissionDecision> {
    const appState = context.getAppState()
    return checkReadPermissionForTool(
      RepoMapTool,
      input,
      appState.toolPermissionContext,
    )
  },
  async call(input, { abortController, getAppState }) {
    const root = RepoMapTool.getPath(input)
    const permissionContext = getAppState().toolPermissionContext
    const shouldSkip = (absolutePath: string): boolean =>
      matchingRuleForInput(absolutePath, permissionContext, 'read', 'deny') !==
      null

    const output = await buildRepoMap({
      root,
      ...(input.query !== undefined ? { query: input.query } : {}),
      ...(input.max_files !== undefined ? { maxFiles: input.max_files } : {}),
      ...(input.max_chars !== undefined ? { maxChars: input.max_chars } : {}),
      ...(input.refresh !== undefined ? { refresh: input.refresh } : {}),
      signal: abortController.signal,
      shouldSkip,
    })

    return { data: output }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: data.text,
    }
  },
} satisfies ToolDef<InputSchema, Output>)
