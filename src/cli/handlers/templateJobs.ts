/**
 * `claude new|list|reply` - template jobs.
 *
 * A template is a markdown file in a `templates/` config directory
 * (.claude/templates in the project or ~/.claude/templates for the user).
 * `claude new <template> [args]` creates a job under ~/.claude/jobs/<id>/
 * (job.json, output log, optional git worktree) and dispatches a headless
 * session in it with CLAUDE_JOB_DIR set. The per-turn classifier keeps
 * state.json current and `claude list` renders it. `claude reply <job>
 * <message>` resumes the job's session with a follow-up.
 */
import { spawn } from 'child_process'
import { randomBytes, randomUUID } from 'crypto'
import { closeSync, openSync, readFileSync, readdirSync } from 'fs'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import type { JobState } from '../../jobs/classifier.js'
import { getCwd } from '../../utils/cwd.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { execFileNoThrow } from '../../utils/execFileNoThrow.js'
import { parseFrontmatter } from '../../utils/frontmatterParser.js'
import {
  extractDescriptionFromMarkdown,
} from '../../utils/markdownConfigLoader.js'
import { isProcessRunning } from '../../utils/genericProcessUtils.js'
import { jsonParse, jsonStringify } from '../../utils/slowOperations.js'

/** Metadata persisted for one template job. */
export type TemplateJob = {
  id: string
  templateName: string
  templatePath: string
  /** Prompt sent for the first run. */
  prompt: string
  /** CLI session id, used by `reply` to resume. */
  sessionId: string
  /** Directory the job was created from. */
  cwd: string
  /** Directory the session runs in (worktree or cwd). */
  workDir: string
  /** Git worktree path when one was created. */
  worktreePath?: string
  createdAt: number
  updatedAt: number
  /** Pid of the most recently spawned run. */
  pid?: number
}

export type TemplateEntry = {
  name: string
  path: string
  description: string
}

function getJobsRoot(): string {
  return join(getClaudeConfigHomeDir(), 'jobs')
}

function getTemplateDirs(): string[] {
  // Project templates shadow user templates.
  return [
    join(getCwd(), '.claude', 'templates'),
    join(getClaudeConfigHomeDir(), 'templates'),
  ]
}

