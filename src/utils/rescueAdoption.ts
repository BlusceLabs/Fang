/**
 * Adoption of stranded rescue transcripts back into their session files.
 *
 * A rescue file (`<config>/rescue/<session>.jsonl`, written by
 * divertTranscriptJsonl) holds transcript lines whose session file could not
 * be written: the store was replaced or made unwritable under a live process.
 *
 * This heals them: import every line the transcript does not already have
 * (idempotent, by uuid), then ARCHIVE the donor by renaming it - never delete
 * it - and only when a last re-read proves it did not grow during the
 * adoption. A donor that cannot be adopted stays in place for a later pass or
 * manual recovery; nothing is ever claimed as adopted that was not.
 */
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
} from 'fs'
import { dirname, join } from 'path'
import { errorMessage } from './errors.js'

export type RescueAdoptionResult = {
  /** The import itself completed without errors. */
  ok: boolean
  /** Every donor line was imported or already present, and none was malformed. */
  adopted: boolean
  /** The donor was archived. False when it grew during adoption or the rename failed. */
  donorRetired: boolean
  imported: number
  skipped: number
  errors: string[]
}

type DonorLine = {
  raw: string
  uuid: string | null
  parentUuid: string | null
}

function parseDonor(lines: string[]): { entries: DonorLine[]; malformed: number } {
  const entries: DonorLine[] = []
  let malformed = 0
  for (const raw of lines) {
    try {
      const value = JSON.parse(raw) as { uuid?: unknown; parentUuid?: unknown }
      entries.push({
        raw,
        uuid: typeof value.uuid === 'string' ? value.uuid : null,
        parentUuid: typeof value.parentUuid === 'string' ? value.parentUuid : null,
      })
    } catch {
      malformed++
    }
  }
  return { entries, malformed }
}

/**
 * Adopt one rescue file into its transcript.
 *
 * The rescue must continue the transcript: when the transcript has a tail
 * entry, the donor's first chained entry must name it as its parent.
 * Otherwise the donor predates the transcript and appending it would fork
 * the conversation, so nothing is written and nothing is retired.
 */
export function adoptRescueFile(
  rescuePath: string,
  transcriptPath: string,
): RescueAdoptionResult {
  const result: RescueAdoptionResult = {
    ok: false,
    adopted: false,
    donorRetired: false,
    imported: 0,
    skipped: 0,
    errors: [],
  }

  let lines: string[]
  try {
    lines = readFileSync(rescuePath, 'utf8')
      .split('\n')
      .filter(line => line.trim())
  } catch (error) {
    result.errors.push(`read rescue file: ${errorMessage(error)}`)
    return result
  }

  // Existing transcript ids and its chain tail.
  const existing = new Set<string>()
  let tail: string | null = null
  let transcriptEndsWithNewline = true
  try {
    const raw = readFileSync(transcriptPath, 'utf8')
    transcriptEndsWithNewline = raw === '' || raw.endsWith('\n')
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line) as { uuid?: unknown }
        if (typeof entry.uuid === 'string') {
          existing.add(entry.uuid)
          tail = entry.uuid
        }
      } catch {
        // A partial trailing line from a crashed write: ignore it.
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      result.errors.push(`read transcript: ${errorMessage(error)}`)
      return result
    }
    // Missing transcript: the rescue rebuilds it from scratch.
  }

  const { entries, malformed } = parseDonor(lines)
  // Dedupe first: a donor may repeat entries a concurrent writer already
  // landed, and only the pending ones extend the transcript.
  const pending = entries.filter(
    entry => entry.uuid === null || !existing.has(entry.uuid),
  )
  const skipped = entries.length - pending.length
  const firstPending = pending.find(entry => entry.uuid !== null)
  if (
    tail !== null &&
    firstPending &&
    firstPending.parentUuid !== null &&
    firstPending.parentUuid !== tail
  ) {
    result.errors.push(
      `rescue does not continue the transcript (parent ${firstPending.parentUuid}, tail ${tail})`,
    )
    return result
  }

  if (pending.length > 0) {
    try {
      mkdirSync(dirname(transcriptPath), { recursive: true, mode: 0o700 })
      appendFileSync(
        transcriptPath,
        (transcriptEndsWithNewline ? '' : '\n') +
          pending.map(entry => entry.raw).join('\n') +
          '\n',
        { mode: 0o600 },
      )
    } catch (error) {
      result.errors.push(`append transcript: ${errorMessage(error)}`)
      return result
    }
  }
  result.ok = true
  result.imported = pending.length
  result.skipped = skipped

  // Divergence guard: re-read the donor right before retiring it. If it grew
  // since the read above, retiring it would strand the new lines.
  let donorLinesNow: number
  try {
    donorLinesNow = readFileSync(rescuePath, 'utf8')
      .split('\n')
      .filter(line => line.trim()).length
  } catch (error) {
    result.errors.push(`re-read rescue file: ${errorMessage(error)}`)
    return result
  }
  if (donorLinesNow !== lines.length) {
    result.errors.push('rescue file grew during adoption; donor not retired')
    return result
  }
  if (malformed > 0) {
    result.errors.push(`${malformed} unparseable line(s); donor not retired`)
    return result
  }

  result.adopted = true
  // Retire by renaming: archived, never deleted. The adopted suffix keeps it
  // out of later adoption scans and inside the rescue retention sweep.
  const retiredPath = `${rescuePath.replace(/\.jsonl$/i, '')}.${Date.now()}.adopted.jsonl`
  try {
    renameSync(rescuePath, retiredPath)
    result.donorRetired = true
  } catch (error) {
    result.errors.push(`retire donor: ${errorMessage(error)}`)
  }
  return result
}

