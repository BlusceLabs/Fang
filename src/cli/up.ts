/**
 * [ANT-ONLY] `claude up` - initialize or upgrade the local dev environment
 * using the "# claude up" section of the nearest CLAUDE.md.
 *
 * The section is executed by a headless agent run so it can do anything the
 * instructions describe (edit files, run commands, install deps).
 */
import { spawn } from 'child_process'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { getCwd } from '../utils/cwd.js'

/** Walk up from `startDir` looking for a FANG.md (or legacy CLAUDE.md). */
function findNearestClaudeMd(startDir: string): string | null {
  let dir = startDir
  for (;;) {
    for (const name of ['FANG.md', 'CLAUDE.md']) {
      const candidate = join(dir, name)
      try {
        readFileSync(candidate)
        return candidate
      } catch {
        // keep walking
      }
    }
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * Extract the body of the "# claude up" section: from the matching heading to
 * the next heading of any level.
 */
export function extractClaudeUpSection(markdown: string): string | null {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex(line => /^#{1,6}\s*claude up\b/i.test(line))
  if (start === -1) return null
  const body: string[] = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i]!)) break
    body.push(lines[i]!)
  }
  const text = body.join('\n').trim()
  return text || null
}

/**
 * Run the setup instructions from the nearest CLAUDE.md through a headless
 * agent session. Inherits stdio so the user watches the work happen.
 */
export async function up(): Promise<void> {
  const claudeMd = findNearestClaudeMd(getCwd())
  if (!claudeMd) {
    process.stderr.write('No CLAUDE.md found in this directory or its parents\n')
    process.exitCode = 1
    return
  }

  const section = extractClaudeUpSection(readFileSync(claudeMd, 'utf8'))
  if (!section) {
    process.stderr.write(`No "# claude up" section found in ${claudeMd}\n`)
    process.exitCode = 1
    return
  }

  const entry = process.argv[1]
  if (!entry) {
    process.stderr.write('Cannot run setup: CLI entrypoint not found\n')
    process.exitCode = 1
    return
  }

  process.stderr.write(`Running "# claude up" from ${claudeMd}…\n`)
  const prompt = [
    'Initialize or upgrade this development environment by following the',
    'instructions below exactly. Run the commands, edit the files and verify',
    'the environment works when you are done.',
    '',
    section,
  ].join('\n')

  const child = spawn(
    process.execPath,
    [entry, '-p', prompt, '--dangerously-skip-permissions'],
    { cwd: dirname(claudeMd), stdio: 'inherit' },
  )
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', exitCode => resolve(exitCode ?? 1))
  })
  if (code !== 0) {
    process.exitCode = code
  }
}
