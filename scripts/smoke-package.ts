#!/usr/bin/env bun
/**
 * Smoke-test the npm tarball end to end: pack it, install it into a
 * throwaway project, and run the installed CLI.
 *
 *   bun scripts/smoke-package.ts
 *
 * Needs the network (it installs the package's dependencies) and a few
 * minutes, so it is a release step, not part of `bun run check`. Its offline
 * invariants are in check-package-manifest.ts.
 */
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const root = join(import.meta.dir, '..')
const work = mkdtempSync(join(tmpdir(), 'fang-smoke-'))
try {
  const dest = join(work, 'dest')
  const consumer = join(work, 'consumer')
  mkdirSync(dest)
  mkdirSync(consumer)

  console.log(`smoke: packing into ${dest}`)
  execFileSync(process.execPath, ['pm', 'pack', '--destination', dest], {
    cwd: root,
    stdio: 'inherit',
    // The prepack guard's release marker.
    env: { ...process.env, FANG_RELEASE_BUILD: '1' },
  })
  const tarball = readdirSync(dest).find(name => name.endsWith('.tgz'))
  if (!tarball) {
    throw new Error('smoke: no tarball was produced')
  }

  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify({ name: 'fang-smoke-consumer', version: '1.0.0' }),
  )
  console.log(`smoke: installing ${tarball} into a fresh project`)
  execFileSync(process.execPath, ['add', join(dest, tarball)], {
    cwd: consumer,
    stdio: 'inherit',
  })

  const bin = join(
    consumer,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'fang.exe' : 'fang',
  )
  const output = execFileSync(bin, ['--version'], {
    cwd: consumer,
    encoding: 'utf8',
  }).trim()
  console.log(`smoke: the installed CLI says "${output}"`)
  if (!/\d+\.\d+\.\d+/.test(output)) {
    throw new Error(`smoke: unexpected --version output: ${output!}`)
  }
  console.log('smoke: OK')
} finally {
  rmSync(work, { recursive: true, force: true })
}
