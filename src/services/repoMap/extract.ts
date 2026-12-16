/**
 * Heuristic, dependency-free extraction of top-level declarations from source
 * files. Regex-based on purpose: the repo map is an orientation aid, not a
 * parser. It never executes project code and never fails on syntax errors.
 */

export type FileLanguage =
  | 'typescript'
  | 'python'
  | 'go'
  | 'rust'
  | 'ruby'
  | 'java'
  | 'csharp'
  | 'kotlin'
  | 'php'
  | 'swift'
  | 'c'
  | 'cpp'
  | 'shell'
  | 'lua'
  | 'other'

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, FileLanguage>> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'typescript',
  jsx: 'typescript',
  mjs: 'typescript',
  cjs: 'typescript',
  py: 'python',
  pyi: 'python',
  go: 'go',
  rs: 'rust',
  rb: 'ruby',
  java: 'java',
  cs: 'csharp',
  kt: 'kotlin',
  kts: 'kotlin',
  php: 'php',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  lua: 'lua',
}

export function detectLanguage(filePath: string): FileLanguage {
  const dot = filePath.lastIndexOf('.')
  if (dot === -1 || dot === filePath.length - 1) return 'other'
  const extension = filePath.slice(dot + 1).toLowerCase()
  return LANGUAGE_BY_EXTENSION[extension] ?? 'other'
}

// Top-level declarations start in column zero for these languages.
const COLUMN_ZERO_PATTERNS: Readonly<
  Partial<Record<FileLanguage, readonly RegExp[]>>
> = {
  typescript: [
    /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
    /^export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
    /^(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$]*)/,
  ],
  python: [/^(?:async\s+)?def\s+(\w+)/, /^class\s+(\w+)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?(\w+)/, /^type\s+(\w+)/],
  rust: [
    /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|struct|enum|trait|mod|type)\s+(\w+)/,
  ],
  ruby: [/^(?:def|class|module)\s+([\w:]+[?!=]?)/],
  shell: [/^(?:function\s+)?([A-Za-z_]\w*)\s*\(\)/],
  lua: [/^(?:local\s+)?function\s+([\w.:]+)/],
}

// Class-like declarations may be indented (namespaces, inner classes).
const INDENTED_PATTERNS: Readonly<
  Partial<Record<FileLanguage, readonly RegExp[]>>
> = {
  java: [
    /^\s*(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed)\s+)*(?:class|interface|enum|record)\s+(\w+)/,
  ],
  csharp: [
    /^\s*(?:(?:public|protected|private|internal|static|final|abstract|sealed|partial|readonly)\s+)*(?:class|interface|enum|record|struct)\s+(\w+)/,
  ],
  kotlin: [
    /^\s*(?:(?:public|private|internal|protected|data|sealed|abstract|open|enum|annotation|inner|value)\s+)*(?:class|interface|object|fun)\s+(\w+)/,
  ],
  php: [
    /^\s*(?:(?:abstract|final)\s+)?(?:class|interface|trait|enum)\s+(\w+)/,
    /^\s*(?:(?:public|private|protected|static)\s+)*function\s+(\w+)/,
  ],
  swift: [
    /^\s*(?:(?:public|private|internal|open|final|static|class)\s+)*(?:class|struct|enum|protocol|extension|func)\s+(\w+)/,
  ],
  c: [/^\s*(?:typedef\s+)?(?:struct|enum|union)\s+(\w+)/],
  cpp: [
    /^\s*(?:typedef\s+)?(?:struct|enum|class|union)\s+(\w+)/,
    /^\s*namespace\s+(\w+)/,
  ],
}

const GENERATED_PATH =
  /(?:\.min\.|\.bundle\.|\.generated\.|\.pb\.(?:go|ts|js)$|\.g\.dart$|\.designer\.cs$)/i

export const MAX_SYMBOLS_PER_FILE = 10
const MAX_SYMBOL_NAME_LENGTH = 60
const MAX_SCANNED_LINES = 20_000
const MAX_SCANNED_LINE_LENGTH = 2_000

export function countLines(content: string): number {
  if (content.length === 0) return 0
  let lines = 1
  for (let index = 0; index < content.length; index++) {
    if (content.charCodeAt(index) === 10) lines++
  }
  if (content.charCodeAt(content.length - 1) === 10) lines--
  return lines
}

/**
 * Names of top-level declarations, in source order, deduplicated and capped.
 * Returns an empty array for unsupported or generated files.
 */
export function extractSymbols(filePath: string, content: string): string[] {
  if (GENERATED_PATH.test(filePath)) return []
  if (content.length === 0) return []
  // Binary payloads with a source extension should not be scanned.
  if (content.indexOf('\u0000') !== -1) return []

  const language = detectLanguage(filePath)
  const patterns = [
    ...(COLUMN_ZERO_PATTERNS[language] ?? []),
    ...(INDENTED_PATTERNS[language] ?? []),
  ]
  if (patterns.length === 0) return []

  const symbols: string[] = []
  const seen = new Set<string>()
  const lines = content.split(/\r?\n/)

  for (let index = 0; index < lines.length && index < MAX_SCANNED_LINES; index++) {
    const line = lines[index]!
    if (line.length === 0 || line.length > MAX_SCANNED_LINE_LENGTH) continue

    for (const pattern of patterns) {
      const match = pattern.exec(line)
      const name = match?.[1]
      if (name === undefined || name.length === 0) continue
      if (name.length > MAX_SYMBOL_NAME_LENGTH) break
      if (seen.has(name)) break
      seen.add(name)
      symbols.push(name)
      break
    }

    if (symbols.length >= MAX_SYMBOLS_PER_FILE) break
  }

  return symbols
}
