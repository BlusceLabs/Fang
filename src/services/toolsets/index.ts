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

export type ToolsetName = keyof typeof TOOLSETS

/** True when `name` is a known toolset. */
export function validateToolset(name: string): boolean {
  return Object.hasOwn(TOOLSETS, name)
}

/** Tool names enabled by a toolset (empty for unknown toolsets). */
export function toolNamesForToolset(name: string): readonly string[] {
  return TOOLSETS[name] ?? []
}

/** All toolset names. */
export function listToolsets(): string[] {
  return Object.keys(TOOLSETS)
}
