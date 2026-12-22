/**
 * Applies GitHub releases to the Fang binary that is running.
 *
 * Callers: src/components/NativeAutoUpdater.tsx (the always-on check, on
 * mount and every 30 minutes) and src/cli/update.ts (`fang update`).
 * getLatestReleaseVersion() also feeds the npm and package-manager
 * updaters, so every component reports the same number.
 *
 * Assets follow .github/workflows/release-cli.yml and scripts/install.sh:
 * fang-<target>.tar.gz on Linux, fang-<target>.zip on macOS and Windows,
 * with a SHA256SUMS file beside them. Version lookups ride GitHub's
 * /releases/latest redirect and the releases Atom feed rather than the REST
 * API, which an always-on check would exhaust within an hour.
 */
import { createHash } from 'crypto'
import { execa } from 'execa'
import { createReadStream, existsSync } from 'fs'
import { chmod, mkdtemp, readdir, rename, rm, unlink } from 'fs/promises'
import { basename, dirname, join } from 'path'
import { acquireLock, type DistTags, releaseLock } from './autoUpdater.js'
import { isInBundledMode } from './bundledMode.js'
import type { ReleaseChannel } from './config.js'
import { logForDebugging } from './debug.js'
import { envDynamic } from './envDynamic.js'
import { getPlatform } from './platform.js'
import { gte } from './semver.js'

const GITHUB = 'https://github.com'
const CHECK_TIMEOUT_MS = 10_000
const DOWNLOAD_TIMEOUT_MS = 120_000

export type ReleaseUpdateResult = {
  latestVersion: string | null
  wasUpdated: boolean
  lockFailed?: boolean
}

type LatestRelease = {
  /** SemVer without the tag prefix, for comparisons. */
  version: string
  /** The tag exactly as GitHub serves it, for building download URLs. */
  tag: string
}

export function getReleaseRepo(): string {
  return process.env.FANG_RELEASE_REPO || 'BlusceLabs/Fang'
}

/**
 * Release targets are <os>-<arch>[-musl]. There is no -baseline suffix
 * here: the binary is already running on this CPU, so the CPU is known to
 * execute release builds, and the pipeline publishes no baseline assets.
 */
export function resolveReleaseTarget(input: {
  os: string
  arch: string
  isMusl?: boolean
}): string {
  const target = `${input.os}-${input.arch}`
  return input.os === 'linux' && input.isMusl ? `${target}-musl` : target
}

export function getReleaseAssetName(target: string): string {
  return `fang-${target}.${target.startsWith('linux-') ? 'tar.gz' : 'zip'}`
}

function toRelease(tag: string): LatestRelease {
  return { tag, version: tag.replace(/^v/, '') }
}

/** "https://github.com/o/r/releases/tag/v1.2.3" -> v1.2.3 / 1.2.3. */
export function parseReleaseTag(location: string): LatestRelease | null {
  const match = /\/releases\/tag\/([^/?#]+)$/.exec(location.trim())
  return match ? toRelease(match[1]) : null
}

/** All entries from a GitHub releases Atom feed, newest first. */
export function parseFeedReleases(feed: string): LatestRelease[] {
  const releases: LatestRelease[] = []
  const seen = new Set<string>()
  const re = /<entry>[\s\S]*?href="[^"]*\/releases\/tag\/([^"?#]+)"/g
  for (const match of feed.matchAll(re)) {
    const release = toRelease(match[1])
    if (seen.has(release.version)) continue
    seen.add(release.version)
    releases.push(release)
  }
  return releases
}

/** First entry of a GitHub releases Atom feed, which lists newest first. */
export function parseFeedRelease(feed: string): LatestRelease | null {
  return parseFeedReleases(feed)[0] ?? null
}

/** The `sha256sum` line for one asset, or null when it is not listed. */
export function parseChecksumForAsset(
  sums: string,
  assetName: string,
): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})[ \t]+\*?(.+)$/.exec(line.trim())
    if (match && match[2] === assetName) {
      return match[1].toLowerCase()
    }
  }
  return null
}

function releaseOs(): 'linux' | 'darwin' | 'windows' | null {
  switch (getPlatform()) {
    case 'macos':
      return 'darwin'
    case 'windows':
      return 'windows'
    case 'linux':
    case 'wsl':
      return 'linux'
    default:
      return null
  }
}

