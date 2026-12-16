/**
 * Format-on-edit hooks.
 *
 * A PostToolUse callback runs the configured formatter after Edit, Write or
 * Patch succeeds. Registering the hook is unconditional; the callback no-ops
 * unless `formatter` is set in settings, and formatting failures never fail the
 * tool call.
 */

import { registerHookCallbacks } from '../bootstrap/state.js'
import type { HookInput, HookJSONOutput } from '../entrypoints/agentSdkTypes.js'
import { formatFile } from '../services/formatter/index.js'
import { FILE_EDIT_TOOL_NAME } from '../tools/FileEditTool/constants.js'
import { FILE_WRITE_TOOL_NAME } from '../tools/FileWriteTool/prompt.js'
import { PATCH_TOOL_NAME } from '../tools/PatchTool/constants.js'
import type { HookCallback } from '../types/hooks.js'
import { getCwd } from './cwd.js'

type PostToolUseInput = Extract<HookInput, { hook_event_name: 'PostToolUse' }>
type PatchFileResult = { type?: string; filePath?: unknown }

/**
 * Files a PostToolUse event changed: Edit/Write carry `file_path` in the input,
 * Patch reports them in the response.
 */
function collectEditedFiles(input: PostToolUseInput): string[] {
  const files = new Set<string>()
  const toolInput = input.tool_input as { file_path?: unknown } | undefined
  if (typeof toolInput?.file_path === 'string' && toolInput.file_path.length > 0) {
    files.add(toolInput.file_path)
  }

  if (input.tool_name === PATCH_TOOL_NAME) {
    const response = input.tool_response as
      | { files?: PatchFileResult[]; data?: { files?: PatchFileResult[] } }
      | undefined
    for (const file of response?.files ?? response?.data?.files ?? []) {
      if (file.type === 'delete') continue
      if (typeof file.filePath !== 'string' || file.filePath.length === 0) continue
      files.add(file.filePath)
    }
  }

  return [...files]
}

async function handleFormatAfterEdit(
  input: HookInput,
  _toolUseID: string | null,
  signal: AbortSignal | undefined,
): Promise<HookJSONOutput> {
  if (input.hook_event_name !== 'PostToolUse') return {}

  for (const filePath of collectEditedFiles(input)) {
    await formatFile(filePath, {
      cwd: getCwd(),
      ...(signal ? { signal } : {}),
    })
  }
  return {}
}

/**
 * Register the format-on-edit hook.
 * Called during CLI initialization.
 */
export function registerFormatterHooks(): void {
  const hook: HookCallback = {
    type: 'callback',
    callback: handleFormatAfterEdit,
    timeout: 60,
    internal: true,
  }

  registerHookCallbacks({
    PostToolUse: [
      { matcher: FILE_EDIT_TOOL_NAME, hooks: [hook] },
      { matcher: FILE_WRITE_TOOL_NAME, hooks: [hook] },
      { matcher: PATCH_TOOL_NAME, hooks: [hook] },
    ],
  })
}
