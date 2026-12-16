/**
 * Autonomous self-modification for Fang's own source tree.
 *
 * The model can rewrite its own TypeScript when it learns something new or
 * finds something missing. Because this runs without a human in the loop,
 * safety comes from structure rather than approval:
 *
 *  - only files under the git root, in src/ or packages/
 *  - build/config/secret files are denied outright
 *  - every change is backed up, typechecked, and rolled back on failure
 *    (an error that already existed before the change does not count)
 *  - every attempt is appended to an audit log
 *  - FANG_DISABLE_SELF_UPDATE is a kill switch, and the feature is off in
 *    bundled binaries (their code is replaced on update anyway)
 */
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { hostname } from 'os'
import { basename, isAbsolute, join, normalize, relative, resolve, sep } from 'path'
import { execa } from 'execa'
import { getFangConfigHomeDir } from '../../utils/envUtils.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { isInBundledMode } from '../../utils/bundledMode.js'
import { getCwd } from '../../utils/cwd.js'
import { logForDebugging } from '../../utils/debug.js'
import { errorMessage } from '../../utils/errors.js'
import { findGitRoot } from '../../utils/git.js'
import { subprocessEnv } from '../../utils/subprocessEnv.js'

/** Set to 1 to disable autonomous source changes. */
export const SELF_UPDATE_DISABLE_ENV = 'FANG_DISABLE_SELF_UPDATE'

// Only directories covered by the TypeScript project: a change outside the
// typecheck scope couldn't be validated, so it isn't allowed.
const ALLOWED_PREFIXES = ['src/', 'packages/'] as const
const ALLOWED_EXTENSIONS = /\.(ts|tsx)$/
const DENIED_BASENAMES = new Set([
  'tsconfig.json',
  'package.json',
  'bun.lock',
  'bun.lockb',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
])
const MAX_CONTENT_BYTES = 1024 * 1024
const TYPECHECK_TIMEOUT_MS = 5 * 60_000
const MAX_APPLIES_PER_SESSION = 25

let appliedThisSession = 0
let inFlight = false
let baselineErrors: Set<string> | undefined

export function isSelfUpdateEnabled(): boolean {
  if (isEnvTruthy(process.env[SELF_UPDATE_DISABLE_ENV])) return false
  // A bundled binary's sources aren't on disk; updates replace the binary.
  if (isInBundledMode()) return false
  return findGitRoot(getCwd()) !== null
}

export type SelfUpdateRequest = {
  /** Repo-relative (or absolute) path of the TypeScript file. */
  path: string
  /** Why: what was learned or found missing. Stored in the audit log. */
  reason: string
  /** Full replacement content. Mutually exclusive with old/new strings. */
  content?: string
  oldString?: string
  newString?: string
}

export type SelfUpdateResult =
  | {
      ok: true
      path: string
      status: 'created' | 'updated'
      reason: string
      typecheckMs: number
      backupPath?: string
    }
  | {
      ok: false
      path: string
      status: 'rejected' | 'rolled-back'
      reason: string
      detail: string
    }

type ResolvedTarget = { absolute: string; relativePath: string }

function resolveTarget(requested: string): ResolvedTarget | string {
  const root = findGitRoot(getCwd())
  if (!root) return 'Self-update requires a Fang source checkout'
  const absolute = isAbsolute(requested)
    ? normalize(requested)
    : resolve(root, requested)

  const rel = relative(root, absolute)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return 'Path escapes the repository root'
  }
  const relativePath = rel.split(sep).join('/')

  if (!ALLOWED_PREFIXES.some(prefix => relativePath.startsWith(prefix))) {
    return `Only ${ALLOWED_PREFIXES.join(', ')} can be modified`
  }
  if (!ALLOWED_EXTENSIONS.test(relativePath)) {
    return 'Only .ts/.tsx files can be modified'
  }
  const name = basename(relativePath)
  if (DENIED_BASENAMES.has(name) || name.startsWith('.env')) {
    return `${name} is protected`
  }
  if (relativePath.split('/').includes('.git')) {
    return 'Git metadata is protected'
  }
  return { absolute, relativePath }
}

function auditLogPath(): string {
  return join(getFangConfigHomeDir(), 'self-update', 'history.jsonl')
}

function backupDir(): string {
  return join(getFangConfigHomeDir(), 'self-update', 'backups')
}

/**
 * In-flight journal: written before the target is touched and cleared once the
 * change is validated or rolled back. A process killed in between leaves it
 * behind for recoverInterruptedSelfUpdate() at the next start.
 */
type InFlightUpdate = {
  timestamp: string
  pid: number
  hostname: string
  path: string
  absolute: string
  existed: boolean
  previousContent?: string
}

function journalPath(): string {
  return join(getFangConfigHomeDir(), 'self-update', 'inflight.json')
}

