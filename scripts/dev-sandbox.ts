#!/usr/bin/env bun
/**
 * Run a command against a throwaway Fang home, the `sandbox` recipe from the
 * justfile: nothing reads or writes your real ~/.fang.
 *
 *   bun run sandbox -- bun run dev
 *   bun run sandbox --keep -- bun run dev   # keep the home for inspection
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const command: string[] = []
let keep = false
for (const arg of process.argv.slice(2)) {
  if (arg === '--' && command.length === 0) continue
  if (arg === '--keep' && command.length === 0) {
    keep = true
    continue
  }
  command.push(arg)
}

if (command.length === 0) {
  console.error('Usage: bun run sandbox [--keep] -- <command ...>')
  process.exit(2)
}

const home = mkdtempSync(join(tmpdir(), 'fang-sandbox-'))
console.log(`sandbox home: ${home}`)

const child = Bun.spawnSync(command, {
  env: { ...process.env, FANG_CONFIG_DIR: home },
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
})

if (keep) {
  console.log(`kept sandbox home: ${home}`)
} else {
  rmSync(home, { recursive: true, force: true })
}
process.exit(child.exitCode ?? 1)
