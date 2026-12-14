/**
 * Installs a git `prepare-commit-msg` hook that appends Claude attribution
 * trailers to commits made in a worktree.
 *
 * The hook reads trailer lines from `<git-dir>/fang-attribution-trailers`
 * (written by the CLI just before committing) and appends them to the commit
 * message. When the file is absent the hook is a no-op.
 */
import { chmod, mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { resolveGitDir } from './git/gitFilesystem.js'
import { logForDebugging } from './debug.js'

const HOOK_MARKER = '# fang-attribution-hook'

const HOOK_SNIPPET = `${HOOK_MARKER}
# Append Claude attribution trailers recorded for this commit, if any.
trailers_file="$(git rev-parse --git-dir)/fang-attribution-trailers"
if [ -f "$trailers_file" ]; then
  printf '\\n' >> "$1"
  cat "$trailers_file" >> "$1"
  rm -f "$trailers_file"
fi
`

/**
 * Install (or update) the prepare-commit-msg hook in the given repository.
 *
 * @param worktreePath repository or worktree to install into
 * @param hooksDir explicit hooks directory (defaults to `<git-dir>/hooks`)
 */
export async function installPrepareCommitMsgHook(
  worktreePath: string,
  hooksDir?: string,
): Promise<void> {
  const gitDir = hooksDir ?? (await resolveGitDir(worktreePath))
  if (!gitDir) {
    logForDebugging(
      `Attribution: no git directory found for ${worktreePath}, skipping hook`,
    )
    return
  }

  const dir = hooksDir ?? join(gitDir, 'hooks')
  await mkdir(dir, { recursive: true })
  const hookPath = join(dir, 'prepare-commit-msg')

  let existing = ''
  try {
    existing = await readFile(hookPath, 'utf8')
  } catch {
    // no hook yet
  }
  if (existing.includes(HOOK_MARKER)) {
    return
  }

  const content = existing
    ? `${existing.replace(/\s*$/, '\n')}\n${HOOK_SNIPPET}`
    : `#!/bin/sh\n${HOOK_SNIPPET}`
  await writeFile(hookPath, content, 'utf8')
  await chmod(hookPath, 0o755)
  logForDebugging(`Attribution: installed prepare-commit-msg hook at ${hookPath}`)
}