export type RescueAdoptionSummary = {
  /** Donors fully adopted and retired. */
  adopted: number
  /** Donor lines written into transcripts. */
  imported: number
  /** Donors left in place (stranded, diverged, or failed). */
  kept: number
  errors: number
}

/**
 * Adopt every rescue file that has a transcript somewhere in the projects
 * dir. Files without a transcript stay for manual recovery. Never throws.
 */
export function adoptRescueFiles(dirs: {
  rescueDir: string
  projectsDir: string
}): RescueAdoptionSummary {
  const summary: RescueAdoptionSummary = {
    adopted: 0,
    imported: 0,
    kept: 0,
    errors: 0,
  }

  let names: string[]
  try {
    names = readdirSync(dirs.rescueDir)
  } catch {
    return summary
  }
  let projectDirs: string[]
  try {
    projectDirs = readdirSync(dirs.projectsDir, { withFileTypes: true })
      .filter(dirent => dirent.isDirectory())
      .map(dirent => join(dirs.projectsDir, dirent.name))
  } catch {
    projectDirs = []
  }

  for (const name of names) {
    if (!name.endsWith('.jsonl') || name.includes('.adopted.')) continue
    // Sessions are keyed by file name, so the transcript can live in any
    // project dir (a resumed session moves). Try the most likely candidates
    // first; the chain guard in adoptRescueFile refuses a transcript the
    // donor does not continue, so a wrong guess writes nothing.
    const candidates: Array<{ path: string; mtime: number; size: number }> = []
    for (const projectDir of projectDirs) {
      const candidate = join(projectDir, name)
      try {
        const stats = statSync(candidate)
        candidates.push({ path: candidate, mtime: stats.mtimeMs, size: stats.size })
      } catch {
        // Not in this project dir.
      }
    }
    if (candidates.length === 0) {
      summary.kept++
      continue
    }
    candidates.sort((a, b) => b.mtime - a.mtime || b.size - a.size)

    let outcome: RescueAdoptionResult | undefined
    let last: RescueAdoptionResult | undefined
    for (const candidate of candidates) {
      last = adoptRescueFile(join(dirs.rescueDir, name), candidate.path)
      if (last.ok) {
        outcome = last
        break
      }
    }
    if (!outcome) {
      summary.errors += last?.errors.length ?? 0
      summary.kept++
      continue
    }
    summary.imported += outcome.imported
    summary.errors += outcome.errors.length
    if (outcome.adopted && outcome.donorRetired) {
      summary.adopted++
    } else {
      summary.kept++
    }
  }
  return summary
}
