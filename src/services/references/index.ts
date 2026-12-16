/**
 * References: named directories outside the current project, configured under
 * `references` in settings and advertised to the model in the system prompt so
 * it knows where to look.
 *
 * References grant no permissions: the file tools still enforce their normal
 * rules when reading outside the working directory.
 */

import { statSync } from 'fs'
import { getCwd } from '../../utils/cwd.js'
import { expandPath } from '../../utils/path.js'
import { getInitialSettings } from '../../utils/settings/settings.js'

export type ReferenceDefinition = {
  /** Local directory path (absolute, relative to the working directory, or ~-prefixed). */
  path?: string
  /** Tells the model when this reference is relevant. */
  description?: string
  /** Keep it out of the model-facing list. */
  hidden?: boolean
}

export type ReferencesSettings =
  | Record<string, string | ReferenceDefinition>
  | undefined

export type ResolvedReference = {
  alias: string
  /** Absolute path. */
  path: string
  description?: string
  hidden: boolean
  /** False when the directory is missing or not a directory. */
  exists: boolean
}

const INVALID_ALIAS_CHARS = /[/\\\s`,]/

/** Aliases are single tokens: no separators, whitespace, backticks or commas. */
export function isValidReferenceAlias(alias: string): boolean {
  return alias.length > 0 && !INVALID_ALIAS_CHARS.test(alias)
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Resolve every valid entry, sorted by alias. Invalid aliases, entries with no
 * path and paths that cannot be expanded are dropped; a path that does not
 * exist is kept with `exists: false` so callers can surface it.
 */
export function resolveReferences(
  settings: ReferencesSettings,
  cwd: string,
): ResolvedReference[] {
  if (!settings) return []
  const references: ResolvedReference[] = []
  for (const [alias, value] of Object.entries(settings)) {
    if (!isValidReferenceAlias(alias)) continue
    const definition = typeof value === 'string' ? { path: value } : value
    if (!definition.path) continue
    let path: string
    try {
      path = expandPath(definition.path, cwd)
    } catch {
      continue
    }
    references.push({
      alias,
      path,
      ...(definition.description
        ? { description: definition.description }
        : {}),
      hidden: definition.hidden === true,
      exists: isDirectory(path),
    })
  }
  return references.sort((a, b) =>
    a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0,
  )
}

/**
 * The model-facing section: existing, non-hidden references with their paths
 * and descriptions. Returns null when there is nothing to advertise.
 */
export function getReferencesSection(
  references: ResolvedReference[] = resolveReferences(
    getInitialSettings().references as ReferencesSettings,
    getCwd(),
  ),
): string | null {
  const visible = references.filter(
    reference => !reference.hidden && reference.exists,
  )
  if (visible.length === 0) return null

  return [
    '# References',
    '',
    'Named directories outside the working directory, from the `references` setting. Read them with the file tools when relevant; normal permission rules still apply.',
    '',
    ...visible.map(
      reference =>
        `- ${reference.alias}: ${reference.path}${reference.description ? ` - ${reference.description}` : ''}`,
    ),
  ].join('\n')
}
