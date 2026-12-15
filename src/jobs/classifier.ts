/**
 * Template-job state classifier.
 *
 * When the CLI runs as a dispatched template job (CLAUDE_JOB_DIR is set), the
 * job's state.json is refreshed after every turn so `claude list` can show
 * what the job is doing without parsing the transcript.
 */
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import type { AssistantMessage } from '../types/message.js'
import { jsonParse, jsonStringify } from '../utils/slowOperations.js'

/** Shape of the job state file. Extra fields are preserved. */
export type JobState = {
  status?: 'starting' | 'running' | 'waiting' | 'completed' | 'failed'
  /** Current phase, e.g. the last tool name or 'responding'. */
  phase?: string
  /** Last tool the agent used. */
  lastTool?: string
  /** Tail of the last assistant text. */
  lastMessage?: string
  /** Total tool calls seen so far. */
  toolCallCount?: number
  /** Unix ms of the last update. */
  updatedAt?: number
  [key: string]: unknown
}

const STATE_FILE = 'state.json'

async function readState(jobDir: string): Promise<JobState> {
  try {
    return jsonParse(await readFile(join(jobDir, STATE_FILE), 'utf8')) as JobState
  } catch {
    return {}
  }
}

/**
 * Classify the turn that just finished and persist it to the job state.
 * No-op when the job directory is unset.
 */
export async function classifyAndWriteState(
  jobDir: string | undefined,
  turnAssistantMessages: AssistantMessage[],
): Promise<void> {
  if (!jobDir) return

  const previous = await readState(jobDir)
  const last = turnAssistantMessages.at(-1)
  const blocks = last?.message.content ?? []

  const toolNames: string[] = []
  const textParts: string[] = []
  for (const block of blocks) {
    if (block.type === 'tool_use') toolNames.push(block.name)
    else if (block.type === 'text' && block.text.trim()) textParts.push(block.text.trim())
  }
  const text = textParts.join('\n')

  const toolCallCount = (previous.toolCallCount ?? 0) + toolNames.length
  const lastTool = toolNames.at(-1) ?? previous.lastTool

  // A turn that ran tools is still working; a turn that only produced text is
  // the model's final answer for this request.
  const status: JobState['status'] =
    toolNames.length > 0
      ? 'running'
      : text
        ? 'completed'
        : (previous.status ?? 'running')

  const next: JobState = {
    ...previous,
    status,
    phase: toolNames.length > 0 ? (lastTool ?? 'tool_use') : 'responding',
    lastTool,
    lastMessage: text ? text.slice(-500) : previous.lastMessage,
    toolCallCount,
    updatedAt: Date.now(),
  }

  await mkdir(jobDir, { recursive: true })
  await writeFile(join(jobDir, STATE_FILE), jsonStringify(next, null, 2), 'utf8')
}
