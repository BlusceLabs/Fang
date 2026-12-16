/**
 * Parser and applier for the `*** Begin Patch` grammar.
 *
 * A single patch can add, delete, update and move several files. Parsing is
 * pure; applying a hunk to file content is deterministic and throws a
 * descriptive error when the expected lines cannot be found.
 */

export type UpdateFileChunk = {
  oldLines: string[]
  newLines: string[]
  changeContext?: string
  endOfFile?: boolean
}

export type PatchHunk =
  | { type: 'add'; path: string; contents: string }
  | { type: 'delete'; path: string }
  | {
      type: 'update'
      path: string
      movePath?: string
      chunks: UpdateFileChunk[]
    }

export type ParsePatchResult =
  | { ok: true; hunks: PatchHunk[] }
  | { ok: false; message: string }

class PatchParseError extends Error {}

function invalidHunk(line: string, lineNumber: number, reason?: string): never {
  if (reason) {
    throw new PatchParseError(
      `Invalid hunk at line ${lineNumber}: ${reason}`,
    )
  }
  throw new PatchParseError(
    `Invalid hunk at line ${lineNumber}: '${line}' is not a valid hunk header. ` +
      "Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'",
  )
}

function isBoundary(line: string): boolean {
  return (
    line === '*** End Patch' ||
    line.startsWith('*** Add File: ') ||
    line.startsWith('*** Delete File: ') ||
    line.startsWith('*** Update File: ')
  )
}

function stripHeredoc(input: string): string {
  const match = input.match(/^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/)
  return match?.[3] ?? input
}

function parseAdd(
  lines: readonly string[],
  start: number,
  end: number,
  path: string,
): { content: string; next: number } {
  const content: string[] = []
  let index = start
  while (index < end && !isBoundary(lines[index]!.trim())) {
    const line = lines[index]!
    if (!line.startsWith('+')) {
      invalidHunk(
        line.trim(),
        index + 1,
        `Invalid Add File line for '${path}': expected a line starting with '+', got '${line.trim()}'`,
      )
    }
    content.push(`${line.slice(1)}\n`)
    index++
  }
  return { content: content.join(''), next: index }
}

function parseUpdate(
  lines: readonly string[],
  start: number,
  end: number,
  path: string,
  hunkLine: number,
): { chunks: UpdateFileChunk[]; next: number } {
  const chunks: UpdateFileChunk[] = []
  let index = start
  let afterEndOfFile = false
  while (index < end) {
    const line = lines[index]!
    const updateLine = line.trimEnd()
    if (afterEndOfFile) {
      if (updateLine === '') {
        index++
        continue
      }
      if (updateLine === '@@' || updateLine.startsWith('@@ ')) {
        afterEndOfFile = false
      } else if (isBoundary(updateLine)) {
        break
      } else {
        invalidHunk(
          line,
          index + 1,
          `Expected update hunk to start with a @@ context marker, got: '${line}'`,
        )
      }
    }
    if (updateLine === '*** End of File') {
      const chunk = chunks.at(-1)
      if (chunk && chunk.oldLines.length === 0 && chunk.newLines.length === 0) {
        invalidHunk(updateLine, index + 1, 'Update hunk does not contain any lines')
      }
      if (chunk) {
        chunk.endOfFile = true
        afterEndOfFile = true
      }
      index++
      continue
    }
    if (isBoundary(updateLine)) break
    if (updateLine === '@@' || updateLine.startsWith('@@ ')) {
      const previous = chunks.at(-1)
      if (previous && previous.oldLines.length === 0 && previous.newLines.length === 0) {
        invalidHunk(
          line,
          index + 1,
          `Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`,
        )
      }
      chunks.push({
        oldLines: [],
        newLines: [],
        ...(updateLine === '@@'
          ? {}
          : { changeContext: updateLine.slice('@@ '.length) }),
      })
      index++
      continue
    }
    if (chunks.length === 0) chunks.push({ oldLines: [], newLines: [] })
    const chunk = chunks.at(-1)!
    if (line === '') {
      chunk.oldLines.push('')
      chunk.newLines.push('')
      index++
      continue
    }
    if (line.startsWith(' ')) {
      chunk.oldLines.push(line.slice(1))
      chunk.newLines.push(line.slice(1))
      index++
      continue
    }
    if (line.startsWith('-')) {
      chunk.oldLines.push(line.slice(1))
      index++
      continue
    }
    if (line.startsWith('+')) {
      chunk.newLines.push(line.slice(1))
      index++
      continue
    }
    const populated = chunk.oldLines.length > 0 || chunk.newLines.length > 0
    invalidHunk(
      line,
      index + 1,
      populated
        ? `Expected update hunk to start with a @@ context marker, got: '${line}'`
        : `Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`,
    )
  }
  if (chunks.length === 0) {
    invalidHunk(
      lines[hunkLine]!.trim(),
      hunkLine + 1,
      `Update file hunk for path '${path}' is empty`,
    )
  }
  const last = chunks.at(-1)!
  if (last.oldLines.length === 0 && last.newLines.length === 0) {
    const line = lines[index]?.trim() ?? '*** End Patch'
    invalidHunk(
      line,
      index + 1,
      line === '*** End Patch'
        ? 'Update hunk does not contain any lines'
        : `Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`,
    )
  }
  return { chunks, next: index }
}

