/**
 * RepoMap: a bounded, cached inventory of a repository's source files with
 * their top-level declarations.
 *
 * The map is built from a deterministic directory walk (never `git`, never an
 * external process), so it works in bare checkouts, worktrees and non-git
 * directories alike. Output is spread across directories rather than taken
 * alphabetically, and is capped by both file count and characters.
 */

import { readdir, readFile, stat } from 'fs/promises'
import { basename, dirname, extname, join, relative } from 'path'
import {
  countLines,
  detectLanguage,
  extractSymbols,
} from './extract.js'

export type RepoMapEntry = {
  /** Path relative to the map root, POSIX separators. */
  path: string
  lines: number
  symbols: string[]
}

export type RepoMapResult = {
  root: string
  entries: RepoMapEntry[]
  /** Source/manifest files discovered under the root (before query filter). */
  scannedFiles: number
  /** Files left after the query filter. */
  matchedFiles: number
  /** matchedFiles - entries.length */
  omittedFiles: number
  /** Model-facing rendering, already inside the character budget. */
  text: string
}

export type RepoMapOptions = {
  root: string
  query?: string
  maxFiles?: number
  maxChars?: number
  refresh?: boolean
  signal?: AbortSignal
  /** Return true to exclude a file (permission deny rules, generated output). */
  shouldSkip?: (absolutePath: string) => boolean
}

export const DEFAULT_MAX_FILES = 200
export const MAX_MAX_FILES = 1_000
export const DEFAULT_MAX_CHARS = 10_000
export const MIN_MAX_CHARS = 2_000
export const MAX_MAX_CHARS = 40_000

const MAX_FILE_BYTES = 512 * 1024
const MAX_WALK_DEPTH = 16
const MAX_WALKED_FILES = 50_000
const FILES_PER_DIRECTORY = 10
const CACHE_TTL_MS = 30_000
const MAX_RENDERED_SYMBOLS_CHARS = 240

/**
 * Directories that never hold hand-written source worth mapping. Build output
 * and dependency trees dominate file counts and would crowd out real code.
 */
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.bzr',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.turbo',
  '.parcel-cache',
  '.cache',
  '.npm',
  '.yarn',
  '.pnpm-store',
  '.venv',
  'venv',
  'env',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.idea',
  '.gradle',
  '.terraform',
  '.serverless',
  '.angular',
  'vendor',
  'Pods',
  'DerivedData',
  'bin',
  'obj',
  'tmp',
  'temp',
  'logs',
])

const MANIFEST_BASENAMES = new Set([
  'package.json',
  'tsconfig.json',
  'jsconfig.json',
  'bunfig.toml',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'requirements.txt',
  'pipfile',
  'cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'gemfile',
  'composer.json',
  'makefile',
  'cmakelists.txt',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'mix.exs',
  'pubspec.yaml',
  'package.swift',
])

const MANIFEST_EXTENSIONS = new Set(['.csproj', '.fsproj', '.vbproj', '.sln'])

const ENTRY_BASENAMES = new Set([
  'index',
  'main',
  'mod',
  'lib',
  '__init__',
  'app',
  'server',
  'cli',
])

type Candidate = {
  /** Absolute path on disk. */
  path: string
  /** Path relative to the map root, POSIX separators. */
  relative: string
}

type CacheEntry = {
  at: number
  files: Candidate[]
}

const walkCache = new Map<string, CacheEntry>()

/** Test hook: drop every cached walk. */
export function clearRepoMapCache(): void {
  walkCache.clear()
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function isRootReadme(name: string, directoryDepth: number): boolean {
  return directoryDepth === 0 && /^readme(?:\.[a-z0-9]+)?$/i.test(name)
}

function isCandidateFile(name: string, directoryDepth: number): boolean {
  const lower = name.toLowerCase()
  if (MANIFEST_BASENAMES.has(lower)) return true
  if (MANIFEST_EXTENSIONS.has(extname(lower))) return true
  if (isRootReadme(name, directoryDepth)) return true
  return detectLanguage(name) !== 'other'
}

async function walkSourceFiles(
  root: string,
  signal: AbortSignal | undefined,
): Promise<Candidate[]> {
  const files: Candidate[] = []
  const stack: Array<{ dir: string; depth: number }> = [
    { dir: root, depth: 0 },
  ]

  while (stack.length > 0) {
    signal?.throwIfAborted()
    const { dir, depth } = stack.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      // Unreadable directory (permissions, race): skip it, keep the map.
      continue
    }
    entries.sort((a, b) => compareStrings(a.name, b.name))

    for (const entry of entries) {
      if (files.length >= MAX_WALKED_FILES) return files
      // Symlinks are ignored: they can cycle and escape the root.
      if (entry.isDirectory()) {
        if (depth < MAX_WALK_DEPTH && !SKIP_DIRECTORIES.has(entry.name)) {
          stack.push({ dir: join(dir, entry.name), depth: depth + 1 })
        }
        continue
      }
      if (!entry.isFile()) continue
      if (!isCandidateFile(entry.name, depth)) continue
      const absolute = join(dir, entry.name)
      files.push({
        path: absolute,
        relative: toPosix(relative(root, absolute)),
      })
    }
  }

  return files
}

