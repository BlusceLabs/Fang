/**
 * Formatter: runs a project formatter on files after the edit tools change
 * them. Disabled unless `formatter` is set in settings.
 *
 * Built-in definitions run only when their executable is available: a local
 * `node_modules/.bin` shim first, then PATH. Entries in settings can override a
 * built-in or add a custom one, mirroring the behavior of other coding agents.
 *
 * The service never throws: a missing formatter, a non-zero exit or a timeout
 * leaves the edited file untouched and is reported in the result.
 */

import { execa } from 'execa'
import { existsSync } from 'fs'
import { extname, isAbsolute, join, resolve } from 'path'
import { getCwd } from '../../utils/cwd.js'
import { getInitialSettings } from '../../utils/settings/settings.js'
import { whichSync } from '../../utils/which.js'

export type FormatterDefinition = {
  /** Disable this entry. */
  disabled?: boolean
  /** Argument array; `$FILE` is replaced with the file's absolute path. */
  command?: string[]
  /** File extensions this entry handles, including the leading dot. */
  extensions?: string[]
  /** Extra environment variables for the command. */
  environment?: Record<string, string>
}

export type FormatterSettings =
  | boolean
  | Record<string, FormatterDefinition>
  | undefined

export type ResolvedFormatter = {
  name: string
  command: string[]
  extensions: string[]
  environment: Record<string, string>
}

export type FormatResult =
  | { status: 'disabled' }
  | { status: 'no-formatter' }
  | { status: 'formatted'; formatter: string }
  | { status: 'failed'; formatter?: string; error: string }

export type FormatFileOptions = {
  /** Directory used to find project-local formatters and run the command. */
  cwd?: string
  /** Settings override; defaults to the merged settings' `formatter` field. */
  settings?: FormatterSettings
  timeoutMs?: number
  signal?: AbortSignal
}

const JS_TS_EXTENSIONS = [
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
]

/**
 * Built-in formatters, in priority order. Each runs only when its executable
 * is installed, so listing many is cheap. Web and document extensions common
 * to prettier/biome are intentionally left to those entries.
 */
const BUILT_IN_FORMATTERS: Record<
  string,
  { command: string[]; extensions: string[] }
> = {
  gofmt: { command: ['gofmt', '-w', '$FILE'], extensions: ['.go'] },
  mix: { command: ['mix', 'format', '$FILE'], extensions: ['.ex', '.exs'] },
  oxfmt: { command: ['oxfmt', '$FILE'], extensions: JS_TS_EXTENSIONS },
  prettier: {
    command: ['prettier', '--write', '$FILE'],
    extensions: [
      ...JS_TS_EXTENSIONS,
      '.json',
      '.jsonc',
      '.css',
      '.scss',
      '.less',
      '.md',
      '.mdx',
      '.yaml',
      '.yml',
      '.html',
      '.vue',
      '.svelte',
      '.graphql',
      '.gql',
    ],
  },
  biome: {
    command: ['biome', 'format', '--write', '$FILE'],
    extensions: [
      ...JS_TS_EXTENSIONS,
      '.json',
      '.jsonc',
      '.css',
      '.graphql',
    ],
  },
  zig: { command: ['zig', 'fmt', '$FILE'], extensions: ['.zig'] },
  'clang-format': {
    command: ['clang-format', '-i', '$FILE'],
    extensions: ['.c', '.cc', '.cpp', '.h', '.hh', '.hpp'],
  },
  ktlint: { command: ['ktlint', '-F', '$FILE'], extensions: ['.kt', '.kts'] },
  ruff: { command: ['ruff', 'format', '$FILE'], extensions: ['.py', '.pyi'] },
  rubocop: {
    command: ['rubocop', '-a', '--force-exclusion', '$FILE'],
    extensions: ['.rb', '.rake', '.gemspec'],
  },
  dart: { command: ['dart', 'format', '$FILE'], extensions: ['.dart'] },
  terraform: {
    command: ['terraform', 'fmt', '$FILE'],
    extensions: ['.tf', '.tfvars'],
  },
  shfmt: {
    command: ['shfmt', '-w', '$FILE'],
    extensions: ['.sh', '.bash'],
  },
  nixfmt: { command: ['nixfmt', '$FILE'], extensions: ['.nix'] },
  rustfmt: { command: ['rustfmt', '$FILE'], extensions: ['.rs'] },
}

