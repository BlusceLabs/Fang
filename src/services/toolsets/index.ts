/**
 * Toolset registry: named groups of Fang tools.
 *
 * A "toolset" is a capability group (web, file, terminal, …). Distributions
 * (see `distributions.ts`) assign each toolset a % chance of being enabled
 * for a batch run, which is useful for data generation across many
 * trajectories. Names match the tools registered in `src/tools.ts`.
 */

/** Toolset name -> tool names it enables. */
export const TOOLSETS: Readonly<Record<string, readonly string[]>> = {
  web: ['WebSearch', 'WebFetch'],
  browser: ['WebBrowser'],
  vision: ['Read'],
  terminal: ['Bash', 'PowerShell'],
  file: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'NotebookEdit'],
  image_gen: [], // no image-generation tool in Fang
}

/**
 * Toolset name -> other toolsets it pulls in. A composite is resolved
 * transitively; a cycle or a diamond is visited once, so resolution always
 * terminates.
 */
export const TOOLSET_INCLUDES: Readonly<Record<string, readonly string[]>> = {
  debugging: ['web', 'file'],
  safe: ['web', 'vision', 'image_gen'],
}

export type ToolsetName = keyof typeof TOOLSETS

/** True when `name` is a known toolset. */
export function validateToolset(name: string): boolean {
  return Object.hasOwn(TOOLSETS, name)
}

/**
 * Tools a toolset enables, expanding includes. Each toolset is visited once
 * (a cycle returns nothing for the repeated name), duplicates collapse, and
 * the order is the toolset's own tools first, then each included toolset's.
 */
export function resolveToolset(name: string): readonly string[] {
  return resolveToolsetGraph(TOOLSETS, TOOLSET_INCLUDES, name)
}

/** `resolveToolset` over any graph; `visited` is shared across the walk. */
export function resolveToolsetGraph(
  tools: Readonly<Record<string, readonly string[]>>,
  includes: Readonly<Record<string, readonly string[]>>,
  name: string,
  visited: Set<string> = new Set(),
): readonly string[] {
  if (visited.has(name)) return []
  visited.add(name)
  const resolved = new Set(tools[name] ?? [])
  for (const included of includes[name] ?? []) {
    for (const tool of resolveToolsetGraph(tools, includes, included, visited)) {
      resolved.add(tool)
    }
  }
  return [...resolved]
}

/** Tool names enabled by a toolset (empty for unknown toolsets). */
export function toolNamesForToolset(name: string): readonly string[] {
  return resolveToolset(name)
}

/** Toolsets this one includes directly. */
export function toolsetIncludes(name: string): readonly string[] {
  return TOOLSET_INCLUDES[name] ?? []
}

/** True when a toolset pulls in others. */
export function isCompositeToolset(name: string): boolean {
  return toolsetIncludes(name).length > 0
}

/** All toolset names. */
export function listToolsets(): string[] {
  return Object.keys(TOOLSETS)
}
