#!/usr/bin/env bun
/**
 * Runs the Rust toolchain policy for crates/fang-utils:
 * - rustfmt (formatting from rustfmt.toml)
 * - clippy (lints from Cargo.toml [lints] + clippy.toml)
 * - the crate's unit tests
 *
 * Skips cleanly when cargo is not installed, like scripts/build-rust.sh.
 *
 * Run: bun scripts/check-rust-lints.ts
 */
import { execFileSync } from 'child_process'
import { join } from 'path'

const CRATE_DIR = join(import.meta.dir, '..', 'crates', 'fang-utils')

function has(command: string): boolean {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

if (!has('cargo')) {
  console.log('SKIP cargo not found (the Rust toolchain policy needs a Rust toolchain)')
  process.exit(0)
}

let failures = 0
const steps: Array<[string, string[]]> = [
  ['rustfmt', ['fmt', '--check']],
  ['clippy', ['clippy', '--locked', '--all-targets', '--', '-D', 'warnings']],
  ['tests', ['test', '--locked', '--quiet']],
]

for (const [label, args] of steps) {
  console.log(`\n── ${label}`)
  try {
    execFileSync('cargo', args, { cwd: CRATE_DIR, stdio: 'inherit' })
    console.log(`${label}: ok`)
  } catch {
    failures++
    console.error(`${label}: failed`)
  }
}

if (failures > 0) {
  console.error(`\n${failures} toolchain check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
