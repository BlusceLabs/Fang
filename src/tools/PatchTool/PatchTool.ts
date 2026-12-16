import { diffLines } from 'diff'
import { dirname } from 'path'
import { z } from 'zod/v4'
import { checkTeamMemSecrets } from '../../services/teamMemorySync/teamMemSecretGuard.js'
import { buildTool, type ToolDef, type ToolUseContext } from '../../Tool.js'
import { clearDeliveredDiagnosticsForFile } from '../../services/lsp/LSPDiagnosticRegistry.js'
import { getLspServerManager } from '../../services/lsp/manager.js'
import { notifyVscodeFileUpdated } from '../../services/mcp/vscodeSdkMcp.js'
import { isENOENT } from '../../utils/errors.js'
import {
  getFileModificationTime,
  writeTextContent,
} from '../../utils/file.js'
import {
  fileHistoryEnabled,
  fileHistoryTrackEdit,
} from '../../utils/fileHistory.js'
import { readFileSyncWithMetadata } from '../../utils/fileRead.js'
import { getFsImplementation } from '../../utils/fsOperations.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { logForDebugging } from '../../utils/debug.js'
import { logError } from '../../utils/log.js'
import { logFileOperation } from '../../utils/fileOperationAnalytics.js'
import { expandPath } from '../../utils/path.js'
import {
  checkWritePermissionForPath,
  matchingRuleForInput,
} from '../../utils/permissions/filesystem.js'
import type { PermissionDecision } from '../../utils/permissions/PermissionResult.js'
import { FILE_UNEXPECTEDLY_MODIFIED_ERROR } from '../FileEditTool/constants.js'
import { PATCH_TOOL_NAME } from './constants.js'
import { deriveUpdate, parsePatch, type PatchHunk } from './patch.js'
import { PATCH_TOOL_PROMPT } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    patchText: z
      .string()
      .min(1)
      .describe('The full patch text describing add, update, and delete operations'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const fileResultSchema = z.object({
  type: z.enum(['add', 'update', 'delete', 'move']),
  filePath: z.string(),
  movePath: z.string().optional(),
  linesAdded: z.number(),
  linesRemoved: z.number(),
})

const outputSchema = lazySchema(() =>
  z.object({
    files: z.array(fileResultSchema),
    summary: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

type FileMeta = {
  content: string
  encoding: BufferEncoding
  lineEndings: 'LF' | 'CRLF'
}

type PlannedFile = {
  type: 'add' | 'update' | 'delete' | 'move'
  sourcePath: string
  targetPath: string
  original: FileMeta | null
  newContent: string | null
  linesAdded: number
  linesRemoved: number
}

function readExisting(filePath: string): FileMeta | null {
  try {
    return readFileSyncWithMetadata(filePath)
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
}

function countLines(content: string): number {
  if (!content) return 0
  const lines = content.split('\n')
  return content.endsWith('\n') ? lines.length - 1 : lines.length
}

function lineCounts(
  oldContent: string,
  newContent: string,
): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const part of diffLines(oldContent, newContent)) {
    if (part.added) added += part.count ?? 0
    else if (part.removed) removed += part.count ?? 0
  }
  return { added, removed }
}

function patchSummary(patchText: string | undefined): string | null {
  if (!patchText) return null
  const parsed = parsePatch(patchText)
  if (!parsed.ok) return null
  const count = parsed.hunks.length
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

function checkFreshness(
  absolutePath: string,
  currentContent: string,
  context: ToolUseContext,
): void {
  const lastWriteTime = getFileModificationTime(absolutePath)
  const lastRead = context.readFileState.get(absolutePath)
  if (!lastRead || lastWriteTime > lastRead.timestamp) {
    const isFullRead =
      lastRead && lastRead.offset === undefined && lastRead.limit === undefined
    const contentUnchanged = isFullRead && currentContent === lastRead.content
    if (!contentUnchanged) {
      throw new Error(FILE_UNEXPECTEDLY_MODIFIED_ERROR)
    }
  }
}

function resolveHunkPaths(hunk: PatchHunk): {
  sourcePath: string
  movePath?: string
} {
  const sourcePath = expandPath(hunk.path)
  if (hunk.type === 'update' && hunk.movePath) {
    return { sourcePath, movePath: expandPath(hunk.movePath) }
  }
  return { sourcePath }
}

function describeHunk(hunk: PatchHunk): string {
  if (hunk.type === 'add') return `Add File: ${hunk.path}`
  if (hunk.type === 'delete') return `Delete File: ${hunk.path}`
  return hunk.movePath
    ? `Update File: ${hunk.path} (move to ${hunk.movePath})`
    : `Update File: ${hunk.path}`
}

type PlanResult = { ok: true; plan: PlannedFile[] } | { ok: false; message: string }

function planPatch(patchText: string, context: ToolUseContext): PlanResult {
  const parsed = parsePatch(patchText)
  if (!parsed.ok) return { ok: false, message: parsed.message }

  const seen = new Set<string>()
  const plan: PlannedFile[] = []
  for (const hunk of parsed.hunks) {
    const { sourcePath, movePath } = resolveHunkPaths(hunk)
    const key = sourcePath.toLowerCase()
    if (seen.has(key)) {
      return {
        ok: false,
        message: `Patch contains multiple hunks for the same file: ${hunk.path}`,
      }
    }
    seen.add(key)
    if (movePath) seen.add(movePath.toLowerCase())

    if (hunk.type === 'add') {
      const existing = readExisting(sourcePath)
      if (existing) {
        return {
          ok: false,
          message: `Cannot add ${hunk.path}: file already exists`,
        }
      }
      const secretError = checkTeamMemSecrets(sourcePath, hunk.contents)
      if (secretError) return { ok: false, message: secretError }
      plan.push({
        type: 'add',
        sourcePath,
        targetPath: sourcePath,
        original: null,
        newContent: hunk.contents,
        linesAdded: countLines(hunk.contents),
        linesRemoved: 0,
      })
      continue
    }

    if (hunk.type === 'delete') {
      const existing = readExisting(sourcePath)
      if (!existing) {
        return {
          ok: false,
          message: `Cannot delete ${hunk.path}: file does not exist`,
        }
      }
      const lastRead = context.readFileState.get(sourcePath)
      if (!lastRead) {
        return {
          ok: false,
          message: `File has not been read yet. Read it first before patching it: ${hunk.path}`,
        }
      }
      plan.push({
        type: 'delete',
        sourcePath,
        targetPath: sourcePath,
        original: existing,
        newContent: null,
        linesAdded: 0,
        linesRemoved: countLines(existing.content),
      })
      continue
    }

    const existing = readExisting(sourcePath)
    if (!existing) {
      return {
        ok: false,
        message: `Cannot update ${hunk.path}: file does not exist`,
      }
    }
    const lastRead = context.readFileState.get(sourcePath)
    if (!lastRead) {
      return {
        ok: false,
        message: `File has not been read yet. Read it first before patching it: ${hunk.path}`,
      }
    }
    let updated: string
    try {
      updated = deriveUpdate(hunk.path, hunk.chunks, existing.content)
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
    const secretError = checkTeamMemSecrets(sourcePath, updated)
    if (secretError) return { ok: false, message: secretError }

    let targetPath = sourcePath
    let type: PlannedFile['type'] = 'update'
    if (movePath && movePath !== sourcePath) {
      if (readExisting(movePath)) {
        return {
          ok: false,
          message: `Cannot move ${hunk.path} to ${hunk.movePath}: destination already exists`,
        }
      }
      targetPath = movePath
      type = 'move'
    }
    const counts = lineCounts(existing.content, updated)
    plan.push({
      type,
      sourcePath,
      targetPath,
      original: existing,
      newContent: updated,
      linesAdded: counts.added,
      linesRemoved: counts.removed,
    })
  }
  return { ok: true, plan }
}

function notifyFileWritten(
  filePath: string,
  oldContent: string | null,
  newContent: string,
): void {
  const lspManager = getLspServerManager()
  if (lspManager) {
    clearDeliveredDiagnosticsForFile(`file://${filePath}`)
    lspManager.changeFile(filePath, newContent).catch((err: Error) => {
      logForDebugging(
        `LSP: Failed to notify server of file change for ${filePath}: ${err.message}`,
      )
      logError(err)
    })
    lspManager.saveFile(filePath).catch((err: Error) => {
      logForDebugging(
        `LSP: Failed to notify server of file save for ${filePath}: ${err.message}`,
      )
      logError(err)
    })
  }
  notifyVscodeFileUpdated(filePath, oldContent, newContent)
}

export const PatchTool = buildTool({
  name: PATCH_TOOL_NAME,
  searchHint: 'apply multi-file patches with add update delete move hunks',
  maxResultSizeChars: 100_000,
  strict: true,
  shouldDefer: true,
  async description() {
    return 'Apply file changes described in a patch'
  },
  async prompt() {
    return PATCH_TOOL_PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  getToolUseSummary(input) {
    return patchSummary(input?.patchText)
  },
  getActivityDescription(input) {
    const summary = patchSummary(input?.patchText)
    return summary ? `Patching ${summary}` : 'Applying patch'
  },
  toAutoClassifierInput(input) {
    return input.patchText.slice(0, 4000)
  },
  async preparePermissionMatcher({ patchText }) {
    const parsed = parsePatch(patchText)
    const paths = parsed.ok
      ? parsed.hunks.flatMap(hunk => {
          const resolved = resolveHunkPaths(hunk)
          return resolved.movePath
            ? [resolved.sourcePath, resolved.movePath]
            : [resolved.sourcePath]
        })
      : []
    return pattern =>
      paths.some(path => pattern === path || pattern.endsWith(path))
  },
  async validateInput(input, context) {
    const planned = planPatch(input.patchText, context)
    if (!planned.ok) {
      return { result: false, message: planned.message, errorCode: 1 }
    }
    const appState = context.getAppState()
    for (const item of planned.plan) {
      const deniedPath = [item.sourcePath, item.targetPath].find(
        candidate =>
          matchingRuleForInput(
            candidate,
            appState.toolPermissionContext,
            'edit',
            'deny',
          ) !== null,
      )
      if (deniedPath !== undefined) {
        return {
          result: false,
          message:
            'File is in a directory that is denied by your permission settings.',
          errorCode: 2,
        }
      }
      if (item.type !== 'add' && item.original) {
        try {
          checkFreshness(item.sourcePath, item.original.content, context)
        } catch (error) {
          return {
            result: false,
            message:
              error instanceof Error ? error.message : String(error),
            errorCode: 3,
          }
        }
      }
    }
    return { result: true }
  },
  async checkPermissions(input, context): Promise<PermissionDecision> {
    const parsed = parsePatch(input.patchText)
    if (!parsed.ok) {
      return { behavior: 'allow', updatedInput: input }
    }
    const appState = context.getAppState()
    const paths = parsed.hunks.flatMap(hunk => {
      const resolved = resolveHunkPaths(hunk)
      return resolved.movePath
        ? [resolved.sourcePath, resolved.movePath]
        : [resolved.sourcePath]
    })
    const decisions = paths.map(path =>
      checkWritePermissionForPath(
        path,
        input,
        appState.toolPermissionContext,
      ),
    )
    const denied = decisions.find(decision => decision.behavior === 'deny')
    if (denied) return denied
    const asks = decisions.filter(decision => decision.behavior === 'ask')
    if (asks.length > 0) {
      const suggestions = asks.flatMap(decision =>
        'suggestions' in decision && decision.suggestions
          ? decision.suggestions
          : [],
      )
      const seen = new Set<string>()
      return {
        behavior: 'ask',
        message: `Fang requested permission to apply a patch touching ${asks.length} file(s).`,
        suggestions: suggestions.filter(suggestion => {
          const key = JSON.stringify(suggestion)
          if (seen.has(key)) return false
          seen.add(key)
          return true
        }),
      }
    }
    return { behavior: 'allow', updatedInput: input }
  },
  renderToolUseMessage(input) {
    if (!input?.patchText) return 'Applying patch'
    const parsed = parsePatch(input.patchText)
    if (!parsed.ok) return 'Applying patch'
    return `Patching ${parsed.hunks.map(describeHunk).join(', ')}`
  },
  async call(input, context, _canUseTool, parentMessage) {
    const planned = planPatch(input.patchText, context)
    if (!planned.ok) {
      throw new Error(planned.message)
    }

    // Confirm no file changed since it was read before any writes happen.
    for (const item of planned.plan) {
      if (item.original) {
        checkFreshness(item.sourcePath, item.original.content, context)
      }
    }

    const fs = getFsImplementation()
    const results: Output['files'] = []
    const applied: PlannedFile[] = []
    try {
      for (const item of planned.plan) {
        if (item.type === 'add' || item.type === 'update') {
          await fs.mkdir(dirname(item.targetPath))
        } else if (item.type === 'move') {
          await fs.mkdir(dirname(item.targetPath))
        }
        if (fileHistoryEnabled() && item.original) {
          await fileHistoryTrackEdit(
            context.updateFileHistoryState,
            item.sourcePath,
            parentMessage.uuid,
          )
        }
        if (item.type === 'add' || item.type === 'update' || item.type === 'move') {
          const content = item.newContent ?? ''
          const targetMeta =
            item.type === 'add' ? null : item.original
          writeTextContent(
            item.targetPath,
            content,
            targetMeta?.encoding ?? 'utf8',
            targetMeta?.lineEndings ?? 'LF',
          )
          if (item.type === 'move') {
            await fs.unlink(item.sourcePath)
            context.readFileState.delete(item.sourcePath)
          }
          notifyFileWritten(
            item.targetPath,
            targetMeta?.content ?? null,
            content,
          )
          context.readFileState.set(item.targetPath, {
            content,
            timestamp: getFileModificationTime(item.targetPath),
            offset: undefined,
            limit: undefined,
          })
          logFileOperation({
            operation: 'edit',
            tool: 'PatchTool',
            filePath: item.targetPath,
          })
        } else {
          await fs.unlink(item.targetPath)
          context.readFileState.delete(item.targetPath)
          notifyFileWritten(item.targetPath, item.original?.content ?? null, '')
          logFileOperation({
            operation: 'edit',
            tool: 'PatchTool',
            filePath: item.targetPath,
          })
        }
        applied.push(item)
        results.push({
          type: item.type,
          filePath: item.type === 'move' ? item.sourcePath : item.targetPath,
          ...(item.type === 'move' ? { movePath: item.targetPath } : {}),
          linesAdded: item.linesAdded,
          linesRemoved: item.linesRemoved,
        })
      }
    } catch (error) {
      // Best-effort rollback of already-applied hunks.
      for (const item of [...applied].reverse()) {
        try {
          if (item.type === 'add') {
            await fs.unlink(item.targetPath)
            context.readFileState.delete(item.targetPath)
          } else if (item.type === 'move') {
            await fs.unlink(item.targetPath)
            context.readFileState.delete(item.targetPath)
            if (item.original) {
              await fs.mkdir(dirname(item.sourcePath))
              writeTextContent(
                item.sourcePath,
                item.original.content,
                item.original.encoding,
                item.original.lineEndings,
              )
            }
          } else if (item.original) {
            writeTextContent(
              item.sourcePath,
              item.original.content,
              item.original.encoding,
              item.original.lineEndings,
            )
          }
          if (item.original) {
            context.readFileState.set(item.sourcePath, {
              content: item.original.content,
              timestamp: getFileModificationTime(item.sourcePath),
              offset: undefined,
              limit: undefined,
            })
          }
        } catch {
          // Ignore rollback failures and report the original error.
        }
      }
      throw error
    }

    const summary = results
      .map(item => {
        if (item.type === 'add') return `Added ${item.filePath}`
        if (item.type === 'delete') return `Deleted ${item.filePath}`
        if (item.type === 'move') {
          return `Moved ${item.filePath} -> ${item.movePath ?? item.filePath}`
        }
        return `Updated ${item.filePath}`
      })
      .join('\n')
    return {
      data: {
        files: results,
        summary,
      },
    }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    const lines = data.files.map(item => {
      if (item.type === 'add') return `Added ${item.filePath}`
      if (item.type === 'delete') return `Deleted ${item.filePath}`
      if (item.type === 'move') {
        return `Moved ${item.filePath} -> ${item.movePath ?? item.filePath}`
      }
      return `Updated ${item.filePath}`
    })
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: lines.length > 0 ? lines.join('\n') : 'Patch applied with no changes.',
    }
  },
} satisfies ToolDef<InputSchema, Output>)
