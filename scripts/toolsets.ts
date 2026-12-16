#!/usr/bin/env bun
/**
 * Inspect and sample toolset distributions.
 *
 * Usage:
 *   bun scripts/toolsets.ts list
 *   bun scripts/toolsets.ts info <distribution>
 *   bun scripts/toolsets.ts toolsets
 *   bun scripts/toolsets.ts sample <distribution> [--trials=N] [--seed=N] [--json]
 */

import {
  formatDistributionInfo,
  listDistributions,
  sampleToolNamesFromDistribution,
  sampleToolsetsFromDistribution,
} from '../src/services/toolsets/distributions.js'
import { listToolsets, TOOLSETS } from '../src/services/toolsets/index.js'

const [command, arg, ...rest] = process.argv.slice(2)
const flags = Object.fromEntries(
  rest
    .map(a => /^--([^=]+)(?:=(.*))?$/.exec(a))
    .filter((m): m is RegExpExecArray => m !== null)
    .map(m => [m[1]!, m[2] ?? true]),
)
const num = (value: unknown): number | undefined =>
  typeof value === 'string' ? Number(value) : undefined

/** Seeded RNG (mulberry32) so sampled runs are reproducible. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

switch (command) {
  case 'list': {
    for (const [name, distribution] of Object.entries(listDistributions())) {
      console.log(`${name.padEnd(16)} ${distribution.description}`)
    }
    break
  }
  case 'info': {
    if (!arg) {
      console.error('Usage: bun scripts/toolsets.ts info <distribution>')
      process.exit(1)
    }
    console.log(formatDistributionInfo(arg))
    break
  }
  case 'toolsets': {
    for (const [name, tools] of Object.entries(TOOLSETS)) {
      console.log(`${name.padEnd(10)} ${tools.join(', ') || '(no tools in this build)'}`)
    }
    console.log(`\n${listToolsets().length} toolsets`)
    break
  }
  case 'sample': {
    if (!arg) {
      console.error('Usage: bun scripts/toolsets.ts sample <distribution> [--trials=N] [--seed=N]')
      process.exit(1)
    }
    const seed = num(flags.seed)
    const rng = seed !== undefined ? seeded(seed) : Math.random
    const trials = num(flags.trials) ?? 1
    for (let i = 0; i < trials; i++) {
      const { toolsets, warnings } = sampleToolsetsFromDistribution(arg, rng)
      for (const warning of warnings) console.warn(`⚠️  ${warning}`)
      if (flags.json === true) {
        console.log(JSON.stringify({ toolsets, tools: sampleToolNamesFromDistribution(arg, rng) }))
      } else {
        console.log(`toolsets: ${toolsets.join(', ') || '(none)'}`)
      }
    }
    break
  }
  default:
    console.error('Usage: bun scripts/toolsets.ts <list|info|toolsets|sample> [args]')
    process.exit(1)
}