/** All available templates, project entries shadowing user ones. */
export function listTemplates(): TemplateEntry[] {
  const byName = new Map<string, TemplateEntry>()
  for (const dir of getTemplateDirs()) {
    let files: string[]
    try {
      files = readdirSync(dir).filter(file => file.endsWith('.md'))
    } catch {
      continue
    }
    for (const file of files) {
      const name = file.slice(0, -3)
      if (byName.has(name)) continue
      const path = join(dir, file)
      try {
        const { frontmatter, content } = parseFrontmatter(
          readFileSync(path, 'utf8'),
          path,
        )
        const description =
          typeof frontmatter.description === 'string'
            ? frontmatter.description
            : extractDescriptionFromMarkdown(content, `Template: ${name}`)
        byName.set(name, { name, path, description })
      } catch {
        // unreadable template - skip
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function findTemplate(name: string): TemplateEntry | null {
  return (
    listTemplates().find(template => template.name === name) ??
    listTemplates().find(template => template.name.startsWith(name)) ??
    null
  )
}

/** Load a template's prompt body, substituting $ARGUMENTS. */
function loadTemplatePrompt(template: TemplateEntry, args: string[]): string {
  const { content } = parseFrontmatter(
    readFileSync(template.path, 'utf8'),
    template.path,
  )
  const argText = args.join(' ')
  return content.replace(/\$ARGUMENTS/g, argText).trim()
}

function readJob(jobDir: string): TemplateJob | null {
  try {
    return jsonParse(
      readFileSync(join(jobDir, 'job.json'), 'utf8'),
    ) as TemplateJob
  } catch {
    return null
  }
}

function readJobState(jobDir: string): JobState {
  try {
    return jsonParse(
      readFileSync(join(jobDir, 'state.json'), 'utf8'),
    ) as JobState
  } catch {
    return {}
  }
}

function listJobs(): Array<TemplateJob & { state: JobState }> {
  let dirs: string[]
  try {
    dirs = readdirSync(getJobsRoot())
  } catch {
    return []
  }
  const jobs: Array<TemplateJob & { state: JobState }> = []
  for (const dir of dirs) {
    const jobDir = join(getJobsRoot(), dir)
    const job = readJob(jobDir)
    if (job) jobs.push({ ...job, state: readJobState(jobDir) })
  }
  return jobs.sort(
    (a, b) =>
      (b.state.updatedAt ?? b.updatedAt) - (a.state.updatedAt ?? a.updatedAt),
  )
}

function resolveJob(id: string): (TemplateJob & { state: JobState }) | null {
  const jobs = listJobs()
  return (
    jobs.find(job => job.id === id) ??
    jobs.find(job => job.id.startsWith(id)) ??
    null
  )
}

function formatAge(timestamp: number | undefined): string {
  if (!timestamp) return '-'
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.round(minutes / 60)}h`
}

function getEntrypoint(): string {
  const entry = process.argv[1]
  if (!entry) throw new Error('CLI entrypoint not found')
  return entry
}

/** Spawn a headless session for a job, appending output to its log. */
function spawnJobRun(
  job: TemplateJob,
  jobDir: string,
  prompt: string,
  options: { resume: boolean },
): number | undefined {
  const entry = getEntrypoint()
  const childArgs = options.resume
    ? ['-p', '--resume', job.sessionId, prompt]
    : ['-p', prompt, '--session-id', job.sessionId]
  const logFd = openSync(join(jobDir, 'output.log'), 'a')
  const child = spawn(process.execPath, [entry, ...childArgs], {
    cwd: job.workDir,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: { ...process.env, CLAUDE_JOB_DIR: jobDir },
  })
  child.unref()
  closeSync(logFd)
  return child.pid
}

async function createJob(args: string[]): Promise<void> {
  const noWorktree = args.includes('--no-worktree')
  const nameIndex = args.indexOf('--name')
  const jobName = nameIndex !== -1 ? args[nameIndex + 1] : undefined
  const positional = args.filter(
    (arg, i) =>
      arg !== '--no-worktree' && arg !== '--name' && i !== nameIndex + 1,
  )
  const templateName = positional[0]
  if (!templateName) {
    process.stderr.write(
      `Usage: claude new <template> [args...]\n\nAvailable templates:\n${listTemplates()
        .map(template => `  ${template.name.padEnd(20)} ${template.description}`)
        .join('\n') || '  (none)'}\n`,
    )
    process.exitCode = 1
    return
  }

  const template = findTemplate(templateName)
  if (!template) {
    process.stderr.write(`Unknown template '${templateName}'\n`)
    process.exitCode = 1
    return
  }

  const prompt = loadTemplatePrompt(template, positional.slice(1))
  const suffix = randomBytes(4).toString('hex')
  const id = jobName
    ? `${jobName}-${suffix}`
    : `${template.name}-${suffix}`
  const jobDir = join(getJobsRoot(), id)
  await mkdir(jobDir, { recursive: true })

  // Give each job its own worktree so parallel jobs don't collide.
  let workDir = getCwd()
  let worktreePath: string | undefined
  if (!noWorktree) {
    const branch = `job-${template.name}-${suffix}`
    worktreePath = join(jobDir, 'worktree')
    const result = await execFileNoThrow('git', [
      'worktree',
      'add',
      worktreePath,
      '-b',
      branch,
    ])
    if (result.code === 0) {
      workDir = worktreePath
    } else {
      worktreePath = undefined
    }
  }

  const job: TemplateJob = {
    id,
    templateName: template.name,
    templatePath: template.path,
    prompt,
    sessionId: randomUUID(),
    cwd: getCwd(),
    workDir,
    worktreePath,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  const pid = spawnJobRun(job, jobDir, prompt, { resume: false })
  job.pid = pid
  await writeFile(join(jobDir, 'job.json'), jsonStringify(job, null, 2), 'utf8')

  process.stdout.write(
    [
      `Started job ${id}`,
      `  template  ${template.name}`,
      `  dir       ${workDir}`,
      `  log       ${join(jobDir, 'output.log')}`,
      '',
      `Watch it with: claude logs ${pid ?? ''}`.trimEnd(),
      `Reply with:    claude reply ${id} <message>`,
      '',
    ].join('\n'),
  )
}

async function listJobsCommand(args: string[]): Promise<void> {
  const jobs = listJobs()
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify(jobs, null, 2) + '\n')
    return
  }
  if (jobs.length === 0) {
    process.stdout.write('No template jobs\n')
    return
  }
  for (const job of jobs) {
    const running = job.pid !== undefined && isProcessRunning(job.pid)
    const status = job.state.status ?? (running ? 'running' : 'idle')
    const summary = job.state.lastMessage?.replace(/\s+/g, ' ').slice(0, 60)
    process.stdout.write(
      `${job.id.padEnd(28)} ${status.padEnd(10)} ${formatAge(job.state.updatedAt ?? job.updatedAt).padStart(4)}  ${summary ?? ''}\n`,
    )
  }
}

async function replyToJob(args: string[]): Promise<void> {
  const id = args[0]
  const message = args.slice(1).join(' ').trim()
  if (!id || !message) {
    process.stderr.write('Usage: claude reply <job-id> <message>\n')
    process.exitCode = 1
    return
  }
  const job = resolveJob(id)
  if (!job) {
    process.stderr.write(`No job matching '${id}'\n`)
    process.exitCode = 1
    return
  }
  const jobDir = join(getJobsRoot(), job.id)
  const pid = spawnJobRun(job, jobDir, message, { resume: true })
  const updated: TemplateJob = { ...job, pid, updatedAt: Date.now() }
  delete (updated as Partial<typeof job>).state
  await writeFile(join(jobDir, 'job.json'), jsonStringify(updated, null, 2), 'utf8')
  process.stdout.write(`Replied to job ${job.id}\n`)
}

/** Entrypoint for `claude new|list|reply`. */
export async function templatesMain(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args
  switch (subcommand) {
    case 'new':
      await createJob(rest)
      return
    case 'list':
      await listJobsCommand(rest)
      return
    case 'reply':
      await replyToJob(rest)
      return
    default:
      process.stderr.write(
        [
          'Usage: claude <command>',
          '',
          'Commands:',
          '  new <template> [args...]   Start a job from a template',
          '  list [--json]             List template jobs',
          '  reply <job> <message>     Reply to a running job',
          '',
        ].join('\n'),
      )
      process.exitCode = 1
  }
}