/** Parse a complete patch envelope into file hunks. */
export function parsePatch(patchText: string): ParsePatchResult {
  if (!patchText.trim()) {
    return { ok: false, message: 'patchText is required' }
  }
  const lines = stripHeredoc(patchText.trim())
    .split('\n')
    .map(line => (line.endsWith('\r') ? line.slice(0, -1) : line))
  const begin = lines[0]?.trim() === '*** Begin Patch' ? 0 : -1
  const end = lines.at(-1)?.trim() === '*** End Patch' ? lines.length - 1 : -1
  if (begin === -1) {
    return {
      ok: false,
      message: "The first line of the patch must be '*** Begin Patch'",
    }
  }
  if (end === -1 || begin >= end) {
    return {
      ok: false,
      message: "The last line of the patch must be '*** End Patch'",
    }
  }

  try {
    const hunks: PatchHunk[] = []
    let index = begin + 1
    while (index < end) {
      const line = lines[index]!
      const header = line.trim()
      if (
        index === begin + 1 &&
        header.startsWith('*** Environment ID:') &&
        header.slice('*** Environment ID:'.length).trim()
      ) {
        index++
        continue
      }
      if (header.startsWith('*** Add File: ')) {
        const path = header.slice('*** Add File: '.length).trim()
        if (!path) invalidHunk(header, index + 1, 'Add File path must not be empty')
        const parsed = parseAdd(lines, index + 1, end, path)
        hunks.push({ type: 'add', path, contents: parsed.content })
        index = parsed.next
        continue
      }
      if (header.startsWith('*** Delete File: ')) {
        const path = header.slice('*** Delete File: '.length).trim()
        if (!path) invalidHunk(header, index + 1, 'Delete File path must not be empty')
        const next = lines[index + 1]?.trim()
        if (index + 1 < end && next !== undefined && !isBoundary(next)) {
          invalidHunk(
            next,
            index + 2,
            next.startsWith('*** ')
              ? undefined
              : `Unexpected line after Delete File '${path}': '${next}'. Delete hunks do not contain body lines`,
          )
        }
        hunks.push({ type: 'delete', path })
        index++
        continue
      }
      if (header.startsWith('*** Update File: ')) {
        const path = header.slice('*** Update File: '.length).trim()
        if (!path) invalidHunk(header, index + 1, 'Update File path must not be empty')
        let next = index + 1
        while (lines[next]?.trimEnd() === '*** End of File') next++
        const move = lines[next]?.trimEnd()
        let movePath: string | undefined
        if (move === '*** Move to:' || move?.startsWith('*** Move to: ')) {
          movePath = move.slice('*** Move to: '.length).trim()
          if (!movePath) {
            invalidHunk(
              lines[next]!.trim(),
              next + 1,
              `Move destination for '${path}' must not be empty`,
            )
          }
          next++
        }
        const parsed = parseUpdate(lines, next, end, path, index)
        hunks.push({
          type: 'update',
          path,
          ...(movePath === undefined ? {} : { movePath }),
          chunks: parsed.chunks,
        })
        index = parsed.next
        continue
      }
      invalidHunk(header, index + 1)
    }
    if (hunks.length === 0) {
      return { ok: false, message: 'patch rejected: empty patch' }
    }
    return { ok: true, hunks }
  } catch (error) {
    if (error instanceof PatchParseError) {
      return { ok: false, message: error.message }
    }
    throw error
  }
}

