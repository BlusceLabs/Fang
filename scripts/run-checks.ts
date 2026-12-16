#!/usr/bin/env bun
/**
 * Runs every scripts/check-*.ts discovered in the tree.
 *
 * The check list used to live in package.json as one long `&&` chain, which
 * drifted whenever a check was added: a new check stayed out of CI until
 * someone remembered to append it (this checkout has no test framework;
 * scripts/check-*.ts fill that role). Discovering the files instead means a
 * new check runs automatically.
 *
 * Two checks talk to the network, so they stay out of the offline suite:
 *   check-evidence.ts  - makes a live VerifyClaims request
 *   check-web-tools.ts - exercises real web endpoints
 * Pass --all to include them.
 *
 *   bun scripts/run-checks.ts [--all]
 */
import { execFileSync } from 'child_process'
import { readdirSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
const SCRIPTS = join(ROOT, 'scripts')

// Excluded from the default suite: these reach the network.
const NETWORK_CHECKS = new Set(['check-evidence.ts', 'check-web-tools.ts'])

const includeNetwork = process.argv.includes('--all')
const checks = readdirSync(SCRIPTS)
  .filter(name => /^check-.*\.ts$/.test(name))
  .filter(name => includeNetwork || !NETWORK_CHECKS.has(name))
  .sort()

console.log(
  `running ${checks.length} check(s)${includeNetwork ? ' including network checks' : ''}`,
)

for (const name of checks) {
  console.log(`\n── ${name} ${'─'.repeat(Math.max(0, 60 - name.length))}`)
  try {
    execFileSync(process.execPath, [join(SCRIPTS, name)], {
      cwd: ROOT,
      stdio: 'inherit',
    })
  } catch {
    console.error(`\n${name} failed`)
    process.exit(1)
  }
}

console.log(`\nall ${checks.length} check(s) passed`)
