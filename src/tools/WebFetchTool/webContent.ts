/**
 * Truncate-and-store pipeline for fetched web content (no LLM).
 *
 * Pages at or under the budget are returned whole; larger pages become a
 * head+tail window plus a footer that says how much is shown, where the full
 * text is stored (`cache/web`) and the exact Read call that pages the omitted
 * middle. Inline base64 images become `[IMAGE: alt]` placeholders.
 */
import { createHash } from 'crypto'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { getFangConfigHomeDir } from '../../utils/envUtils.js'
import { logForDebugging } from '../../utils/debug.js'
import { writeTextExclusive } from '../../utils/exclusiveWrite.js'

/** Per-page character budget sent to the model. */
export const DEFAULT_EXTRACT_CHAR_LIMIT = 15_000
/** Ceiling on the full-text file, so a multi-MB page writes bounded bytes. */
export const MAX_STORED_TEXT_CHARS = 2_000_000

const CHAR_LIMIT_FLOOR = 2_000
const CHAR_LIMIT_CEILING = 500_000

/**
 * Clamp a budget to [2k, 500k]: below 2k the truncation footer dominates, and
 * a config typo must not blow up context. Throws for non-numeric input.
 */
export function clampCharLimit(value: number): number {
  return Math.max(CHAR_LIMIT_FLOOR, Math.min(Math.trunc(value), CHAR_LIMIT_CEILING))
}

/** {@link clampCharLimit}, falling back to the default for missing/invalid input. */
export function clampOrDefault(value: unknown): number {
  if (value === null || value === undefined) return DEFAULT_EXTRACT_CHAR_LIMIT
  const parsed = Number(value)
  return Number.isFinite(parsed) ? clampCharLimit(parsed) : DEFAULT_EXTRACT_CHAR_LIMIT
}

const BASE64 = 'A-Za-z0-9+/=\\s'
const MD_IMAGE_DATA_RE = new RegExp(
  `!\\[([^\\]]*)\\]\\(\\s*data:image/[^;]+;base64,[${BASE64}]+\\)`,
  'g',
)
const PAREN_DATA_RE = new RegExp(
  `\\(\\s*data:image/[^;]+;base64,[${BASE64}]+\\)`,
  'g',
)
const BARE_DATA_RE = new RegExp(
  // Contiguous only: whitespace tolerance here would swallow the next word,
  // since its first letter is often a base64 character too. Wrapped payloads
  // are still handled in the markdown/parenthesised forms above.
  `data:image/[^;]+;base64,[A-Za-z0-9+/=]+`,
  'g',
)

/**
 * Replace inline base64 image blobs (token bombs) with `[IMAGE: alt]`
 * placeholders: markdown images (alt kept), parenthesised blobs, and bare
 * `data:image/...;base64,` payloads. Real http(s) markdown image links are
 * left untouched so the agent can still fetch or analyze them.
 */
export function convertBase64ImagesToPlaceholders(text: string): string {
  return text
    .replace(MD_IMAGE_DATA_RE, (_match, alt: string) =>
      alt.trim() ? `[IMAGE: ${alt.trim()}]` : '[IMAGE]',
    )
    .replace(PAREN_DATA_RE, '[IMAGE]')
    .replace(BARE_DATA_RE, '[IMAGE]')
}

function hostSlug(url: string): string {
  try {
    return new URL(url).hostname.replace(/[^a-z0-9.-]+/gi, '-') || 'page'
  } catch {
    return 'page'
  }
}

/**
 * Unambiguous binary file signatures. Only formats that are never a page:
 * HTML, Markdown, JSON and PDF don't start with one.
 */
const MAGIC_SIGNATURES: ReadonlyArray<readonly [string, string]> = [
  ['SQLite format 3', 'SQLite'],
  ['PK\u0003\u0004', 'ZIP'],
  ['\u001f\u008b', 'gzip'],
  ['BZh', 'bzip2'],
  ['\u00fd7zXZ', 'xz'],
  ['7z\u00bc\u00af\u0027\u001c', '7-Zip'],
  ['\u007fELF', 'ELF'],
  ['\u0089PNG', 'PNG'],
  ['\u00ff\u00d8\u00ff', 'JPEG'],
  ['GIF8', 'GIF'],
  ['II*\u0000', 'TIFF'],
  ['MM\u0000*', 'TIFF'],
  ['fLaC', 'FLAC'],
  ['OggS', 'Ogg'],
]