function splitBom(text: string): { text: string; bom: boolean } {
  return text.startsWith('\uFEFF')
    ? { text: text.slice(1), bom: true }
    : { text, bom: false }
}

function normalizeForMatch(value: string): string {
  return value
    .normalize('NFC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')
}

type Comparator = (left: string, right: string) => boolean

const exact: Comparator = (left, right) => left === right
const rstrip: Comparator = (left, right) => left.trimEnd() === right.trimEnd()
const trim: Comparator = (left, right) => left.trim() === right.trim()
const normalized: Comparator = (left, right) =>
  normalizeForMatch(left.trim()) === normalizeForMatch(right.trim())

const COMPARATORS: readonly Comparator[] = [exact, rstrip, trim, normalized]

function matchesAt(
  lines: readonly string[],
  pattern: readonly string[],
  offset: number,
  compare: Comparator,
): boolean {
  return pattern.every((line, index) => compare(lines[offset + index]!, line))
}

function seek(
  lines: readonly string[],
  pattern: readonly string[],
  start: number,
  eof = false,
): number {
  if (pattern.length === 0) return -1
  if (eof) {
    const offset = lines.length - pattern.length
    if (offset < start) return -1
    for (const compare of COMPARATORS) {
      if (matchesAt(lines, pattern, offset, compare)) return offset
    }
    return -1
  }
  for (const compare of COMPARATORS) {
    for (let offset = start; offset <= lines.length - pattern.length; offset++) {
      if (matchesAt(lines, pattern, offset, compare)) return offset
    }
  }
  return -1
}

type Replacement = {
  start: number
  remove: number
  insert: string[]
}

function computeReplacements(
  lines: readonly string[],
  path: string,
  chunks: readonly UpdateFileChunk[],
): Replacement[] {
  const replacements: Replacement[] = []
  let lineIndex = 0
  for (const chunk of chunks) {
    if (chunk.changeContext) {
      const context = seek(lines, [chunk.changeContext], lineIndex)
      if (context === -1) {
        throw new Error(
          `Failed to find context '${chunk.changeContext}' in ${path}`,
        )
      }
      lineIndex = context + 1
    }
    if (chunk.oldLines.length === 0) {
      replacements.push({
        start: lines.length,
        remove: 0,
        insert: chunk.newLines,
      })
      continue
    }
    let oldLines = chunk.oldLines
    let newLines = chunk.newLines
    let found = seek(lines, oldLines, lineIndex, chunk.endOfFile === true)
    if (found === -1 && oldLines.at(-1) === '') {
      oldLines = oldLines.slice(0, -1)
      if (newLines.at(-1) === '') newLines = newLines.slice(0, -1)
      found = seek(lines, oldLines, lineIndex, chunk.endOfFile === true)
    }
    if (found === -1 && chunk.oldLines.every(line => line === '')) {
      const expected =
        chunk.oldLines.length === 1
          ? 'an expected blank line'
          : `${chunk.oldLines.length} consecutive blank lines`
      throw new Error(`Failed to find ${expected} in ${path}`)
    }
    if (found === -1) {
      throw new Error(
        `Failed to find expected lines in ${path}:\n${chunk.oldLines.join('\n')}`,
      )
    }
    replacements.push({
      start: found,
      remove: oldLines.length,
      insert: [...newLines],
    })
    lineIndex = found + oldLines.length
  }
  return replacements.sort((left, right) => left.start - right.start)
}

/**
 * Apply update chunks to `original` (LF-normalized content).
 * Throws an Error describing the first hunk that could not be located.
 */
export function deriveUpdate(
  path: string,
  chunks: readonly UpdateFileChunk[],
  original: string,
): string {
  const source = splitBom(original)
  const lines = source.text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const replacements = computeReplacements(lines, path, chunks)
  for (const replacement of [...replacements].reverse()) {
    lines.splice(replacement.start, replacement.remove, ...replacement.insert)
  }
  // Restore exactly one terminating newline after the split removed it.
  lines.push('')
  const next = splitBom(lines.join('\n'))
  return `${source.bom || next.bom ? '\uFEFF' : ''}${next.text}`
}
