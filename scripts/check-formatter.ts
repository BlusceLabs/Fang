/**
 * Checks for the formatter:
 * - settings normalization (true / false / object, overrides, custom entries)
 * - extension matching and executable resolution
 * - command running: $FILE substitution, environment, fallback, failure,
 *   timeout, and never throwing
 *
 *   bun scripts/check-formatter.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  formatFile,
  resolveFormatterExecutable,
  resolveFormatters,
  type FormatterSettings,
} from '../src/services/formatter/index.js'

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
// Fixture: fake formatters written as Bun scripts
// ---------------------------------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'fang-formatter-check-'))

const appendScript = join(root, 'append.ts')
writeFileSync(
  appendScript,
  [
    "import { appendFileSync } from 'fs'",
    'const file = process.argv[2]!',
    "appendFileSync(file, '// formatted\\n')",
    "if (process.env.MARK) appendFileSync(file, `// env:${process.env.MARK}\\n`)",
    '',
  ].join('\n'),
)

const failScript = join(root, 'fail.ts')
writeFileSync(
  failScript,
  ["process.stderr.write('boom\\n')", 'process.exit(1)', ''].join('\n'),
)

const hangScript = join(root, 'hang.ts')
writeFileSync(hangScript, ['setTimeout(() => {}, 60000)', ''].join('\n'))

const fileXyz = join(root, 'a.xyz')
const fileTxt = join(root, 'a.txt')
function reset(): void {
  writeFileSync(fileXyz, 'content\n')
  writeFileSync(fileTxt, 'content\n')
}
reset()

const customDef = (
  extension: string,
  script: string,
  environment: Record<string, string> = {},
) => ({
  command: ['bun', script, '$FILE'],
  extensions: [extension],
  environment,
})
const custom = (
  extension: string,
  script: string,
  environment: Record<string, string> = {},
): FormatterSettings => ({ custom: customDef(extension, script, environment) })

// ---------------------------------------------------------------------------
// Settings normalization
// ---------------------------------------------------------------------------
check('unset settings resolve to nothing', resolveFormatters(undefined).length === 0)
check('false disables formatting', resolveFormatters(false).length === 0)
const builtIns = resolveFormatters(true)
check('true enables the built-ins', builtIns.length >= 10, `${builtIns.length}`)
check(
  'built-ins are ordered (gofmt before prettier)',
  builtIns.findIndex(f => f.name === 'gofmt') < builtIns.findIndex(f => f.name === 'prettier'),
)
check(
  'disabled removes a built-in',
  !resolveFormatters({ prettier: { disabled: true } }).some(f => f.name === 'prettier'),
)
check(
  'extensions are normalized with a leading dot',
  resolveFormatters({ custom: { command: ['x'], extensions: ['foo'] } }).find(
    f => f.name === 'custom',
  )?.extensions[0] === '.foo',
)
check(
  'override replaces built-in extensions',
  resolveFormatters({ prettier: { extensions: ['.only'] } }).find(f => f.name === 'prettier')
    ?.extensions.join() === '.only',
)
check(
  'incomplete custom entries are ignored',
  !resolveFormatters({ custom: { command: ['x'] } }).some(f => f.name === 'custom'),
)

// ---------------------------------------------------------------------------
// Executable resolution
// ---------------------------------------------------------------------------
check(
  'unknown executables resolve to null',
  resolveFormatterExecutable('fang-no-such-formatter-xyz', root) === null,
)
check('bun resolves from PATH', resolveFormatterExecutable('bun', root) !== null)
const binDir = join(root, 'node_modules', '.bin')
mkdirSync(binDir, { recursive: true })
const shimName = process.platform === 'win32' ? 'mytool.cmd' : 'mytool'
writeFileSync(join(binDir, shimName), '')
check(
  'project-local shims win over PATH',
  resolveFormatterExecutable('mytool', root) === join(binDir, shimName),
)

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------
check(
  'unset settings do nothing at runtime',
  (await formatFile(fileXyz, { settings: undefined, cwd: root })).status === 'disabled',
)
check(
  'no matching formatter leaves the file alone',
  (await formatFile(fileTxt, { settings: custom('.xyz', appendScript), cwd: root }))
    .status === 'no-formatter' && readFileSync(fileTxt, 'utf8') === 'content\n',
)

const formatted = await formatFile(fileXyz, {
  settings: custom('.xyz', appendScript),
  cwd: root,
})
check('matching formatter runs', formatted.status === 'formatted', JSON.stringify(formatted))
check(
  'the formatter edits the file',
  readFileSync(fileXyz, 'utf8').includes('// formatted'),
)

reset()
await formatFile(fileXyz, {
  settings: custom('.xyz', appendScript, { MARK: 'yes' }),
  cwd: root,
})
check(
  'environment variables reach the command',
  readFileSync(fileXyz, 'utf8').includes('// env:yes'),
)

reset()
const failing = await formatFile(fileXyz, {
  settings: custom('.xyz', failScript),
  cwd: root,
})
check('a failing formatter reports failure', failing.status === 'failed', JSON.stringify(failing))
check(
  'a failing formatter leaves the file untouched',
  readFileSync(fileXyz, 'utf8') === 'content\n',
)

reset()
const fallback: FormatterSettings = {
  first: { command: ['bun', failScript, '$FILE'], extensions: ['.xyz'] },
  second: { command: ['bun', appendScript, '$FILE'], extensions: ['.xyz'] },
}
const fellBack = await formatFile(fileXyz, { settings: fallback, cwd: root })
check(
  'a later formatter runs when an earlier one fails',
  fellBack.status === 'formatted' && fellBack.formatter === 'second',
  JSON.stringify(fellBack),
)

reset()
const disabled = await formatFile(fileXyz, {
  settings: { custom: { ...customDef('.xyz', appendScript), disabled: true } },
  cwd: root,
})
check('disabled entries are not run', disabled.status === 'no-formatter')

const missing = await formatFile(fileXyz, {
  settings: { custom: { command: ['fang-no-such-formatter-xyz', '$FILE'], extensions: ['.xyz'] } },
  cwd: root,
})
check('a missing executable is skipped', missing.status === 'no-formatter')

const nonexistent = await formatFile(join(root, 'nope.xyz'), {
  settings: custom('.xyz', appendScript),
  cwd: root,
})
check(
  'a nonexistent file never throws',
  nonexistent.status === 'failed' || nonexistent.status === 'formatted',
  JSON.stringify(nonexistent),
)

reset()
const timedOut = await formatFile(fileXyz, {
  settings: custom('.xyz', hangScript),
  cwd: root,
  timeoutMs: 1000,
})
check('a hung formatter is killed by the timeout', timedOut.status === 'failed', JSON.stringify(timedOut))

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
