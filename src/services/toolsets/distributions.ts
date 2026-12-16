/**
 * Toolset distributions for batch data-generation runs.
 *
 * A distribution maps toolset names to the % chance each is enabled for a
 * prompt (sampled independently, so several toolsets can be active at once).
 * A key may be a "+"-grouped compound ("browser+search") that rolls once for
 * all members.
 *
 * Select one for a run with `FANG_TOOLSET_DISTRIBUTION=<name>`; the CLI then
 * limits the session to the sampled toolsets' tools.
 */

import { toolNamesForToolset, validateToolset } from './index.js'

export interface ToolsetDistribution {
  description: string
  toolsets: Record<string, number>
}

function dist(
  description: string,
  toolsets: Record<string, number>,
): ToolsetDistribution {
  return { description, toolsets }
}

export const DISTRIBUTIONS: Readonly<Record<string, ToolsetDistribution>> = {
  default: dist('All available tools, all the time', {
    web: 100,
    vision: 100,
    image_gen: 100,
    terminal: 100,
    file: 100,
    browser: 100,
  }),
  image_gen: dist(
    'Heavy focus on image generation with vision and web support',
    { image_gen: 90, vision: 90, web: 55, terminal: 45 },
  ),
  research: dist(
    'Web research with vision analysis and reasoning',
    { web: 90, browser: 70, vision: 50, terminal: 10 },
  ),
  science: dist(
    'Scientific research with web, terminal, file, and browser capabilities',
    { web: 94, terminal: 94, file: 94, vision: 65, browser: 50, image_gen: 15 },
  ),
  development: dist(
    'Terminal, file tools, and reasoning with occasional web lookup',
    { terminal: 80, file: 80, web: 30, vision: 10 },
  ),
  safe: dist('All tools except terminal for safety', {
    web: 80,
    browser: 70,
    vision: 60,
    image_gen: 60,
  }),
  balanced: dist('Equal probability of all toolsets', {
    web: 50,
    vision: 50,
    image_gen: 50,
    terminal: 50,
    file: 50,
    browser: 50,
  }),
  minimal: dist('Only web tools for basic research', { web: 100 }),
  terminal_only: dist('Terminal and file tools for code execution tasks', {
    terminal: 100,
    file: 100,
  }),
  terminal_web: dist(
    'Terminal and file tools with web search for documentation lookup',
    { terminal: 100, file: 100, web: 100 },
  ),
  creative: dist('Image generation and vision analysis focus', {
    image_gen: 90,
    vision: 90,
    web: 30,
  }),
  reasoning: dist(
    'Heavy research/reasoning distribution with minimal other tools',
    { web: 90, file: 60, terminal: 20 },
  ),
  browser_use: dist(
    'Full browser-based web interaction with search, vision, and page control',
    { browser: 100, web: 80, vision: 70 },
  ),
  browser_only: dist(
    'Only browser automation tools for pure web interaction tasks',
    { browser: 100 },
  ),
  // browser-use-tasks: one grouped roll keeps web_search (for finding URLs)
  // coupled to browser at the original 97%.
  browser_tasks: dist(
    'Browser-focused distribution with web_search for finding URLs (Google blocks direct browser searches)',
    { 'browser+web': 97, vision: 12, terminal: 15 },
  ),
  // nous-terminal-tasks
  terminal_tasks: dist(
    'Terminal-focused distribution with high terminal/file availability, occasional other tools',
    {
      terminal: 97,
      file: 97,
      web: 97,
      browser: 75,
      vision: 50,
      image_gen: 10,
    },
  ),
  // mixed-browser-terminal-tasks
  mixed_tasks: dist(
    'Mixed distribution with high browser, terminal, and file availability for complex tasks',
    { browser: 92, terminal: 92, file: 92, web: 35, vision: 15, image_gen: 15 },
  ),
}

/** Distribution definition (description + toolsets), or undefined. */
export function getDistribution(name: string): ToolsetDistribution | undefined {
  return DISTRIBUTIONS[name]
}

export function listDistributions(): Record<string, ToolsetDistribution> {
  return { ...DISTRIBUTIONS }
}

export function validateDistribution(name: string): boolean {
  return Object.hasOwn(DISTRIBUTIONS, name)
}

/** Toolsets named by a distribution entry: a bare name or "+"-grouped compound. */
export function entryMembers(entry: string): string[] {
  return entry.split('+').map(name => name.trim())
}

/**
 * Sample toolset names, each entry included independently with its %
 * probability.
 *
 * An entry may be a single toolset or a "+"-grouped compound like
 * "browser+web": one roll selects (or skips) every member together, so
 * co-occurrence guarantees survive that independent rolls would break (two
 * independent 97% rolls co-occur only ~94% of the time).
 *
 * Falls back to the highest-probability entry when nothing was rolled.
 * Returns `warnings` for toolset names that aren't valid, and throws for an
 * unknown distribution. `random` is injectable for deterministic tests.
 */
export function sampleToolsetsFromDistribution(
  distributionName: string,
  random: () => number = Math.random,
): { toolsets: string[]; warnings: string[] } {
  const distribution = getDistribution(distributionName)
  if (!distribution) {
    throw new Error(`Unknown distribution: ${distributionName}`)
  }

  const warnings: string[] = []
  const selected: string[] = []
  for (const [entry, probability] of Object.entries(distribution.toolsets)) {
    const members = entryMembers(entry)
    const invalid = members.filter(name => !validateToolset(name))
    if (invalid.length > 0) {
      warnings.push(
        `Toolset '${invalid.join('+')}' in distribution '${distributionName}' is not valid`,
      )
    } else if (random() * 100 < probability) {
      selected.push(...members)
    }
  }

  if (selected.length === 0 && Object.keys(distribution.toolsets).length > 0) {
    const highest = Object.entries(distribution.toolsets).sort(
      (a, b) => b[1] - a[1],
    )[0]![0]
    const members = entryMembers(highest)
    if (members.every(name => validateToolset(name))) selected.push(...members)
  }

  return { toolsets: selected, warnings }
}

/**
 * Tool names enabled by a sampled distribution (deduplicated). This is what
 * `FANG_TOOLSET_DISTRIBUTION` expands to when no explicit `--tools` list is
 * given.
 */
export function sampleToolNamesFromDistribution(
  distributionName: string,
  random: () => number = Math.random,
): string[] {
  const { toolsets } = sampleToolsetsFromDistribution(distributionName, random)
  const names = new Set<string>()
  for (const toolset of toolsets) {
    for (const tool of toolNamesForToolset(toolset)) names.add(tool)
  }
  return [...names]
}

/** Format a distribution's description and toolset probabilities (highest first). */
export function formatDistributionInfo(distributionName: string): string {
  const distribution = getDistribution(distributionName)
  if (!distribution) {
    return `❌ Unknown distribution: ${distributionName}`
  }
  const lines = [
    '',
    `📊 Distribution: ${distributionName}`,
    `   Description: ${distribution.description}`,
    '   Toolsets:',
  ]
  for (const [toolset, probability] of Object.entries(
    distribution.toolsets,
  ).sort((a, b) => b[1] - a[1])) {
    lines.push(`     • ${toolset.padEnd(15)} : ${String(probability).padStart(3)}% chance`)
  }
  return lines.join('\n')
}
