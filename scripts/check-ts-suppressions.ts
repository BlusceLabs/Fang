#!/usr/bin/env bun
/**
 * Checks that TypeScript suppressions in shipped source stay narrow and
 * explained.
 *
 * - `@ts-ignore` and `@ts-nocheck` line comments are failures: fix the type,
 *   or use `@ts-expect-error` with a reason.
 * - `@ts-expect-error` must carry a description on the same line.
 *
 * Only `//` line comments in src/ and web/ are judged: the self-update service
 * enforces the same rule on the code it writes, and check fixtures and prompt
 * prose that merely mention a directive are not suppressions.
 *
 * Run: bun scripts/check-ts-suppressions.ts
 */
import { readdirSync, readFileSync } from 'fs'
import { join, relative } from 'path'

const ROOT = join(import.meta.dir, '..')
const SCANNED_DIRS = ['src', 'web']
const DIRECTIVE = /\/\/\s*@ts-(ignore|nocheck|expect-error)\b(.*)$/

let failures = 0

function scan(dir: string): void {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      scan(join(dir, entry.name))
      continue
    }
    if (!/\.(ts|tsx)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue
    const path = join(dir, entry.name)
    const lines = readFileSync(path, 'utf8').split('\n')
    lines.forEach((line, index) => {
      const match = DIRECTIVE.exec(line)
      if (!match) return
      const [, kind, rest] = match
      const where = `${relative(ROOT, path)}:${index + 1}`
      if (kind !== 'expect-error') {
        failures++
        console.error(
          `FAIL ${where}: @ts-${kind} is not allowed - fix the type, or use @ts-expect-error with a reason`,
        )
      } else if (!(rest ?? '').replace(/^[\s:—–-]+/, '').trim()) {
        failures++
        console.error(
          `FAIL ${where}: @ts-expect-error needs a description on the same line`,
        )
      }
    })
  }
}

for (const name of SCANNED_DIRS) scan(join(ROOT, name))

if (failures > 0) {
  console.error(`\n${failures} suppression(s) need attention`)
  process.exit(1)
}
console.log('ok: no blanket suppressions, every @ts-expect-error is explained')
