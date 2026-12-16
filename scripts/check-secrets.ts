/**
 * Checks for the local environment-secret store:
 * - name/value validation and reserved names
 * - project/global scopes, override order, atomic 0600 writes
 * - shell/MCP/LSP environment injection through subprocessEnv()
 * - best-effort redaction (raw, base64, JSON, URL-encoded, rotated values)
 * - the RequestSecret tool contract and the system-prompt section
 *
 *   bun scripts/check-secrets.ts
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

const root = join(tmpdir(), `fang-secrets-check-${Date.now()}`)
mkdirSync(root, { recursive: true })
process.env.FANG_CONFIG_DIR = join(root, 'config')

import {
  currentProjectKey,
  getRedactor,
  getSecretEnv,
  getSecretsFilePath,
  invalidateSecretsCache,
  isSecretsEnabled,
  listSecretSummaries,
  loadSecrets,
  loadSecretsSync,
  parseSecretsFile,
  projectKeyFromPath,
  redactSecretsText,
  redactSecretsValue,
  removeSecret,
  RESERVED_SECRET_NAMES,
  resolveSecrets,
  setSecret,
  summarizeSecrets,
  validateSecretName,
  validateSecretValue,
} from '../src/services/secrets/index.js'
import { createRedactor } from '../src/services/secrets/redact.js'
import { getSecretsPromptSection } from '../src/services/secrets/prompt.js'
import { RequestSecretTool } from '../src/tools/RequestSecretTool/RequestSecretTool.js'
import { subprocessEnv } from '../src/utils/subprocessEnv.js'
import {
  dequeue,
  enqueuePendingNotification,
} from '../src/utils/messageQueueManager.js'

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

const projectA = projectKeyFromPath(join(root, 'project-a'))
const projectB = projectKeyFromPath(join(root, 'project-b'))

check(
  'missing store resolves to a shared cached snapshot',
  loadSecretsSync() === loadSecretsSync(),
)

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
check('accepts an uppercase POSIX name', validateSecretName('ELEVENLABS_API_KEY') === null)
check('rejects a lowercase name', validateSecretName('lower_case') !== null)
check('rejects a leading digit', validateSecretName('1TOKEN') !== null)
check('rejects an empty name', validateSecretName('') !== null)
check('rejects a 129-character name', validateSecretName(`A${'B'.repeat(128)}`) !== null)
check(
  'rejects reserved names',
  Array.from(RESERVED_SECRET_NAMES).every(name => validateSecretName(name) !== null),
)
check('accepts a normal value', validateSecretValue('sk-test-1234567890') === null)
check('rejects an empty value', validateSecretValue('') !== null)
check('rejects NUL bytes', validateSecretValue('abc\u0000def') !== null)
check('rejects embedded newlines', validateSecretValue('line1\nline2') !== null)
check('accepts a trailing newline (echo)', validateSecretValue('sk-test\n') === null)

// ---------------------------------------------------------------------------
// Store: scopes and override order
// ---------------------------------------------------------------------------
await setSecret({
  name: 'GLOBAL_TOKEN',
  value: 'global-value-123',
  scope: 'global',
})
await setSecret({
  name: 'PROJECT_TOKEN',
  value: 'project-value-456',
  scope: 'project',
  projectKey: projectA,
})
await setSecret({
  name: 'SHARED_TOKEN',
  value: 'global-shared-789',
  scope: 'global',
})
await setSecret({
  name: 'SHARED_TOKEN',
  value: 'project-shared-abc',
  scope: 'project',
  projectKey: projectA,
})

const file = getSecretsFilePath()
check('store file is created under the config dir', existsSync(file), file)
check(
  'store file lives at <config>/secrets.json',
  file === join(root, 'config', 'secrets.json'),
)

const raw = JSON.parse(readFileSync(file, 'utf8')) as {
  version?: number
  global?: Record<string, { value: string }>
  projects?: Record<string, Record<string, { value: string }>>
}
check('store file has version 1', raw.version === 1)
check('global secret is stored', raw.global?.GLOBAL_TOKEN?.value === 'global-value-123')

if (process.platform !== 'win32') {
  const mode = statSync(file).mode & 0o777
  check('store file is 0600', mode === 0o600, mode.toString(8))
} else {
  check('store file mode check skipped on Windows', true)
}

const leftovers = readdirSync(join(root, 'config')).filter(entry => entry.endsWith('.tmp'))
check('atomic write leaves no temporary files behind', leftovers.length === 0, leftovers.join(', '))

const loaded = await loadSecrets()
const resolvedA = resolveSecrets(loaded, projectA)
const resolvedB = resolveSecrets(loaded, projectB)
check('project secret resolves for its project', resolvedA.PROJECT_TOKEN === 'project-value-456')
check('project secret does not resolve for another project', resolvedB.PROJECT_TOKEN === undefined)
check('global secret resolves for every project', resolvedB.GLOBAL_TOKEN === 'global-value-123')
check('project scope overrides global scope', resolvedA.SHARED_TOKEN === 'project-shared-abc')
check('global scope applies when the project has no override', resolvedB.SHARED_TOKEN === 'global-shared-789')

const summariesA = summarizeSecrets(loaded, projectA)
const shared = summariesA.find(summary => summary.name === 'SHARED_TOKEN')
check(
  'effective summary reports the overriding scope',
  shared?.scope === 'project',
  shared?.scope,
)
check(
  'listSecretSummaries never exposes values',
  !JSON.stringify(listSecretSummaries(projectA)).includes('project-shared-abc'),
)

// Corrupt files are reported, not guessed.
try {
  parseSecretsFile('{not json')
  check('parseSecretsFile rejects invalid JSON', false)
} catch {
  check('parseSecretsFile rejects invalid JSON', true)
}
try {
  parseSecretsFile(JSON.stringify({ version: 2 }))
  check('parseSecretsFile rejects an unknown version', false)
} catch {
  check('parseSecretsFile rejects an unknown version', true)
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------
const redactor = createRedactor({ API_TOKEN: 'sk-live-abcdef123456' })
check('redacts the raw value', redactor.text('key=sk-live-abcdef123456') === 'key=[REDACTED:API_TOKEN]')
check(
  'redacts base64 of the value',
  !redactor.text(`b64 ${Buffer.from('sk-live-abcdef123456').toString('base64')}`).includes('c2stbGl2'),
)
check(
  'redacts base64url of the value',
  !redactor
    .text(Buffer.from('sk-live-abcdef123456').toString('base64url'))
    .includes('c2stbGl2'),
)
check(
  'redacts the JSON-escaped form',
  redactor.text(JSON.stringify({ k: 'sk-live-abcdef123456' })).includes('[REDACTED:API_TOKEN]'),
)
check(
  'redacts the URL-encoded form',
  redactor.text(encodeURIComponent('sk-live-abcdef123456')).includes('[REDACTED:API_TOKEN]'),
)

const shortRedactor = createRedactor({ TINY: 'abc' })
check('ignores secrets shorter than six characters', shortRedactor.active === false)
check('noop redactor returns the same object', noopIdentityCheck())

function noopIdentityCheck(): boolean {
  const value = { nested: ['abc', 1, true] }
  return shortRedactor.value(value) === value
}

const deep = redactor.value({
  output: 'token is sk-live-abcdef123456',
  list: ['sk-live-abcdef123456', 42],
  untouched: 7,
})
check('deep-redacts nested strings', deep.output.includes('[REDACTED:API_TOKEN]'))
check('deep-redacts array strings', deep.list[0] === '[REDACTED:API_TOKEN]')
check('deep-redaction keeps other values', deep.untouched === 7 && deep.list[1] === 42)

const clean = { text: 'nothing secret here' }
check('leaves clean values identical', redactor.value(clean) === clean)

type Node = { self?: Node; text: string }
const cyclic: Node = { text: 'sk-live-abcdef123456' }
cyclic.self = cyclic
check('handles cycles without throwing', redactor.value(cyclic).text.includes('[REDACTED'))

const withDate = { when: new Date(0), text: 'sk-live-abcdef123456' }
const redactedDate = redactor.value(withDate)
check(
  'leaves non-plain objects untouched',
  redactedDate.when instanceof Date && redactedDate.when.getTime() === 0,
)

check(
  'longer secrets win over substrings',
  createRedactor({ A: 'abcdef123', B: 'abcdef123456' }).text('abcdef123456') ===
    '[REDACTED:B]',
)

const longValue = `long-${'x'.repeat(5_000)}`
const longRedactor = createRedactor({ LONG_TOKEN: longValue })
check(
  'redacts raw values above the regex threshold',
  longRedactor.text(`prefix ${longValue} suffix`) ===
    'prefix [REDACTED:LONG_TOKEN] suffix',
)
check(
  'redacts base64 of long values',
  longRedactor
    .text(`b64 ${Buffer.from(longValue).toString('base64')}`)
    .includes('[REDACTED:LONG_TOKEN]'),
)

// ---------------------------------------------------------------------------
// Runtime: environment injection and store-backed redaction
// ---------------------------------------------------------------------------
process.env.ANTHROPIC_API_KEY = 'host-api-key-value'
process.env.FANG_SUBPROCESS_ENV_SCRUB = '1'
await setSecret({
  name: 'SHELL_TOKEN',
  value: 'shell-secret-xyz',
  scope: 'project',
  projectKey: currentProjectKey(),
})
invalidateSecretsCache()

const env = subprocessEnv()
const secretEnv = getSecretEnv()
check('getSecretEnv returns the project secret', secretEnv.SHELL_TOKEN === 'shell-secret-xyz')
check('subprocessEnv injects stored secrets', env.SHELL_TOKEN === 'shell-secret-xyz')
check(
  'subprocessEnv still scrubs host credentials',
  env.ANTHROPIC_API_KEY === undefined,
)

const runtimeRedactor = getRedactor()
check('runtime redactor is active with stored secrets', runtimeRedactor.active)
check(
  'redactSecretsText scrubs stored values',
  redactSecretsText('leaked shell-secret-xyz').includes('[REDACTED:SHELL_TOKEN]'),
)
const scrubbed = redactSecretsValue({ output: 'leaked shell-secret-xyz', code: 0 })
check(
  'redactSecretsValue scrubs tool output objects',
  scrubbed.output.includes('[REDACTED:SHELL_TOKEN]') && scrubbed.code === 0,
)

// Rotating a secret keeps the old value scrubbed.
await setSecret({
  name: 'SHELL_TOKEN',
  value: 'rotated-secret-xyz',
  scope: 'project',
  projectKey: currentProjectKey(),
})
invalidateSecretsCache()
check(
  'rotated values are still redacted',
  redactSecretsText('old shell-secret-xyz').includes('[REDACTED:SHELL_TOKEN]'),
)
check(
  'new value is redacted too',
  redactSecretsText('new rotated-secret-xyz').includes('[REDACTED:SHELL_TOKEN]'),
)

process.env.FANG_DISABLE_SECRETS = '1'
invalidateSecretsCache()
check('kill switch disables injection', Object.keys(getSecretEnv()).length === 0)
check('kill switch disables redaction', getRedactor().active === false && !isSecretsEnabled())
delete process.env.FANG_DISABLE_SECRETS
invalidateSecretsCache()

// ---------------------------------------------------------------------------
// Prompt section
// ---------------------------------------------------------------------------
const promptSection = getSecretsPromptSection()
check('prompt section lists secret names', promptSection?.includes('GLOBAL_TOKEN') === true)
check('prompt section hides values', promptSection?.includes('global-value-123') === false)
check('prompt section mentions RequestSecret', promptSection?.includes('RequestSecret') === true)

// ---------------------------------------------------------------------------
// RequestSecret tool
// ---------------------------------------------------------------------------
const context = {
  options: {},
  abortController: new AbortController(),
} as never
const missing = await RequestSecretTool.call(
  { name: 'MISSING_TOKEN', scope: 'global' },
  context,
  undefined,
  undefined as never,
)
check('tool reports a missing secret', missing.data.status === 'missing')
check('tool reports the requested scope when missing', missing.data.scope === 'global')

const block = RequestSecretTool.mapToolResultToToolResultBlockParam(missing.data, 'tool-1')
check('missing secret is an error result', 'is_error' in block && block.is_error === true)
check(
  'missing secret message warns against pasting into chat',
  typeof block.content === 'string' && block.content.includes('paste'),
)

const present = await RequestSecretTool.call(
  { name: 'GLOBAL_TOKEN', scope: 'project' },
  context,
  undefined,
  undefined as never,
)
check('tool reports an already-set secret', present.data.status === 'already_set')
check('tool reports the effective scope', present.data.scope === 'global')
const okBlock = RequestSecretTool.mapToolResultToToolResultBlockParam(present.data, 'tool-2')
check('set secret result is not an error', !('is_error' in okBlock) || okBlock.is_error !== true)

const badName = await RequestSecretTool.validateInput?.(
  { name: 'bad name' },
  context as never,
)
check('tool rejects an invalid name before execution', badName?.result === false)

// ---------------------------------------------------------------------------
// Removal and isolation
// ---------------------------------------------------------------------------
const removed = await removeSecret({
  name: 'SHELL_TOKEN',
  scope: 'project',
  projectKey: currentProjectKey(),
})
invalidateSecretsCache()
check('removeSecret deletes the entry', removed === true)
check(
  'removed secret is gone from the environment',
  getSecretEnv().SHELL_TOKEN === undefined,
)
check(
  'removed secret is still redacted from stale output',
  redactSecretsText('old rotated-secret-xyz').includes('[REDACTED:SHELL_TOKEN]'),
)
check(
  'removing an unknown secret returns false',
  (await removeSecret({
    name: 'NEVER_SET',
    scope: 'global',
  })) === false,
)

const leakedNotification = 'task notification quoting global-value-123'
enqueuePendingNotification({ value: leakedNotification, mode: 'task-notification' })
const queued = dequeue(command =>
  typeof command.value === 'string' && command.value.includes('task notification quoting'),
)
check(
  'queued task notifications are redacted',
  typeof queued?.value === 'string' &&
    queued.value.includes('[REDACTED:GLOBAL_TOKEN]') &&
    !queued.value.includes('global-value-123'),
  typeof queued?.value === 'string' ? queued.value : 'not dequeued',
)

check(
  'store still resolves after cache invalidation',
  loadSecretsSync().global.GLOBAL_TOKEN?.value === 'global-value-123',
)

await setSecret({
  name: 'TRIMMED_TOKEN',
  value: 'trim-me\n',
  scope: 'project',
  projectKey: projectA,
})
check(
  'stored values drop trailing newlines',
  resolveSecrets(loadSecretsSync(), projectA).TRIMMED_TOKEN === 'trim-me',
)
writeFileSync(file, `\n${readFileSync(file, 'utf8')}`)
check(
  'leading whitespace in the store file is tolerated',
  loadSecretsSync().global.GLOBAL_TOKEN?.value === 'global-value-123',
)

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
