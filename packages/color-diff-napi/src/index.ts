/**
 * Local TypeScript implementation of `color-diff-napi`.
 *
 * The published package is an empty placeholder, so this provides the API the
 * CLI uses: ANSI-colored rendering of unified diff hunks (`ColorDiff`) and
 * whole files (`ColorFile`), plus `getSyntaxTheme`. Rendering is pure JS with
 * basic ANSI styling and a gutter matching the expected layout:
 *   marker(1) + space + right-aligned line number + space
 */

// ── Types ────────────────────────────────────────────────────────────────

export interface StructuredPatchHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export interface SyntaxTheme {
  theme: string
  source?: string
}

// ── ANSI helpers ─────────────────────────────────────────────────────────

const RESET = '\x1b[0m'
const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const CYAN = '\x1b[36m'
const DIM = '\x1b[2m'

function paint(text: string, color: string, dim: boolean): string {
  if (dim) return `${DIM}${text}${RESET}`
  return `${color}${text}${RESET}`
}

// ── ColorDiff ────────────────────────────────────────────────────────────

/**
 * Render a diff hunk with a gutter and colored +/- lines.
 * `render` returns one string per diff line, or null when there is nothing
 * to render.
 */
export class ColorDiff {
  private readonly patch: StructuredPatchHunk
  private readonly firstLine: string | null
  private readonly filePath: string
  private readonly fileContent: string | null

  constructor(
    patch: StructuredPatchHunk,
    firstLine: string | null,
    filePath: string,
    fileContent: string | null,
  ) {
    this.patch = patch
    this.firstLine = firstLine
    this.filePath = filePath
    this.fileContent = fileContent
  }

  render(theme: string, width: number, dim: boolean): string[] | null {
    void theme
    void this.filePath
    void this.fileContent
    const lines = this.patch?.lines ?? []
    if (lines.length === 0) return null

    const maxLineNumber = Math.max(
      this.patch.oldStart + this.patch.oldLines - 1,
      this.patch.newStart + this.patch.newLines - 1,
      1,
    )
    const digits = String(maxLineNumber).length

    let oldLine = this.patch.oldStart
    let newLine = this.patch.newStart
    const out: string[] = []

    for (const raw of lines) {
      const marker = raw[0] ?? ' '
      const content = raw.slice(1)
      let number: number
      if (marker === '-') {
        number = oldLine++
      } else if (marker === '+') {
        number = newLine++
      } else {
        number = newLine
        oldLine++
        newLine++
      }

      const gutter = `${marker} ${String(number).padStart(digits, ' ')} `
      const body =
        marker === '-'
          ? paint(content, RED, dim)
          : marker === '+'
            ? paint(content, GREEN, dim)
            : marker === '@'
              ? paint(content, CYAN, dim)
              : content
      out.push(`${gutter}${body}`.slice(0, Math.max(width, gutter.length)))
    }

    if (this.firstLine && out.length === 0) out.push(this.firstLine)
    return out
  }
}

// ── ColorFile ────────────────────────────────────────────────────────────

/**
 * Render a whole file as lines. Syntax coloring is intentionally minimal
 * (plain text) in this local build.
 */
export class ColorFile {
  private readonly code: string
  private readonly filePath: string

  constructor(code: string, filePath: string) {
    this.code = code
    this.filePath = filePath
  }

  render(theme: string, width: number, dim: boolean): string[] {
    void theme
    void width
    void dim
    void this.filePath
    // Split on newlines, dropping the trailing empty line for a file that
    // ends with a newline.
    const lines = this.code.split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    return lines
  }
}

// ── Syntax theme ────────────────────────────────────────────────────────

/** Resolve the syntax theme for a UI theme name. */
export function getSyntaxTheme(themeName: string): SyntaxTheme | null {
  if (!themeName) return null
  return { theme: themeName, source: 'local' }
}