async function fetchLatestRelease(
  channel: ReleaseChannel,
): Promise<LatestRelease | null> {
  const repo = getReleaseRepo()
  try {
    if (channel === 'stable') {
      // /releases/latest is the newest non-prerelease. Following the
      // redirect by hand keeps the tag instead of downloading the page.
      const response = await fetch(`${GITHUB}/${repo}/releases/latest`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      const location = response.headers.get('location')
      if (!location) {
        logForDebugging(
          `release check: no redirect from ${repo}/releases/latest (status ${response.status})`,
        )
        return null
      }
      return parseReleaseTag(location)
    }

    // The Atom feed carries prereleases too, which is what the `latest`
    // channel means.
    const response = await fetch(`${GITHUB}/${repo}/releases.atom`, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!response.ok) {
      logForDebugging(
        `release check: status ${response.status} from ${repo}/releases.atom`,
      )
      return null
    }
    return parseFeedRelease(await response.text())
  } catch (error) {
    logForDebugging(`release check failed: ${error}`)
    return null
  }
}

export async function getLatestReleaseVersion(
  channel: ReleaseChannel,
): Promise<string | null> {
  return (await fetchLatestRelease(channel))?.version ?? null
}

/** Latest and stable versions, for the doctor and rollback screens. */
export async function getReleaseDistTags(): Promise<DistTags> {
  const [latest, stable] = await Promise.all([
    getLatestReleaseVersion('latest'),
    getLatestReleaseVersion('stable'),
  ])
  return { latest, stable }
}

/**
 * Published release versions, newest first, from the releases Atom feed.
 * Used by `fang rollback --list` and by rollback target resolution.
 */
export async function listReleaseVersions(): Promise<string[]> {
  const repo = getReleaseRepo()
  try {
    const response = await fetch(`${GITHUB}/${repo}/releases.atom`, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!response.ok) {
      logForDebugging(
        `release list: status ${response.status} from ${repo}/releases.atom`,
      )
      return []
    }
    return parseFeedReleases(await response.text()).map(r => r.version)
  } catch (error) {
    logForDebugging(`release list failed: ${error}`)
    return []
  }
}

/**
 * Download and install a specific published release version in place.
 * Only applies to bundled binaries; a source/npm run would replace the
 * wrong runtime.
 */
export async function installReleaseVersion(
  version: string,
): Promise<ReleaseUpdateResult> {
  if (!isInBundledMode()) {
    return { latestVersion: version, wasUpdated: false }
  }
  if (!(await acquireLock())) {
    return { latestVersion: version, wasUpdated: false, lockFailed: true }
  }
  try {
    await installRelease({ version, tag: `v${version.replace(/^v/, '')}` })
    return { latestVersion: version, wasUpdated: true }
  } finally {
    await releaseLock()
  }
}

async function download(url: string, dest: string): Promise<void> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`Failed to download ${url} (status ${response.status})`)
  }
  await Bun.write(dest, response)
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function verifyChecksum(
  sumsUrl: string,
  archivePath: string,
  assetName: string,
): Promise<void> {
  const response = await fetch(sumsUrl, {
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  })
  if (!response.ok) {
    // A published release always carries SHA256SUMS; installing an
    // unverifiable binary is not an option the updater offers.
    throw new Error(`Failed to download SHA256SUMS (status ${response.status})`)
  }
  const expected = parseChecksumForAsset(await response.text(), assetName)
  if (!expected) {
    throw new Error(`No checksum published for ${assetName}`)
  }
  const actual = await sha256File(archivePath)
  if (actual !== expected) {
    // NativeAutoUpdater buckets this message as a checksum failure.
    throw new Error(`Checksum mismatch for ${assetName}`)
  }
}

function releaseBinaryName(): string {
  return process.platform === 'win32' ? 'fang.exe' : 'fang'
}

/**
 * Drops what an earlier update could not delete: a Windows backup is held
 * open by the process that created it until that process exits, and a crash
 * can strand a staging directory. A file a live Fang still holds open is
 * skipped rather than failed on.
 */
