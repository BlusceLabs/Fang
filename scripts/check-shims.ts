#!/usr/bin/env bun
/**
 * Self-checks for the shim generator (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-shims.ts
 */
import { execFileSync } from 'child_process'
import { join } from 'path'
import {
  SHIMMED_MODULES,
  shimIsExpired,
  shimSource,
} from '../src/compat/shims.js'
import { warnDeprecatedShim } from '../src/compat/deprecation.js'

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

// ---------------------------------------------------------------------------
// shimSource
// ---------------------------------------------------------------------------
const named = shimSource(
  'old/x.ts',
  {
    sources: [{ from: 'new/x.ts', names: ['a', 'b as _b'] }],
    removeAfter: '1.0.0',
    reason: 'pinned plugins',
  },
  ['../new/x.js'],
)
check('named exports are emitted', named.includes("export { a, b as _b } from '../new/x.js'"))
check('no wildcard with named exports', !named.includes('export *'))
check('the header carries the removal version', named.includes('kept until 1.0.0'))
check('the header carries the reason', named.includes('pinned plugins'))
check('the shim is marked generated', named.includes('do not edit'))

const wildcard = shimSource(
  'old/y.ts',
  { sources: [{ from: 'new/y.ts' }] },
  ['../new/y.js'],
)
check('omitted names become export *', wildcard.includes("export * from '../new/y.js'"))

const multi = shimSource(
  'old/z.ts',
  {
    sources: [
      { from: 'new/a.ts', names: ['one'] },
      { from: 'new/b.ts', names: ['two'] },
    ],
  },
  ['../new/a.js', '../new/b.js'],
)
check(
  'multiple sources are emitted in order',
  multi.indexOf("export { one } from '../new/a.js'") <
    multi.indexOf("export { two } from '../new/b.js'"),
)

const withDefault = shimSource(
  'old/w.ts',
  { sources: [{ from: 'new/w.ts' }], hasDefault: true },
  ['../new/w.js'],
)
check('the default export is forwarded', withDefault.includes("export { default } from '../new/w.js'"))

// ---------------------------------------------------------------------------
// Deprecation
// ---------------------------------------------------------------------------
const deprecated = shimSource(
  'old/d.ts',
  { sources: [{ from: 'new/d.ts' }], deprecated: true, removeAfter: '1.0.0' },
  ['../new/d.js'],
  '../compat/deprecation.js',
)
check(
  'a deprecated shim imports the warn-once helper',
  deprecated.includes("import { warnDeprecatedShim } from '../compat/deprecation.js'"),
)
check(
  'a deprecated shim passes its path, removal version and replacement',
  deprecated.includes('warnDeprecatedShim("old/d.ts", "1.0.0", "new/d.ts")'),
)
check('a plain shim does not warn', !named.includes('warnDeprecatedShim'))

const warnings: string[] = []
process.on('warning', warning => {
  if (warning.name === 'DeprecationWarning') warnings.push(warning.message)
})
warnDeprecatedShim('probe/once.ts', '1.0.0')
warnDeprecatedShim('probe/once.ts', '1.0.0')
process.env.FANG_SUPPRESS_DEPRECATIONS = '1'
warnDeprecatedShim('probe/suppressed.ts', '1.0.0')
delete process.env.FANG_SUPPRESS_DEPRECATIONS
await new Promise(resolve => setImmediate(resolve))
check(
  'a stand-in warns once per process',
  warnings.filter(message => message.includes('probe/once.ts')).length === 1,
  String(warnings.length),
)
check(
  'deprecations can be suppressed',
  !warnings.some(message => message.includes('probe/suppressed.ts')),
)

// ---------------------------------------------------------------------------
// Deadline policy
// ---------------------------------------------------------------------------
check('no deadline never expires', !shimIsExpired({ sources: [] }, '99.0.0'))
check(
  'a future deadline is not expired',
  !shimIsExpired({ sources: [], removeAfter: '1.0.0' }, '0.0.49'),
)
check(
  'the deadline version itself is expired',
  shimIsExpired({ sources: [], removeAfter: '1.0.0' }, '1.0.0'),
)
check(
  'a past deadline is expired',
  shimIsExpired({ sources: [], removeAfter: '1.0.0' }, '1.2.0'),
)

// ---------------------------------------------------------------------------
// Runtime forwarding: the shim really resolves to its target's exports
// ---------------------------------------------------------------------------
process.env.FANG_SUPPRESS_DEPRECATIONS = '1'
const ROOT = join(import.meta.dir, '..')
for (const [oldPath, entry] of Object.entries(SHIMMED_MODULES)) {
  const source = entry.sources[0]
  if (!source) continue
  const shim = (await import(join(ROOT, 'src', oldPath))) as Record<string, unknown>
  const target = (await import(join(ROOT, 'src', source.from))) as Record<string, unknown>
  const missing = Object.keys(target).filter(name => !(name in shim))
  check(
    `runtime: ${oldPath} forwards ${source.from}`,
    missing.length === 0,
    missing.join(', '),
  )
}
delete process.env.FANG_SUPPRESS_DEPRECATIONS

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------
check(
  'every shim declares a removal version',
  Object.values(SHIMMED_MODULES).every(entry => entry.removeAfter !== undefined),
)
check(
  'every shim explains why it is kept',
  Object.values(SHIMMED_MODULES).every(entry => entry.reason !== undefined),
)

let generatedOk = true
try {
  execFileSync(process.execPath, [join(import.meta.dir, 'generate-shims.ts'), '--check'], {
    stdio: 'ignore',
  })
} catch {
  generatedOk = false
}
check('checked-in shims are up to date', generatedOk)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
