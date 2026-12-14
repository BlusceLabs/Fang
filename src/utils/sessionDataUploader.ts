/**
 * Per-turn upload of git/filesystem state for internal session debugging
 * (ant-only). Captures enough state to recreate the environment at a given
 * user message index; never uploads transcripts.
 *
 * Gating:
 * - Build-time: main.tsx only imports this in external builds behind
 *   USER_TYPE (stubbed out otherwise).
 * - Runtime: only uploads for repos under github.com/anthropics/* when
 *   gcloud auth is available.
 * - Safety: CLAUDE_CODE_DISABLE_SESSION_DATA_UPLOAD=1 bypasses (tests set it).
 */
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import type { Message } from '../types/message.js'
import { logForDebugging } from './debug.js'
import { execFileNoThrow } from './execFileNoThrow.js'

/** Cap on the uploaded diff size. */
const MAX_DIFF_CHARS = 2_000_000

function getBucket(): string {
  return (
    process.env.CLAUDE_CODE_SESSION_DATA_BUCKET ?? 'claude-code-session-data'
  )
}

function isUploadDisabled(): boolean {
  return process.env.CLAUDE_CODE_DISABLE_SESSION_DATA_UPLOAD === '1'
}

async function isInternalRepo(): Promise<boolean> {
  const { stdout, code } = await execFileNoThrow('git', [
    'remote',
    'get-url',
    'origin',
  ])
  return code === 0 && /github\.com[:/]anthropics\//i.test(stdout)
}

async function hasGcloudAuth(): Promise<boolean> {
  const { code } = await execFileNoThrow('gcloud', ['auth', 'print-access-token'])
  return code === 0
}

/** Snapshot the working tree: HEAD, branch, status and the full diff. */
async function collectGitState(): Promise<Record<string, unknown>> {
  const [head, branch, status, diff] = await Promise.all([
    execFileNoThrow('git', ['rev-parse', 'HEAD']),
    execFileNoThrow('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    execFileNoThrow('git', ['status', '--porcelain']),
    execFileNoThrow('git', ['diff', 'HEAD', '--no-color', '--no-ext-diff']),
  ])
  return {
    headSha: head.stdout.trim(),
    branch: branch.stdout.trim(),
    status: status.stdout,
    diff: diff.stdout.slice(0, MAX_DIFF_CHARS),
    diffTruncated: diff.stdout.length > MAX_DIFF_CHARS,
  }
}

/**
 * Create the per-session turn uploader. The returned function is safe to
 * call on every turn: all failures are swallowed and logged.
 */
export function createSessionTurnUploader(): (
  messages: Message[],
) => Promise<void> {
  let turn = 0

  return async messages => {
    if (isUploadDisabled()) return
    try {
      if (!(await isInternalRepo())) return
      if (!(await hasGcloudAuth())) return

      const turnIndex = turn++
      const gitState = await collectGitState()
      const payload = {
        sessionId: getSessionId(),
        turn: turnIndex,
        capturedAt: new Date().toISOString(),
        // Only metadata about the conversation - never its content.
        messageCount: messages.length,
        ...gitState,
      }

      const dir = await mkdtemp(join(tmpdir(), 'fang-session-'))
      const file = join(dir, 'turn.json')
      try {
        await writeFile(file, JSON.stringify(payload), 'utf8')
        const { code, stderr } = await execFileNoThrow('gcloud', [
          'storage',
          'cp',
          '--quiet',
          file,
          `gs://${getBucket()}/${getSessionId()}/turn-${turnIndex}.json`,
        ])
        if (code !== 0) {
          logForDebugging(
            `[session-upload] gcloud upload failed (${code}): ${stderr}`,
          )
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    } catch (error) {
      logForDebugging(`[session-upload] skipped: ${error}`)
    }
  }
}
