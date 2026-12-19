#!/usr/bin/env bun
/**
 * Release this checkout to npm.
 *
 *   bun run release            # gates + pack dry-run (safe)
 *   bun run release --smoke    # gates + pack/install/run smoke test
 *   bun run release --publish  # gates + bun publish (needs an npm token)
 *
 * The monorepo release pipeline stays the primary path for product
 * artifacts; this is the CLI-only publish path, so it runs the same gates and
 * sets FANG_RELEASE_BUILD=1, the only value the prepack guard accepts.
 */
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
const publish = process.argv.includes('--publish')
const smoke = process.argv.includes('--smoke')
const allowDirty = process.argv.includes('--allow-dirty')

// A release must come from committed code: what is published has to be what
// the repository says. --allow-dirty exists for rehearsals only.
if (!allowDirty) {
  const dirty = execFileSync('git', ['status', '--porcelain'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim()
  if (dirty) {
    console.error(
      'Refusing to release from a dirty tree (uncommitted changes):\n' +
        dirty
          .split('\n')
          .slice(0, 10)
          .join('\n') +
        (dirty.split('\n').length > 10 ? '\n…' : '') +
        '\nCommit or stash first, or pass --allow-dirty for a rehearsal.',
    )
    process.exit(1)
  }
}

function run(label: string, args: string[], env: Record<string, string> = {}): void {
  console.log(`\n── ${label}`)
  execFileSync(process.execPath, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
}

run('typecheck', ['run', 'typecheck'])
run('checks', ['run', 'check'])
if (smoke) {
  // Packs, installs into a throwaway project and runs the CLI; catches what
  // the offline manifest check cannot (a missing runtime file, a bad bin).
  run('package smoke test', ['scripts/smoke-package.ts'])
}

const version = (
  JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    version: string
  }
).version
run(
  `bun publish ${publish ? '' : '--dry-run '}(v${version})`.trim(),
  ['publish', ...(publish ? [] : ['--dry-run'])],
  // The prepack guard's release marker; never set by hand.
  { FANG_RELEASE_BUILD: '1' },
)
console.log(
  publish ? '\npublished.' : '\ndry run only; re-run with --publish to publish.',
)
