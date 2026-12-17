#!/usr/bin/env bun
/**
 * Generate forwarding shims for moved modules.
 *
 * Reads SHIMMED_MODULES from src/compat/shims.ts and writes a re-export file
 * at each old path. Re-run whenever a module moves. Usage:
 *
 *   bun scripts/generate-shims.ts [--check]
 *
 * --check exits non-zero if any shim is missing, out of date, or past its
 * removeAfter version (CI-friendly).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join, relative } from 'path'
import {
  SHIMMED_MODULES,
  shimIsExpired,
  shimSource,
} from '../src/compat/shims.js'

const root = join(import.meta.dir, '..')
const srcDir = join(root, 'src')
const check = process.argv.includes('--check')

/** Specifier for compat/deprecation.js as written from a shim at `shimPath`. */
function deprecationSpecifier(shimPath: string): string {
  const target = relative(dirname(shimPath), join(srcDir, 'compat', 'deprecation.ts'))
    .replace(/\\/g, '/')
    .replace(/\.ts$/, '.js')
  return target.startsWith('.') ? target : `./${target}`
}
const version = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version: string
  }
).version

let stale = 0
const entries = Object.entries(SHIMMED_MODULES)
for (const [oldPath, entry] of entries) {
  if (shimIsExpired(entry, version)) {
    console.error(
      `expired: ${oldPath} (removeAfter ${entry.removeAfter}, version ${version}) - delete the entry and the shim`,
    )
    stale++
    continue
  }

  const shimFile = join(srcDir, oldPath)
  const relativeTargets: string[] = []
  let missing = false
  for (const source of entry.sources) {
    const targetFile = join(srcDir, source.from)
    if (!existsSync(targetFile)) {
      console.error(`shim target does not exist: ${source.from} (for ${oldPath})`)
      missing = true
      break
    }
    // Specifier as written from the shim's directory, keeping the .js suffix
    // used by the codebase's ESM imports.
    const relativeTarget = relative(dirname(shimFile), targetFile)
      .replace(/\\/g, '/')
      .replace(/\.tsx?$/, '.js')
    relativeTargets.push(
      relativeTarget.startsWith('.') ? relativeTarget : `./${relativeTarget}`,
    )
  }
  if (missing) {
    stale++
    continue
  }

  const source = shimSource(
    oldPath,
    entry,
    relativeTargets,
    deprecationSpecifier(join(srcDir, oldPath)),
  )
  const current = existsSync(shimFile)
    ? readFileSync(shimFile, 'utf8')
    : undefined
  if (current === source) continue

  if (check) {
    console.error(`out of date: ${oldPath}`)
    stale++
    continue
  }
  mkdirSync(dirname(shimFile), { recursive: true })
  writeFileSync(shimFile, source, 'utf8')
  console.log(
    `wrote ${oldPath} -> ${entry.sources.map(source => source.from).join(', ')}`,
  )
}

console.log(
  check
    ? stale > 0
      ? `${stale} shim(s) need attention`
      : `all ${entries.length} shim(s) up to date`
    : `done (${entries.length} shim(s))`,
)
if (check && stale > 0) process.exit(1)