function matchQuery(candidate: Candidate, query: string): boolean {
  return candidate.relative.toLowerCase().includes(query)
}

/** Files that anchor a directory: manifests, entry points, READMEs first. */
function directoryRank(name: string): number {
  const lower = name.toLowerCase()
  if (lower.startsWith('readme')) return 0
  if (MANIFEST_BASENAMES.has(lower) || MANIFEST_EXTENSIONS.has(extname(lower)))
    return 1
  const stem = (() => {
    const dot = lower.lastIndexOf('.')
    return dot === -1 ? lower : lower.slice(0, dot)
  })()
  if (ENTRY_BASENAMES.has(stem) || ENTRY_BASENAMES.has(lower)) return 2
  return 3
}

function compareWithinDirectory(a: Candidate, b: Candidate): number {
  const rankA = directoryRank(basename(a.path))
  const rankB = directoryRank(basename(b.path))
  if (rankA !== rankB) return rankA - rankB
  return compareStrings(a.relative, b.relative)
}

/**
 * Round-robin across directories so a 200-file budget covers the whole tree
 * instead of the first alphabetically sorted subtree. Each directory is capped
 * at FILES_PER_DIRECTORY within the map.
 */
function selectCandidates(
  candidates: readonly Candidate[],
  maxFiles: number,
): Candidate[] {
  const byDirectory = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    const directory = toPosix(dirname(candidate.relative))
    const bucket = byDirectory.get(directory)
    if (bucket === undefined) byDirectory.set(directory, [candidate])
    else bucket.push(candidate)
  }

  const directories = Array.from(byDirectory.keys()).sort(compareStrings)
  for (const directory of directories) {
    byDirectory.get(directory)!.sort(compareWithinDirectory)
  }

  const selected: Candidate[] = []
  const rounds = Math.min(FILES_PER_DIRECTORY, maxFiles)
  for (let round = 0; round < rounds; round++) {
    for (const directory of directories) {
      const bucket = byDirectory.get(directory)!
      if (round >= bucket.length) continue
      selected.push(bucket[round]!)
      if (selected.length >= maxFiles) {
        return selected.sort((a, b) => compareStrings(a.relative, b.relative))
      }
    }
  }
  return selected.sort((a, b) => compareStrings(a.relative, b.relative))
}

