#!/usr/bin/env bun
/**
 * Checks the npm package manifest against what the runtime actually needs
 * (this checkout has no test framework; scripts/check-*.ts fill that role).
 *
 * The tarball smoke test (pack, install into a fresh project, run) is slow and
 * needs the network; these are the invariants that test found, checked
 * offline:
 *
 *   - the `bin` entrypoint exists
 *   - `tsconfig.json` is shipped while code imports through the `src/*`
 *     path alias (without it the installed CLI cannot resolve those imports)
 *   - `web/` is shipped while the dashboard imports its index.html
 *   - the files whitelist never ships local state (node_modules, data,
 *     .fang, .env, lockfile-independent junk)
 *   - the prepack guard stays wired, so only a release can produce a tarball
 *   - a declared license has its file
 *
 * Run: bun scripts/check-package-manifest.ts
 */
import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  name: string
  version: string
  bin?: Record<string, string>
  files?: string[]
  license?: string
  private?: boolean
  scripts?: Record<string, string>
}
const files = manifest.files ?? []

// -- the bin entrypoint ------------------------------------------------------
const bins = Object.values(manifest.bin ?? {})
check('the package declares a bin', bins.length > 0)
for (const bin of bins) {
  check(`the bin entry ${bin} exists`, existsSync(join(ROOT, bin)))
}

// -- what the runtime resolves ------------------------------------------------
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(path))
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path)
  }
  return out
}
const sources = sourceFiles('src')
const usesAlias = sources.some(path =>
  /from 'src\//.test(readFileSync(join(ROOT, path), 'utf8')),
)
check(
  'tsconfig.json is shipped when code uses the src/* alias',
  !usesAlias || files.includes('tsconfig.json'),
  usesAlias ? 'alias imports exist' : 'no alias imports',
)
const webEntry = join(ROOT, 'web', 'server.ts')
const servesPage =
  existsSync(webEntry) && readFileSync(webEntry, 'utf8').includes("from './index.html'")
check(
  'web/ is shipped when the dashboard imports its page',
  !servesPage || files.some(entry => entry.startsWith('web')),
)

// -- nothing local ships ------------------------------------------------------
const forbidden = ['node_modules', 'data', '.fang', '.env', '.venv', 'bun.lock']
check(
  'the files whitelist ships no local state',
  !files.some(entry => forbidden.includes(entry.replace(/\/$/, ''))),
  files.filter(entry => forbidden.includes(entry.replace(/\/$/, ''))).join(', '),
)

// -- release guard ------------------------------------------------------------
check(
  'the prepack guard is wired',
  (manifest.scripts?.prepack ?? '').includes('guard-pack'),
)
check(
  'the release script exists',
  existsSync(join(ROOT, 'scripts', 'release.ts')) &&
    (manifest.scripts?.release ?? '').includes('release.ts'),
)

// -- license ------------------------------------------------------------------
if (manifest.license) {
  check('the declared license has its file', existsSync(join(ROOT, 'LICENSE')))
}

// -- publishable --------------------------------------------------------------
check('the package is not marked private', manifest.private !== true)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