async function removeStaleUpdateFiles(
  dir: string,
  binaryName: string,
): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return // Unreadable install directory; the swap below reports why.
  }
  const prefixes = ['.fang-update-', `${binaryName}.old.`]
  for (const entry of entries) {
    if (!prefixes.some(prefix => entry.startsWith(prefix))) {
      continue
    }
    await unlink(join(dir, entry)).catch(() => {})
  }
}

async function replaceRunningBinary(
  stagedPath: string,
  targetPath: string,
): Promise<void> {
  if (process.platform !== 'win32') {
    // The running image keeps its inode, so the swap is atomic and the
    // staged file simply takes the target's name.
    await chmod(stagedPath, 0o755)
    await rename(stagedPath, targetPath)
    return
  }

  // Windows locks a running exe against replacement but allows rename, so
  // move it aside first and put it back if the swap fails.
  const asidePath = `${targetPath}.old.${Date.now()}`
  await rename(targetPath, asidePath)
  try {
    await rename(stagedPath, targetPath)
  } catch (error) {
    try {
      await rename(asidePath, targetPath)
    } catch (restoreError) {
      throw new Error(
        `Update failed and ${targetPath} could not be restored: ${restoreError}`,
      )
    }
    throw error
  }
  // The aside copy stays until this process exits; removeStaleUpdateFiles
  // clears it on the next update.
}

/**
 * Checks GitHub for a newer release and, when there is one, replaces the
 * running binary with it.
 *
 * Returns `latestVersion: null` when the check could not run, and
 * `lockFailed` when another Fang already holds the update lock; only a
 * completed swap reports `wasUpdated`.
 */
export async function updateReleaseInstall(
  channel: ReleaseChannel,
): Promise<ReleaseUpdateResult> {
  if (!isInBundledMode()) {
    // A source run execs bun and an npm run execs node; replacing either
    // would clobber the runtime instead of Fang.
    return { latestVersion: null, wasUpdated: false }
  }

  const release = await fetchLatestRelease(channel)
  if (!release) {
    return { latestVersion: null, wasUpdated: false }
  }

  if (gte(MACRO.VERSION, release.version)) {
    return { latestVersion: release.version, wasUpdated: false }
  }

  if (!(await acquireLock())) {
    return {
      latestVersion: release.version,
      wasUpdated: false,
      lockFailed: true,
    }
  }

  try {
    await installRelease(release)
    return { latestVersion: release.version, wasUpdated: true }
  } finally {
    await releaseLock()
  }
}

async function installRelease(release: LatestRelease): Promise<void> {
  const os = releaseOs()
  const arch = process.arch
  if (!os || (arch !== 'x64' && arch !== 'arm64')) {
    throw new Error(
      `No published Fang build for ${process.platform}-${process.arch}`,
    )
  }

  const target = resolveReleaseTarget({
    os,
    arch,
    isMusl: os === 'linux' && envDynamic.isMuslEnvironment(),
  })
  const assetName = getReleaseAssetName(target)
  const baseUrl = `${GITHUB}/${getReleaseRepo()}/releases/download/${release.tag}`

  const binaryPath = process.execPath
  const installDir = dirname(binaryPath)
  await removeStaleUpdateFiles(installDir, basename(binaryPath))

  // Stage beside the target: a rename across volumes fails with EXDEV, and
  // this directory is the one volume the swap has to write to anyway.
  const stagingDir = await mkdtemp(join(installDir, '.fang-update-'))
  try {
    const archivePath = join(stagingDir, assetName)
    await download(`${baseUrl}/${assetName}`, archivePath)
    await verifyChecksum(`${baseUrl}/SHA256SUMS`, archivePath, assetName)

    // bsdtar (macOS, Windows) and GNU tar (Linux) both auto-detect the
    // compression, and bsdtar reads the zip archives too.
    await execa('tar', ['-xf', archivePath, '-C', stagingDir])

    const stagedBinary = join(stagingDir, releaseBinaryName())
    if (!existsSync(stagedBinary)) {
      throw new Error(`${releaseBinaryName()} not found in ${assetName}`)
    }
    await replaceRunningBinary(stagedBinary, binaryPath)
    logForDebugging(`Updated ${binaryPath} to ${release.version} (${target})`)
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}
