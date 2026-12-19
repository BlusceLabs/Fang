#!/usr/bin/env bun
/**
 * Self-checks for toolset distributions (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-toolsets.ts
 */

import {
  DISTRIBUTIONS,
  entryMembers,
  formatDistributionInfo,
  getDistribution,
  sampleToolNamesFromDistribution,
  sampleToolsetsFromDistribution,
  validateDistribution,
} from '../src/services/toolsets/distributions.js'
import {
  isCompositeToolset,
  listToolsets,
  resolveToolset,
  resolveToolsetGraph,
  TOOLSET_INCLUDES,
  TOOLSETS,
  toolNamesForToolset,
  toolsetIncludes,
  validateToolset,
} from '../src/services/toolsets/index.js'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

// Registry
check('known toolset validates', validateToolset('web'))
check('unknown toolset rejected', !validateToolset('telepathy'))

// Composite toolsets (includes)
check(
  'every include names a real toolset',
  Object.values(TOOLSET_INCLUDES)
    .flat()
    .every(validateToolset),
)
check('a composite is detected', isCompositeToolset('debugging'))
check('a flat toolset is not composite', !isCompositeToolset('web'))
check('includes are listed', toolsetIncludes('safe').includes('vision'))

const debugging = resolveToolset('debugging')
check(
  'a composite includes its own and its members tools',
  debugging.includes('WebSearch') &&
    debugging.includes('Read') &&
    debugging.includes('Grep'),
)
check(
  'resolved tools are unique',
  debugging.length === new Set(debugging).size,
)
check(
  'a flat toolset resolves to itself',
  JSON.stringify(resolveToolset('web')) === JSON.stringify(TOOLSETS.web),
)
check('an unknown toolset resolves to nothing', resolveToolset('telepathy').length === 0)
check(
  'toolNamesForToolset resolves composites',
  toolNamesForToolset('debugging').length === debugging.length,
)

// The graph resolver terminates on cycles and visits a diamond once.
const syntheticTools = { a: ['A'], b: ['B'], c: ['C'], d: ['D'] }
const diamond = { a: ['b', 'c'], b: ['d'], c: ['d'] }
check(
  'a diamond resolves each branch once',
  JSON.stringify(resolveToolsetGraph(syntheticTools, diamond, 'a')) === JSON.stringify(['A', 'B', 'D', 'C']),
)
const cyclic = { a: ['b'], b: ['a'] }
check(
  'a cycle terminates',
  JSON.stringify(resolveToolsetGraph({ a: ['A'], b: ['B'] }, cyclic, 'a')) === JSON.stringify(['A', 'B']),
)
const selfInclude = { a: ['a'] }
check('a self-include terminates', JSON.stringify(resolveToolsetGraph({ a: ['A'] }, selfInclude, 'a')) === JSON.stringify(['A']))
check(
  'the visited set is caller-owned',
  (() => {
    const visited = new Set<string>()
    resolveToolsetGraph(syntheticTools, diamond, 'a', visited)
    return visited.has('d')
  })(),
)
check('every toolset is listed', listToolsets().length === Object.keys(TOOLSETS).length)

// Distribution lookup
check('default exists', validateDistribution('default'))
check('unknown returns undefined', getDistribution('nope') === undefined)
check('all entries reference real toolsets', Object.values(DISTRIBUTIONS).every(d => Object.keys(d.toolsets).every(e => entryMembers(e).every(validateToolset))))

// Sampling
const always = (): number => 0 // every roll succeeds
const never = (): number => 0.999999 // every roll fails
const all = sampleToolsetsFromDistribution('development', always)
check('always-roll includes every entry', all.toolsets.includes('terminal') && all.toolsets.includes('file') && all.toolsets.includes('web'))

const none = sampleToolsetsFromDistribution('development', never)
check('nothing rolled falls back to highest entry', none.toolsets.includes('terminal') || none.toolsets.includes('file'))

let threw = false
try {
  sampleToolsetsFromDistribution('nope')
} catch {
  threw = true
}
check('unknown distribution throws', threw)

// Grouped compound rolls once for all members.
const grouped = sampleToolsetsFromDistribution('browser_tasks', always)
check('grouped entry selects all members', grouped.toolsets.includes('browser') && grouped.toolsets.includes('web'))

// Determinism with a seeded RNG.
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
const a = sampleToolsetsFromDistribution('science', seeded(7)).toolsets
const b = sampleToolsetsFromDistribution('science', seeded(7)).toolsets
check('seeded sampling is deterministic', JSON.stringify(a) === JSON.stringify(b))

// Tool-name expansion only returns registered tools.
const toolNames = sampleToolNamesFromDistribution('default', always)
const known = new Set(Object.values(TOOLSETS).flat())
check('tool names come from the registry', toolNames.every(t => known.has(t)))
check('tool names are deduplicated', new Set(toolNames).size === toolNames.length)

// Info formatting
check('info shows the description', formatDistributionInfo('research').includes('Web research'))
check('info sorts highest first', formatDistributionInfo('research').indexOf('browser') < formatDistributionInfo('research').indexOf('terminal'))
check('unknown info is reported', formatDistributionInfo('nope').includes('Unknown distribution'))

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