function entryDirectory(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

function directoryDepth(directory: string): number {
  return directory === '' ? 0 : directory.split('/').length
}

/**
 * Display order: shallow directories first, then alphabetical. `sort` is
 * stable, so files inside one directory keep their rank order (entry points
 * and manifests before other files). Trimming the tail then drops the deepest
 * corners of the tree first.
 */
function compareForDisplay(a: RepoMapEntry, b: RepoMapEntry): number {
  const directoryA = entryDirectory(a.path)
  const directoryB = entryDirectory(b.path)
  const depth = directoryDepth(directoryA) - directoryDepth(directoryB)
  if (depth !== 0) return depth
  return compareStrings(directoryA, directoryB)
}

function renderSymbols(symbols: readonly string[]): string {
  if (symbols.length === 0) return ''
  let joined = ''
  for (const symbol of symbols) {
    const next = joined.length === 0 ? symbol : `${joined}, ${symbol}`
    if (next.length > MAX_RENDERED_SYMBOLS_CHARS) {
      return joined.length === 0 ? `${next.slice(0, MAX_RENDERED_SYMBOLS_CHARS)}…` : `${joined}…`
    }
    joined = next
  }
  return joined
}

function entryLine(entry: RepoMapEntry): string {
  const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
  const symbols = renderSymbols(entry.symbols)
  return symbols.length === 0
    ? `  ${name} (${entry.lines}L)`
    : `  ${name} (${entry.lines}L): ${symbols}`
}

function renderBlocks(entries: readonly RepoMapEntry[]): string[] {
  const blocks: string[] = []
  let currentDirectory: string | null = null
  for (const entry of entries) {
    const slash = entry.path.lastIndexOf('/')
    const directory = slash === -1 ? '.' : entry.path.slice(0, slash)
    if (directory !== currentDirectory) {
      blocks.push(`\n${directory === '.' ? './' : `${directory}/`}`)
      currentDirectory = directory
    }
    blocks.push(entryLine(entry))
  }
  return blocks
}

function render(
  root: string,
  entries: readonly RepoMapEntry[],
  scannedFiles: number,
  matchedFiles: number,
): string {
  const header =
    entries.length === 0
      ? matchedFiles === 0
        ? `Repo map: ${root} — no matching source files.`
        : `Repo map: ${root} — ${scannedFiles} files scanned, showing 0 of ${matchedFiles} matching.`
      : `Repo map: ${root} — ${scannedFiles} files scanned, showing ${entries.length}${matchedFiles !== scannedFiles ? ` of ${matchedFiles} matching` : ''}.`
  const lines = [header, ...renderBlocks(entries)]
  const omitted = matchedFiles - entries.length
  if (omitted > 0) {
    lines.push(
      '',
      `[+${omitted} more file(s) not shown. Narrow with query/path, or raise max_files.]`,
    )
  }
  lines.push('', 'Symbols are top-level declarations only (heuristic).')
  return lines.join('\n')
}

function fitEntries(
  root: string,
  entries: readonly RepoMapEntry[],
  scannedFiles: number,
  matchedFiles: number,
  maxChars: number,
): { entries: RepoMapEntry[]; text: string } {
  let kept = entries.slice()
  for (;;) {
    const text = render(root, kept, scannedFiles, matchedFiles)
    if (text.length <= maxChars || kept.length === 0) {
      return { entries: kept, text }
    }
    kept = kept.slice(0, -1)
  }
}

/**
 * Build the repo map. The directory walk is cached per root for 30s; file
 * contents are re-read on every call so edits and additions show up.
 */
export async function buildRepoMap(
  options: RepoMapOptions,
): Promise<RepoMapResult> {
  const maxFiles = Math.max(
    1,
    Math.min(options.maxFiles ?? DEFAULT_MAX_FILES, MAX_MAX_FILES),
  )
  const maxChars = Math.max(
    MIN_MAX_CHARS,
    Math.min(options.maxChars ?? DEFAULT_MAX_CHARS, MAX_MAX_CHARS),
  )

  const cached = walkCache.get(options.root)
  let files: Candidate[]
  if (
    !options.refresh &&
    cached !== undefined &&
    Date.now() - cached.at < CACHE_TTL_MS
  ) {
    files = cached.files
  } else {
    files = await walkSourceFiles(options.root, options.signal)
    walkCache.set(options.root, { at: Date.now(), files })
  }

  const query = options.query?.trim().toLowerCase() ?? ''
  const matched =
    query.length === 0 ? files : files.filter(file => matchQuery(file, query))

  const selected = selectCandidates(matched, maxFiles)

  const entries: RepoMapEntry[] = []
  for (const candidate of selected) {
    options.signal?.throwIfAborted()
    if (options.shouldSkip?.(candidate.path) === true) continue
    try {
      const stats = await stat(candidate.path)
      if (!stats.isFile() || stats.size > MAX_FILE_BYTES) continue
      const content = await readFile(candidate.path, 'utf8')
      entries.push({
        path: candidate.relative,
        lines: countLines(content),
        symbols: extractSymbols(candidate.path, content),
      })
    } catch {
      // File disappeared or is unreadable since the walk: omit it.
    }
  }

  const summary = {
    root: options.root,
    scannedFiles: files.length,
    matchedFiles: matched.length,
  }
  entries.sort(compareForDisplay)
  const fitted = fitEntries(
    options.root,
    entries,
    files.length,
    matched.length,
    maxChars,
  )

  return {
    ...summary,
    entries: fitted.entries,
    omittedFiles: matched.length - fitted.entries.length,
    text: fitted.text,
  }
}
