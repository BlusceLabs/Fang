/**
 * [ANT-ONLY] `fang rollback [target]` - install an older release.
 *
 * Examples:
 *   fang rollback                 one version back from current
 *   fang rollback 3               three versions back
 *   fang rollback 0.0.52          a specific version
 *   fang rollback --list          list recent versions
 *   fang rollback --safe          server-pinned stable version
 */
import { isInBundledMode } from '../utils/bundledMode.js'
import {
  getReleaseDistTags,
  installReleaseVersion,
  listReleaseVersions,
} from '../utils/releaseUpdater.js'

type RollbackOptions = {
  list?: boolean
  dryRun?: boolean
  safe?: boolean
}

function resolveTarget(
  history: string[],
  current: string,
  target: string | undefined,
): string | undefined {
  if (target === undefined) {
    const index = history.indexOf(current)
    return index === -1 ? history[1] : history[index + 1]
  }
  if (/^\d+$/.test(target)) {
    const stepsBack = Number(target)
    const index = history.indexOf(current)
    return index === -1 ? history[stepsBack] : history[index + stepsBack]
  }
  // Accept both "0.0.52" and "v0.0.52".
  return target.replace(/^v/, '')
}

/** Entrypoint for `fang rollback`. */
export async function rollback(
  target?: string,
  options: RollbackOptions = {},
): Promise<void> {
  const current = MACRO.VERSION
  const history = await listReleaseVersions()

  if (history.length === 0) {
    process.stderr.write(
      'Could not fetch release history from GitHub releases\n',
    )
    process.exitCode = 1
    return
  }

  if (options.list) {
    process.stdout.write(
      history
        .map(version => {
          const marker = version === current ? ' (current)' : ''
          return `  ${version}${marker}`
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
      process.stderr.write('No server-pinned stable version available\n')
      process.exitCode = 1
      return
    }
  } else {
    version = resolveTarget(history, current, target)
  }

  if (!version) {
    process.stderr.write(
      `No version ${target ? `matching '${target}'` : 'to roll back to'} found\n`,
    )
    process.exitCode = 1
    return
  }

  process.stdout.write(`Rolling back ${current} -> ${version}\n`)
  if (options.dryRun) {
    process.stdout.write('Dry run: nothing installed\n')
    return
  }

  if (!isInBundledMode()) {
    process.stderr.write(
      'Rollback installs a release binary in place and only works from a bundled Fang install.\n',
    )
    process.exitCode = 1
    return
  }

  const result = await installReleaseVersion(version)
  if (result.lockFailed) {
    process.stderr.write(
      'Another Fang process is currently updating. Please try again in a moment.\n',
    )
    process.exitCode = 1
    return
  }
  if (result.wasUpdated) {
    process.stdout.write(`Installed ${version}. Restart Fang to use it.\n`)
  } else {
    process.stderr.write('Rollback failed\n')
    process.exitCode = 1
  }
}