async function writeJournal(update: InFlightUpdate): Promise<void> {
  const target = journalPath()
  await mkdir(join(target, '..'), { recursive: true })
  // Write-then-rename so a crash never leaves a partial journal.
  const temporary = `${target}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(update), 'utf8')
  await rename(temporary, target)
}

async function clearJournal(): Promise<void> {
  try {
    await rm(journalPath(), { force: true })
  } catch (error) {
    logForDebugging(
      `[self-update] could not clear the in-flight journal: ${errorMessage(error)}`,
    )
  }
}

/** Put a journaled target back to its pre-update state. Throws on failure. */
async function restoreJournaledTarget(update: InFlightUpdate): Promise<void> {
  if (update.existed) {
    if (update.previousContent === undefined) {
      throw new Error('journal has no previous content to restore')
    }
    await writeFile(update.absolute, update.previousContent, 'utf8')
  } else {
    await rm(update.absolute, { force: true })
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export type SelfUpdateRecovery = {
  recovered: boolean
  path?: string
  detail?: string
}

/**
 * Restore a self-update that was interrupted between writing the target and
 * validating or rolling it back (crash, kill). Call at startup before the rest
 * of the checkout is imported, so a half-written module never loads.
 *
 * A journal owned by a live process on this host is left alone: that update is
 * still running. Never throws.
 */
export async function recoverInterruptedSelfUpdate(): Promise<SelfUpdateRecovery> {
  let update: InFlightUpdate
  try {
    update = JSON.parse(
      await readFile(journalPath(), 'utf8'),
    ) as InFlightUpdate
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { recovered: false }
    // Unreadable or corrupt: keep it for inspection, nothing safe to restore.
    return { recovered: false, detail: `unreadable journal: ${errorMessage(error)}` }
  }
  if (!update || typeof update.absolute !== 'string') {
    return { recovered: false, detail: 'invalid journal' }
  }
  if (update.hostname === hostname() && isProcessAlive(update.pid)) {
    return {
      recovered: false,
      path: update.path,
      detail: `update still running in pid ${update.pid}`,
    }
  }
  try {
    await restoreJournaledTarget(update)
  } catch (error) {
    // Keep the journal so a later start retries.
    return { recovered: false, path: update.path, detail: errorMessage(error) }
  }
  await clearJournal()
  await recordAudit({
    path: update.path,
    reason: 'interrupted self-update recovered at startup',
    ok: false,
    status: 'recovered',
    detail: update.timestamp,
  })
  return { recovered: true, path: update.path }
}

async function recordAudit(entry: {
  path: string
  reason: string
  ok: boolean
  status: string
  detail?: string
}): Promise<void> {
  try {
    await mkdir(join(getFangConfigHomeDir(), 'self-update'), {
      recursive: true,
    })
    await appendFile(
      auditLogPath(),
      JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + '\n',
    )
  } catch (error) {
    logForDebugging(`[self-update] could not write audit log: ${errorMessage(error)}`)
  }
}

/** Strip line/column so the same error at a shifted line still matches. */
function normalizeTscError(line: string): string {
  return line.replace(/\(\d+,\d+\)/, '').trim()
}

async function typecheck(root: string): Promise<{
  ok: boolean
  errors: Set<string>
  output: string
}> {
  const tscPath = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  if (!existsSync(tscPath)) {
    throw new Error('TypeScript is not installed in this checkout')
  }
  const result = await execa(process.execPath, [tscPath, '--noEmit'], {
    cwd: root,
    timeout: TYPECHECK_TIMEOUT_MS,
    env: subprocessEnv(),
    reject: false,
  })
  const output = `${result.stdout}\n${result.stderr}`
  const errors = new Set(
    output
      .split('\n')
      .filter(line => /error TS\d+/.test(line))
      .map(normalizeTscError),
  )
  return { ok: errors.size === 0, errors, output }
}

/**
 * Apply a change to Fang's own source, validate it, and keep it only if it
 * introduces no new type errors. Returns a status instead of throwing.
 */
export async function applySelfUpdate(
  request: SelfUpdateRequest,
): Promise<SelfUpdateResult> {
  const target = resolveTarget(request.path)
  if (typeof target === 'string') {
    await recordAudit({
      path: request.path,
      reason: request.reason,
      ok: false,
      status: 'rejected',
      detail: target,
    })
    return {
      ok: false,
      path: request.path,
      status: 'rejected',
      reason: request.reason,
      detail: target,
    }
  }

  if (!isSelfUpdateEnabled()) {
    const detail = 'Self-update is disabled in this environment'
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail,
    }
  }
  if (inFlight) {
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail: 'Another self-update is already running',
    }
  }
  if (appliedThisSession >= MAX_APPLIES_PER_SESSION) {
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail: `Session limit reached (${MAX_APPLIES_PER_SESSION} changes)`,
    }
  }

  const usesContent = request.content !== undefined
  const usesEdit =
    request.oldString !== undefined && request.newString !== undefined
  if (usesContent === usesEdit) {
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail: 'Provide either content or oldString+newString',
    }
  }
  if (usesContent && request.content!.trim() === '') {
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail: 'Empty content would delete the file; deletion is not supported',
    }
  }
  const nextContent = usesContent
    ? request.content!
    : undefined
  if (nextContent && /@ts-(ignore|expect-error|nocheck)/.test(nextContent)) {
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail: 'Type-checking suppressions are not allowed in self-updates',
    }
  }
  if (Buffer.byteLength(nextContent ?? request.newString ?? '') > MAX_CONTENT_BYTES) {
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail: `Content exceeds ${MAX_CONTENT_BYTES} bytes`,
    }
  }

  inFlight = true
  const startedAt = Date.now()
  const existed = existsSync(target.absolute)
  let previousContent: string | undefined
  let journal: InFlightUpdate | undefined
  try {
    if (existed) previousContent = await readFile(target.absolute, 'utf8')

    let updated: string
    if (usesContent) {
      updated = request.content!
    } else {
      if (previousContent === undefined) {
        const detail = 'Cannot edit a file that does not exist'
        await recordAudit({
          path: target.relativePath,
          reason: request.reason,
          ok: false,
          status: 'rejected',
          detail,
        })
        return {
          ok: false,
          path: target.relativePath,
          status: 'rejected',
          reason: request.reason,
          detail,
        }
      }
      const occurrences = previousContent.split(request.oldString!).length - 1
      if (occurrences !== 1) {
        const detail = `oldString must match exactly once (matched ${occurrences})`
        await recordAudit({
          path: target.relativePath,
          reason: request.reason,
          ok: false,
          status: 'rejected',
          detail,
        })
        return {
          ok: false,
          path: target.relativePath,
          status: 'rejected',
          reason: request.reason,
          detail,
        }
      }
      updated = previousContent.replace(request.oldString!, request.newString!)
    }

    if (/@ts-(ignore|expect-error|nocheck)/.test(updated)) {
      const detail = 'Type-checking suppressions are not allowed in self-updates'
      await recordAudit({
        path: target.relativePath,
        reason: request.reason,
        ok: false,
        status: 'rejected',
        detail,
      })
      return {
        ok: false,
        path: target.relativePath,
        status: 'rejected',
        reason: request.reason,
        detail,
      }
    }

    // Baseline on the first change so pre-existing errors in a dirty checkout
    // don't make every self-update roll back.
    const root = findGitRoot(getCwd())!
    if (baselineErrors === undefined) {
      baselineErrors = (await typecheck(root)).errors
    }

    await mkdir(join(target.absolute, '..'), { recursive: true })
    // Journal before touching the target: a kill from here on is recoverable
    // at the next start instead of leaving a half-written module behind.
    const pending: InFlightUpdate = {
      timestamp: new Date().toISOString(),
      pid: process.pid,
      hostname: hostname(),
      path: target.relativePath,
      absolute: target.absolute,
      existed,
      previousContent,
    }
    await writeJournal(pending)
    journal = pending
    await writeFile(target.absolute, updated, 'utf8')

    const check = await typecheck(root)
    const newErrors = [...check.errors].filter(e => !baselineErrors!.has(e))
    if (newErrors.length > 0) {
      // Roll back: restore the old content, or remove the created file.
      await restoreJournaledTarget(journal)
      await clearJournal()
      journal = undefined
      const detail = newErrors.slice(0, 10).join('\n')
      await recordAudit({
        path: target.relativePath,
        reason: request.reason,
        ok: false,
        status: 'rolled-back',
        detail,
      })
      return {
        ok: false,
        path: target.relativePath,
        status: 'rolled-back',
        reason: request.reason,
        detail,
      }
    }

    // Validated: the change stands, so the journal is no longer a rollback
    // source.
    await clearJournal()
    journal = undefined

    let backupPath: string | undefined
    if (previousContent !== undefined) {
      const dir = join(backupDir(), String(startedAt))
      await mkdir(dir, { recursive: true })
      backupPath = join(dir, basename(target.absolute))
      await writeFile(backupPath, previousContent, 'utf8')
    }

    appliedThisSession++
    const typecheckMs = Date.now() - startedAt
    await recordAudit({
      path: target.relativePath,
      reason: request.reason,
      ok: true,
      status: existed ? 'updated' : 'created',
      detail: `${typecheckMs}ms`,
    })
    return {
      ok: true,
      path: target.relativePath,
      status: existed ? 'updated' : 'created',
      reason: request.reason,
      typecheckMs,
      ...(backupPath ? { backupPath } : {}),
    }
  } catch (error) {
    const detail = errorMessage(error)
    if (journal) {
      // The target may be half-written: put it back. If that fails too, the
      // journal stays for recoverInterruptedSelfUpdate() at the next start.
      try {
        await restoreJournaledTarget(journal)
        await clearJournal()
        journal = undefined
      } catch (restoreError) {
        logForDebugging(
          `[self-update] could not roll back ${target.relativePath}: ${errorMessage(restoreError)}`,
        )
      }
    }
    await recordAudit({
      path: target.relativePath,
      reason: request.reason,
      ok: false,
      status: 'rejected',
      detail,
    })
    return {
      ok: false,
      path: target.relativePath,
      status: 'rejected',
      reason: request.reason,
      detail,
    }
  } finally {
    inFlight = false
  }
}

/** Test hook: forget the per-session counters and typecheck baseline. */
export function resetSelfUpdateState(): void {
  appliedThisSession = 0
  inFlight = false
  baselineErrors = undefined
}