function normalizeExtensions(extensions: readonly string[]): string[] {
  return extensions.map(extension =>
    (extension.startsWith('.') ? extension : `.${extension}`).toLowerCase(),
  )
}

/**
 * Merge settings over the built-ins: `true` enables the built-ins, `false` or
 * unset disables everything, and an object enables the built-ins with per-name
 * overrides plus any custom entries that define both command and extensions.
 */
export function resolveFormatters(
  settings: FormatterSettings,
): ResolvedFormatter[] {
  if (settings === undefined || settings === false) return []
  const overrides = settings === true ? {} : settings
  const formatters: ResolvedFormatter[] = []

  for (const [name, definition] of Object.entries(BUILT_IN_FORMATTERS)) {
    const override = overrides[name]
    if (override?.disabled === true) continue
    formatters.push({
      name,
      command: override?.command ?? definition.command,
      extensions: normalizeExtensions(
        override?.extensions ?? definition.extensions,
      ),
      environment: override?.environment ?? {},
    })
  }

  for (const [name, override] of Object.entries(overrides)) {
    if (name in BUILT_IN_FORMATTERS) continue
    if (override.disabled === true) continue
    if (!override.command?.length || !override.extensions?.length) continue
    formatters.push({
      name,
      command: override.command,
      extensions: normalizeExtensions(override.extensions),
      environment: override.environment ?? {},
    })
  }

  return formatters
}

/** Project-local shim first, then PATH. */
export function resolveFormatterExecutable(
  command: string,
  cwd: string,
): string | null {
  const extensions =
    process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const extension of extensions) {
    const candidate = join(cwd, 'node_modules', '.bin', `${command}${extension}`)
    if (existsSync(candidate)) return candidate
  }
  return whichSync(command)
}

/**
 * Run the first matching formatter that is installed on `filePath`.
 * Never throws.
 */
export async function formatFile(
  filePath: string,
  options: FormatFileOptions = {},
): Promise<FormatResult> {
  try {
    const settings =
      options.settings ?? getInitialSettings().formatter
    const formatters = resolveFormatters(settings as FormatterSettings)
    if (formatters.length === 0) return { status: 'disabled' }

    const cwd = options.cwd ?? getCwd()
    const absolutePath = isAbsolute(filePath)
      ? filePath
      : resolve(cwd, filePath)
    const extension = extname(absolutePath).toLowerCase()
    if (!extension) return { status: 'no-formatter' }

    let attempted = false
    let lastError = ''
    let lastName: string | undefined

    for (const formatter of formatters) {
      if (!formatter.extensions.includes(extension)) continue
      const [command, ...args] = formatter.command
      if (!command) continue
      const executable = resolveFormatterExecutable(command, cwd)
      if (!executable) continue

      attempted = true
      lastName = formatter.name
      try {
        const result = await execa(executable, args.map(arg => (arg === '$FILE' ? absolutePath : arg)), {
          cwd,
          timeout: options.timeoutMs ?? 10_000,
          reject: false,
          stdin: 'ignore',
          env: formatter.environment,
          ...(options.signal ? { cancelSignal: options.signal } : {}),
        })
        if (result.exitCode === 0) {
          return { status: 'formatted', formatter: formatter.name }
        }
        lastError =
          result.stderr?.trim() ||
          result.stdout?.trim() ||
          `exit code ${result.exitCode ?? 'unknown'}`
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }

    if (attempted) {
      return {
        status: 'failed',
        ...(lastName ? { formatter: lastName } : {}),
        error: lastError || 'formatter failed',
      }
    }
    return { status: 'no-formatter' }
  } catch (error) {
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
