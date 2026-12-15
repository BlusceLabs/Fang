/**
 * [ANT-ONLY] Internal CLI handlers: log/error viewers, conversation export,
 * task-list management and shell completion generation.
 */
import { readFile, readdir, writeFile } from 'fs/promises'
import { join } from 'path'
import type {
  Command,
  CommandUnknownOpts,
} from '@commander-js/extra-typings'
import { CACHE_PATHS } from '../../utils/cachePaths.js'
import { errorMessage } from '../../utils/errors.js'
import { renderMessagesToPlainText } from '../../utils/exportRenderer.js'
import { logForDebugging } from '../../utils/debug.js'
import { jsonParse } from '../../utils/slowOperations.js'
import {
  getSessionIdFromLog,
  loadMessageLogs,
} from '../../utils/sessionStorage.js'
import {
  createTask,
  DEFAULT_TASKS_MODE_TASK_LIST_ID,
  getTask,
  getTaskListId,
  getTasksDir,
  listTasks,
  TASK_STATUSES,
  type Task,
  type TaskStatus,
  updateTask,
} from '../../utils/tasks.js'
import type { LogOption, TranscriptMessage } from '../../types/logs.js'
import type { Message } from '../../types/message.js'
import { getErrorsPath } from '../../utils/errorLogSink.js'

type ErrorLogEntry = {
  error: string
  timestamp?: string
  sessionId?: string
  cwd?: string
}

function taskListId(flag: string | undefined): string {
  return flag ?? getTaskListId() ?? DEFAULT_TASKS_MODE_TASK_LIST_ID
}

