#!/usr/bin/env bun
/**
 * Generate forwarding shims for moved modules.
 *
 * Reads SHIMMED_MODULES from src/compat/shims.ts and writes a re-export file
 * at each old path. Re-run whenever a module moves. Usage:
 *
 *   bun scripts/generate-shims.ts [--check]
 *
 * --check exits non-zero if any shim is missing or out of date (CI-friendly).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join, relative } from 'path'
import { SHIMMED_MODULES, shimSource } from '../src/compat/shims.js'

const root = join(import.meta.dir, '..')
const srcDir = join(root, 'src')
const check = process.argv.includes('--check')

let stale = 0
const entries = Object.entries(SHIMMED_MODULES)
for (const [oldPath, entry] of entries) {
  const shimFile = join(srcDir, oldPath)
  const targetFile = join(srcDir, entry.target)
  if (!existsSync(targetFile)) {
    console.error(`shim target does not exist: ${entry.target} (for ${oldPath})`)
    stale++
    continue
  }

  // Specifier as written from the shim's directory, keeping the .js suffix
  // used by the codebase's ESM imports.
  const relativeTarget = relative(dirname(shimFile), targetFile)
    .replace(/\\/g, '/')
    .replace(/\.tsx?$/, '.js')
  const specifier = relativeTarget.startsWith('.')
    ? relativeTarget
    : `./${relativeTarget}`
  const source = shimSource(oldPath, entry, specifier)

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
  console.log(`wrote ${oldPath} -> ${entry.target}`)
}

console.log(
  check
    ? stale > 0
      ? `${stale} shim(s) need regeneration`
      : `all ${entries.length} shim(s) up to date`
    : `done (${entries.length} shim(s))`,
)
if (check && stale > 0) process.exit(1)
