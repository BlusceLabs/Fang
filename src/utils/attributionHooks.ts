/**
 * Commit attribution hooks (ant-only, gated by COMMIT_ATTRIBUTION).
 *
 * Tracks which file changes and shell commands are authored by Claude during
 * a session so commit trailers can report Claude's share of the change.
 * File contents are cached between PreToolUse and PostToolUse so edits can be
 * diffed; bash commands are tracked so out-of-band file changes aren't lost.
 */
import { registerHookCallbacks } from '../bootstrap/state.js'
import type { HookInput, HookJSONOutput } from '../entrypoints/agentSdkTypes.js'
import { BASH_TOOL_NAME } from '../tools/BashTool/toolName.js'
import { FILE_EDIT_TOOL_NAME } from '../tools/FileEditTool/constants.js'
import { inputSchema as editInputSchema } from '../tools/FileEditTool/types.js'
import { FileWriteTool } from '../tools/FileWriteTool/FileWriteTool.js'
import { FILE_WRITE_TOOL_NAME } from '../tools/FileWriteTool/prompt.js'
import type { HookCallback } from '../types/hooks.js'
import {
  type AttributionState,
  trackFileDeletion,
  trackFileModification,
} from './commitAttribution.js'
import { logForDebugging } from './debug.js'
import { getFsImplementation } from './fsOperations.js'

/** Cached file contents older than this are dropped by the sweep. */
const FILE_CONTENT_CACHE_TTL_MS = 30 * 60 * 1000
/** Upper bound on cached file contents. */
const MAX_CACHED_FILES = 500

const fileContentCache = new Map<
  string,
  { content: string; cachedAt: number }
>()
const pendingBashStates = new Map<string, { command: string; startedAt: number }>()

function readFileContent(filePath: string): string | null {
  try {
    return getFsImplementation().readFileSync(filePath, { encoding: 'utf8' })
  } catch {
    return null
  }
}

/** Extract the edited file path from a tool input. */
function getFilePathFromInput(
  toolName: string,
  toolInput: unknown,
): string | null {
  switch (toolName) {
    case FILE_EDIT_TOOL_NAME: {
      const parsed = editInputSchema().safeParse(toolInput)
      return parsed.success ? parsed.data.file_path : null
    }
    case FILE_WRITE_TOOL_NAME: {
      const parsed = FileWriteTool.inputSchema.safeParse(toolInput)
      return parsed.success ? parsed.data.file_path : null
    }
    default:
      return null
  }
}

function cacheFileContent(filePath: string): void {
  const content = readFileContent(filePath)
  if (content === null) return
  fileContentCache.set(filePath, { content, cachedAt: Date.now() })
  // Bound the cache: Map preserves insertion order, so the first key is
  // the oldest entry.
  while (fileContentCache.size > MAX_CACHED_FILES) {
    const oldest = fileContentCache.keys().next().value
    if (oldest === undefined) break
    fileContentCache.delete(oldest)
  }
}

async function handlePreToolUse(input: HookInput, toolUseID: string | null): Promise<HookJSONOutput> {
  if (input.hook_event_name !== 'PreToolUse') return {}
  const filePath = getFilePathFromInput(input.tool_name, input.tool_input)
  if (filePath) {
    cacheFileContent(filePath)
  } else if (input.tool_name === BASH_TOOL_NAME && toolUseID) {
    const command = (input.tool_input as { command?: unknown } | undefined)?.command
    if (typeof command === 'string') {
      pendingBashStates.set(toolUseID, { command, startedAt: Date.now() })
    }
  }
  return {}
}

async function handlePostToolUse(
  input: HookInput,
  toolUseID: string | null,
  _signal: AbortSignal | undefined,
  _hookIndex?: number,
  context?: {
    updateAttributionState: (
      updater: (prev: AttributionState) => AttributionState,
    ) => void
  },
): Promise<HookJSONOutput> {
  if (input.hook_event_name !== 'PostToolUse') return {}
  const filePath = getFilePathFromInput(input.tool_name, input.tool_input)
  if (filePath && context) {
    const cached = fileContentCache.get(filePath)
    if (cached) {
      const newContent = readFileContent(filePath)
      context.updateAttributionState(prev =>
        newContent === null
          ? trackFileDeletion(prev, filePath, cached.content)
          : trackFileModification(
              prev,
              filePath,
              cached.content,
              newContent,
              false,
            ),
      )
      fileContentCache.delete(filePath)
    }
  } else if (toolUseID) {
    pendingBashStates.delete(toolUseID)
  }
  return {}
}

/**
 * Register the attribution tracking hooks.
 * Called during CLI initialization when COMMIT_ATTRIBUTION is enabled.
 */
export function registerAttributionHooks(): void {
  const preHook: HookCallback = {
    type: 'callback',
    callback: handlePreToolUse,
    timeout: 5,
    internal: true,
  }
  const postHook: HookCallback = {
    type: 'callback',
    callback: handlePostToolUse,
    timeout: 5,
    internal: true,
  }

  registerHookCallbacks({
    PreToolUse: [
      { matcher: FILE_EDIT_TOOL_NAME, hooks: [preHook] },
      { matcher: FILE_WRITE_TOOL_NAME, hooks: [preHook] },
      { matcher: BASH_TOOL_NAME, hooks: [preHook] },
    ],
    PostToolUse: [
      { matcher: FILE_EDIT_TOOL_NAME, hooks: [postHook] },
      { matcher: FILE_WRITE_TOOL_NAME, hooks: [postHook] },
      { matcher: BASH_TOOL_NAME, hooks: [postHook] },
    ],
  })
  logForDebugging('Attribution: registered commit attribution hooks')
}

/** Drop expired file-content cache entries. */
export function sweepFileContentCache(): void {
  const cutoff = Date.now() - FILE_CONTENT_CACHE_TTL_MS
  for (const [filePath, entry] of fileContentCache) {
    if (entry.cachedAt < cutoff) fileContentCache.delete(filePath)
  }
}

/** Clear all attribution caches (file contents and pending bash states). */
export function clearAttributionCaches(): void {
  fileContentCache.clear()
  pendingBashStates.clear()
}