/**
 * The type name of a raw binary payload, or null for text. Backends hand
 * bytes back as text with NULs dropped, so both sides are compared
 * NUL-stripped.
 */
export function binaryPayloadKind(text: string): string | null {
  const head = text.slice(0, 32).replaceAll('\u0000', '')
  for (const [signature, name] of MAGIC_SIGNATURES) {
    const stripped = signature.replaceAll('\u0000', '')
    if (stripped && head.startsWith(stripped)) return name
  }
  return null
}

/**
 * Write the full page under `cache/web`; return the absolute path or null.
 *
 * Best effort: the truncated content is still returned when this fails. The
 * name is deterministic per URL, so a re-extraction replaces the older copy -
 * through an exclusive write that refuses a pre-planted symlink.
 */
export function storeFullText(url: string, content: string): string | null {
  try {
    const cacheDir = join(getFangConfigHomeDir(), 'cache', 'web')
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
    const digest = createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 10)
    const path = join(cacheDir, `${hostSlug(url)}-${digest}.md`)
    const stored =
      content.length > MAX_STORED_TEXT_CHARS
        ? content.slice(0, MAX_STORED_TEXT_CHARS) +
          `\n\n[... stored copy truncated at ${MAX_STORED_TEXT_CHARS.toLocaleString()} chars of ${content.length.toLocaleString()}; re-extract a more specific URL for the rest ...]`
        : content
    writeTextExclusive(path, stored, { private: false, overwrite: true })
    return path
  } catch (error) {
    logForDebugging(
      `Failed to store full web content for ${url}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }
}

export type PreparedContent = { text: string; truncated: boolean }

/**
 * Budget `content` for the model: whole when it fits, else a ~75% head / ~25%
 * tail window cut on line boundaries, with a footer naming the stored full
 * text and the Read call that pages the omitted middle. Deterministic.
 *
 * `store` is injectable for checks; it defaults to {@link storeFullText}.
 */
export function prepareWebContent(
  content: string,
  url: string,
  charLimit: number = DEFAULT_EXTRACT_CHAR_LIMIT,
  store: (url: string, content: string) => string | null = storeFullText,
): PreparedContent {
  const budget = clampOrDefault(charLimit)
  if (content.length <= budget) {
    return { text: content, truncated: false }
  }

  const headBudget = Math.floor(budget * 0.75)
  const tailBudget = budget - headBudget
  let head = content.slice(0, headBudget)
  let tail = content.slice(content.length - tailBudget)
  // Snap both cuts to line boundaries (head back, tail forward) so a line is
  // never sliced in half.
  const headNewline = head.lastIndexOf('\n')
  if (headNewline > headBudget * 0.5) head = head.slice(0, headNewline)
  const tailNewline = tail.indexOf('\n')
  if (tailNewline >= 0 && tailNewline < tailBudget * 0.5) {
    tail = tail.slice(tailNewline + 1)
  }

  const storedPath = store(url, content)
  const divider = '-'.repeat(8)
  const footer = [
    '',
    `${divider} [TRUNCATED] ${divider}`,
    `Showing ${head.length.toLocaleString()} chars (head) + ${tail.length.toLocaleString()} chars (tail) of ${content.length.toLocaleString()} total characters.`,
  ]
  if (storedPath) {
    // Read is 1-indexed; +2 lands on the first line after the shown head.
    const middleStartLine = head.split('\n').length + 2
    footer.push(
      `Full text saved to: ${storedPath}`,
      `To read the omitted middle: Read file_path="${storedPath}" offset=${middleStartLine} limit=200  (the file is the complete page; raise or lower offset to page through it).`,
    )
  } else {
    footer.push(
      'Full text could not be stored; fetch a more specific URL for the complete page.',
    )
  }
  footer.push('-'.repeat(divider.length * 2 + 12))

  return {
    text:
      head +
      '\n\n[... middle omitted - see footer ...]\n\n' +
      tail +
      '\n' +
      footer.join('\n'),
    truncated: true,
  }
}
