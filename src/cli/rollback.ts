/**
 * [ANT-ONLY] `fang rollback [target]` - install an older release.
 *
 * Examples:
 *   fang rollback                 one version back from current
 *   fang rollback 3               three versions back
 *   fang rollback 2.0.73-dev...   a specific version
 *   fang rollback --list         list recent versions
 *   fang rollback --safe         server-pinned safe version
 */
import { homedir } from 'os'
import {
  getVersionHistory,
  installGlobalPackage,
} from '../utils/autoUpdater.js'
import { execFileNoThrowWithCwd } from '../utils/execFileNoThrow.js'
import { getReleaseDistTags } from '../utils/releaseUpdater.js'
import { jsonParse } from '../utils/slowOperations.js'

type RollbackOptions = {
  list?: boolean
  dryRun?: boolean
  safe?: boolean
}

const HISTORY_LIMIT = 30

function describeAge(publishedAt: string | undefined): string {
  if (!publishedAt) return ''
  const ageMs = Date.now() - new Date(publishedAt).getTime()
  if (!Number.isFinite(ageMs) || ageMs < 0) return ''
  const hours = Math.round(ageMs / 3_600_000)
  if (hours < 1) return ' (just now)'
  if (hours < 48) return ` (${hours}h ago)`
  return ` (${Math.round(hours / 24)}d ago)`
}

/** Fetch npm publish times for a package, best-effort. */
async function getPublishTimes(): Promise<Record<string, string>> {
  const packageUrl = MACRO.NATIVE_PACKAGE_URL ?? MACRO.PACKAGE_URL
  const result = await execFileNoThrowWithCwd(
    'npm',
    ['view', packageUrl, 'time', '--json', '--prefer-online'],
    { abortSignal: AbortSignal.timeout(30_000), cwd: homedir() },
  )
  if (result.code !== 0) return {}
  try {
    return jsonParse(result.stdout.trim()) as Record<string, string>
  } catch {
    return {}
  }
}

/** Entrypoint for `fang rollback`. */
export async function rollback(
  target?: string,
  options: RollbackOptions = {},
): Promise<void> {
  const current = MACRO.VERSION
  const history = await getVersionHistory(HISTORY_LIMIT)

  if (history.length === 0) {
    process.stderr.write(
      'Could not fetch version history (npm unavailable or no versions found)\n',
    )
    process.exitCode = 1
    return
  }

  if (options.list) {
    const times = await getPublishTimes()
    process.stdout.write(
      history
        .map(version => {
          const marker = version === current ? ' (current)' : ''
          return `  ${version}${marker}${version === current ? '' : describeAge(times[version])}`
        })
        .join('\n') + '\n',
    )
    return
  }

  let version: string | undefined
  if (options.safe) {
    const tags = await getReleaseDistTags()
    version = tags.stable ?? undefined
    if (!version) {
      process.stderr.write('No server-pinned safe version available\n')
      process.exitCode = 1
      return
    }
  } else if (target === undefined) {
    const index = history.indexOf(current)
    version = index === -1 ? history[1] : history[index + 1]
  } else if (/^\d+$/.test(target)) {
    const stepsBack = Number(target)
    const index = history.indexOf(current)
    version =
      index === -1 ? history[stepsBack] : history[index + stepsBack]
  } else {
    version = target
  }

  if (!version) {
    process.stderr.write(
      `No version ${target ? `matching '${target}'` : 'to roll back to'} found\n`,
    )
    process.exitCode = 1
    return
  }

  process.stdout.write(`Rolling back ${current} → ${version}\n`)
  if (options.dryRun) {
    process.stdout.write('Dry run: nothing installed\n')
    return
  }

  const status = await installGlobalPackage(version)
  if (status === 'success') {
    process.stdout.write(`Installed ${version}. Restart Fang to use it.\n`)
  } else {
    process.stderr.write(`Rollback failed: ${status}\n`)
    process.exitCode = 1
  }
}