function formatTask(task: Task): string {
  const owner = task.owner ? ` (${task.owner})` : ''
  const lines = [
    `#${task.id} [${task.status}] ${task.subject}${owner}`,
    task.description ? `  ${task.description}` : '',
    task.blocks.length > 0 ? `  blocks: ${task.blocks.join(', ')}` : '',
    task.blockedBy.length > 0 ? `  blocked by: ${task.blockedBy.join(', ')}` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

/** Resolve a log reference: numeric index (0 = newest) or session id. */
async function resolveLog(
  logId: string | number | undefined,
): Promise<LogOption | null> {
  const logs = await loadMessageLogs()
  if (logs.length === 0) return null
  if (logId === undefined) return logs[0] ?? null
  if (typeof logId === 'number') {
    const index = logId < 0 ? logs.length + logId : logId
    return logs[index] ?? null
  }
  return logs.find(log => getSessionIdFromLog(log) === logId) ?? null
}

/** `claude log [number|sessionId]` - render a stored conversation. */
export async function logHandler(
  logId: string | number | undefined,
): Promise<void> {
  const log = await resolveLog(logId)
  if (!log) {
    process.stderr.write('No matching conversation log found\n')
    process.exitCode = 1
    return
  }
  const text = await renderMessagesToPlainText(log.messages, [])
  process.stdout.write(text + '\n')
}

/** `claude error [number]` - show a recent error log entry. */
export async function errorHandler(number: number | undefined): Promise<void> {
  const errorsDir = CACHE_PATHS.errors()
  let files: string[]
  try {
    files = (await readdir(errorsDir))
      .filter(file => file.endsWith('.jsonl'))
      .sort()
  } catch {
    process.stderr.write('No error logs found\n')
    process.exitCode = 1
    return
  }

  const entries: ErrorLogEntry[] = []
  for (const file of files) {
    try {
      const raw = await readFile(join(errorsDir, file), 'utf8')
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          entries.push(jsonParse(line) as ErrorLogEntry)
        } catch {
          // skip malformed lines
        }
      }
    } catch {
      // unreadable file - skip
    }
  }

  if (entries.length === 0) {
    process.stderr.write('No error logs found\n')
    process.exitCode = 1
    return
  }

  const index =
    number === undefined ? entries.length - 1 : number < 0 ? entries.length + number : number
  const entry = entries[index]
  if (!entry) {
    process.stderr.write(`No error log at index ${number}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(
    [
      entry.timestamp ? `time:    ${entry.timestamp}` : '',
      entry.sessionId ? `session: ${entry.sessionId}` : '',
      entry.cwd ? `cwd:     ${entry.cwd}` : '',
      '',
      entry.error,
      '',
    ]
      .filter(line => line !== '')
      .join('\n') + '\n',
  )
}

async function readMessagesFromPath(filePath: string): Promise<Message[]> {
  const raw = await readFile(filePath, 'utf8')
  if (filePath.endsWith('.jsonl')) {
    return raw
      .split(/\r?\n/)
      .filter(line => line.trim())
      .map(line => jsonParse(line) as TranscriptMessage)
  }
  const parsed = jsonParse(raw) as
    | LogOption
    | TranscriptMessage[]
    | { messages?: TranscriptMessage[] }
  if (Array.isArray(parsed)) return parsed
  if ('messages' in parsed && Array.isArray(parsed.messages)) {
    return parsed.messages
  }
  return []
}

/** `claude export <source> <outputFile>` - render a conversation to text. */
export async function exportHandler(
  source: string,
  outputFile: string,
): Promise<void> {
  let messages: Message[]
  try {
    if (/\.(json|jsonl)$/.test(source)) {
      messages = await readMessagesFromPath(source)
    } else {
      const logId = /^\d+$/.test(source) ? Number(source) : source
      const log = await resolveLog(logId)
      if (!log) {
        process.stderr.write('No matching conversation log found\n')
        process.exitCode = 1
        return
      }
      messages = log.messages
    }
  } catch (error) {
    process.stderr.write(`Failed to read conversation: ${errorMessage(error)}\n`)
    process.exitCode = 1
    return
  }

  const text = await renderMessagesToPlainText(messages, [])
  await writeFile(outputFile, text, 'utf8')
  process.stderr.write(`Exported ${messages.length} messages to ${outputFile}\n`)
}

/** `claude task create <subject>` */
export async function taskCreateHandler(
  subject: string,
  opts: { description?: string; list?: string },
): Promise<void> {
  const listId = taskListId(opts.list)
  const id = await createTask(listId, {
    subject,
    description: opts.description ?? '',
    status: 'pending',
    blocks: [],
    blockedBy: [],
  })
  process.stdout.write(`Created task #${id} in ${listId}\n`)
}

/** `claude task list` */
export async function taskListHandler(opts: {
  list?: string
  pending?: boolean
  json?: boolean
}): Promise<void> {
  const listId = taskListId(opts.list)
  let tasks = await listTasks(listId)
  if (opts.pending) {
    tasks = tasks.filter(task => task.status !== 'completed')
  }
  if (opts.json) {
    process.stdout.write(JSON.stringify(tasks, null, 2) + '\n')
    return
  }
  if (tasks.length === 0) {
    process.stdout.write(`No tasks in ${listId}\n`)
    return
  }
  process.stdout.write(tasks.map(formatTask).join('\n\n') + '\n')
}

/** `claude task get <id>` */
export async function taskGetHandler(
  id: string,
  opts: { list?: string },
): Promise<void> {
  const task = await getTask(taskListId(opts.list), id)
  if (!task) {
    process.stderr.write(`Task #${id} not found\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(formatTask(task) + '\n')
}

/** `claude task update <id>` */
export async function taskUpdateHandler(
  id: string,
  opts: {
    list?: string
    status?: string
    subject?: string
    description?: string
    owner?: string
    clearOwner?: boolean
  },
): Promise<void> {
  const updates: Parameters<typeof updateTask>[2] = {}
  if (opts.status) {
    if (!(TASK_STATUSES as readonly string[]).includes(opts.status)) {
      process.stderr.write(
        `Invalid status '${opts.status}'. Use one of: ${TASK_STATUSES.join(', ')}\n`,
      )
      process.exitCode = 1
      return
    }
    updates.status = opts.status as TaskStatus
  }
  if (opts.subject !== undefined) updates.subject = opts.subject
  if (opts.description !== undefined) updates.description = opts.description
  if (opts.clearOwner) updates.owner = undefined
  else if (opts.owner !== undefined) updates.owner = opts.owner

  const updated = await updateTask(taskListId(opts.list), id, updates)
  if (!updated) {
    process.stderr.write(`Task #${id} not found\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(`Updated task #${id}\n`)
}

/** `claude task dir` */
export async function taskDirHandler(opts: { list?: string }): Promise<void> {
  process.stdout.write(getTasksDir(taskListId(opts.list)) + '\n')
}

/** Collect command names recursively for shell completion. */
function collectCommandNames(
  command: CommandUnknownOpts,
  names: string[] = [],
): string[] {
  for (const sub of command.commands) {
    const name = sub.name()
    names.push(name)
    collectCommandNames(sub, names)
    for (const alias of sub.aliases()) names.push(alias)
  }
  return names
}

/** `claude completion <shell>` - emit a completion script. */
export async function completionHandler(
  shell: string,
  opts: { output?: string },
  program: Command,
): Promise<void> {
  const names = [...new Set(collectCommandNames(program))].sort()
  const words = names.join(' ')

  let script: string
  switch (shell) {
    case 'bash':
      script = `# bash completion for claude
_claude_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  COMPREPLY=( $(compgen -W "${words}" -- "$cur") )
}
complete -F _claude_completions claude
`
      break
    case 'zsh':
      script = `#compdef claude
_claude() {
  local -a commands
  commands=(${names.map(name => `'${name}'`).join(' ')})
  _describe 'command' commands
}
compdef _claude claude
`
      break
    case 'fish':
      script = names
        .map(name => `complete -c claude -f -n '__fish_use_subcommand' -a '${name}'`)
        .join('\n') + '\n'
      break
    default:
      process.stderr.write(`Unsupported shell: ${shell} (use bash, zsh or fish)\n`)
      process.exitCode = 1
      return
  }

  if (opts.output) {
    await writeFile(opts.output, script, 'utf8')
    logForDebugging(`Wrote ${shell} completion to ${opts.output}`)
  } else {
    process.stdout.write(script)
  }
}

// Keep the error path type import used even when the sink isn't initialized.
export { getErrorsPath }
