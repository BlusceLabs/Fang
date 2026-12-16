/**
 * Checks for the interactive /secret command:
 * - argument parsing (actions, --global, error cases)
 * - list formatting (names and scopes only, never values)
 * - removal planning across project/global scopes
 * - store integration and command metadata
 *
 *   bun scripts/check-secret-command.ts
 */
import { mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

const root = join(tmpdir(), `fang-secret-cmd-check-${Date.now()}`)
mkdirSync(root, { recursive: true })
process.env.FANG_CONFIG_DIR = join(root, 'config')

import secretCommand from '../src/commands/secret/index.js'
import {
  formatSecretList,
  parseSecretArgs,
  planRemoveSecret,
  SECRET_USAGE,
} from '../src/commands/secret/format.js'
import {
  getSecretsFilePath,
  hasSecret,
  loadSecrets,
  removeSecret,
  setSecret,
  summarizeSecrets,
} from '../src/services/secrets/index.js'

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
// Argument parsing
// ---------------------------------------------------------------------------
const empty = parseSecretArgs('')
check(
  'no arguments lists secrets',
  empty.ok && empty.action === 'list' && empty.global === false,
)

const listAlias = parseSecretArgs('ls')
check('ls aliases list', listAlias.ok && listAlias.action === 'list')

const setGlobal = parseSecretArgs('set ELEVENLABS_API_KEY --global')
check(
  'set accepts a name and --global',
  setGlobal.ok &&
    setGlobal.action === 'set' &&
    setGlobal.name === 'ELEVENLABS_API_KEY' &&
    setGlobal.global === true,
)

const flagFirst = parseSecretArgs('--global add GITHUB_TOKEN')
check(
  'the global flag may precede the action',
  flagFirst.ok && flagFirst.action === 'set' && flagFirst.global === true,
)

const removeShort = parseSecretArgs('rm GITHUB_TOKEN')
check(
  'rm aliases remove',
  removeShort.ok && removeShort.action === 'remove' && removeShort.name === 'GITHUB_TOKEN',
)

const pathAction = parseSecretArgs('path')
check('path action parses', pathAction.ok && pathAction.action === 'path')

const helpFlag = parseSecretArgs('--help')
check('--help maps to help', helpFlag.ok && helpFlag.action === 'help')

const missingName = parseSecretArgs('set')
check('set without a name is rejected', !missingName.ok)

const extraArgs = parseSecretArgs('set TOKEN extra')
check('set with extra arguments is rejected', !extraArgs.ok)

const unknown = parseSecretArgs('frobnicate')
check('unknown actions are rejected', !unknown.ok)

const flagOnList = parseSecretArgs('list --global')
check('--global is rejected for list', !flagOnList.ok)

const flagOnly = parseSecretArgs('--global')
check('a bare --global flag is rejected', !flagOnly.ok)

const listExtra = parseSecretArgs('list foo')
check('list with arguments is rejected', !listExtra.ok)

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
const storePath = getSecretsFilePath()
const emptyText = formatSecretList([], storePath)
check('empty list explains there are no secrets', emptyText.includes('No environment secrets'))
check('empty list shows the store path', emptyText.includes(storePath))
check('empty list points at /secret set', emptyText.includes('/secret set'))

await setSecret({
  name: 'PROJECT_TOKEN',
  value: 'project-secret-value-123',
  scope: 'project',
  projectKey: 'C:/demo',
})
await setSecret({
  name: 'GLOBAL_TOKEN',
  value: 'global-secret-value-123',
  scope: 'global',
})
await setSecret({
  name: 'SHARED_TOKEN',
  value: 'global-shared-value-123',
  scope: 'global',
})
await setSecret({
  name: 'SHARED_TOKEN',
  value: 'project-shared-value-456',
  scope: 'project',
  projectKey: 'C:/demo',
})

const store = await loadSecrets()
const summaries = summarizeSecrets(store, 'C:/demo')
const listText = formatSecretList(summaries, storePath, Date.now())
check('list includes project secrets', listText.includes('PROJECT_TOKEN'))
check('list includes global secrets', listText.includes('GLOBAL_TOKEN'))
check('list reports the project scope', /PROJECT_TOKEN\s+project/.test(listText))
check('list reports the global scope', /GLOBAL_TOKEN\s+global/.test(listText))
check('list reports the effective scope of overrides', /SHARED_TOKEN\s+project/.test(listText))
check('list never prints values', !listText.includes('secret-value-'))
check('list never prints the override value', !listText.includes('shared-value-'))
check('list prints the store path', listText.includes(storePath))

const shadowedText = formatSecretList(
  summaries,
  storePath,
  Date.now(),
  new Set(['SHARED_TOKEN']),
)
check(
  'list marks a project secret that overrides a global one',
  /SHARED_TOKEN\s+project.*\(overrides global\)/.test(shadowedText),
)
check(
  'list does not mark secrets without a global counterpart',
  !/PROJECT_TOKEN.*overrides global/.test(shadowedText),
)

// ---------------------------------------------------------------------------
// Removal planning
// ---------------------------------------------------------------------------
const projectPlan = planRemoveSecret('PROJECT_TOKEN', false, summaries, false)
check(
  'remove deletes the project secret by default',
  projectPlan.kind === 'remove' && projectPlan.scope === 'project',
)

const wrongScope = planRemoveSecret('PROJECT_TOKEN', true, summaries, false)
check(
  '--global reports a missing global secret',
  wrongScope.kind === 'missing' && wrongScope.message.includes('global scope'),
)

const globalPlan = planRemoveSecret('GLOBAL_TOKEN', false, summaries, true)
check(
  'remove finds an unscoped global secret',
  globalPlan.kind === 'remove' && globalPlan.scope === 'global',
)

const sharedPlan = planRemoveSecret('SHARED_TOKEN', false, summaries, true)
check(
  'remove prefers the effective project override',
  sharedPlan.kind === 'remove' && sharedPlan.scope === 'project',
)

const sharedGlobalPlan = planRemoveSecret('SHARED_TOKEN', true, summaries, true)
check(
  '--global removes the shadowed global secret',
  sharedGlobalPlan.kind === 'remove' && sharedGlobalPlan.scope === 'global',
)

const missingPlan = planRemoveSecret('NEVER_SET', false, summaries, false)
check(
  'remove reports an unknown name',
  missingPlan.kind === 'missing' && missingPlan.message.includes('NEVER_SET'),
)

// ---------------------------------------------------------------------------
// Store integration
// ---------------------------------------------------------------------------
check('hasSecret sees the global entry', hasSecret('GLOBAL_TOKEN', 'global'))
check(
  'hasSecret does not confuse scopes',
  !hasSecret('GLOBAL_TOKEN', 'project', 'C:/demo'),
)

const removed = await removeSecret({ name: 'GLOBAL_TOKEN', scope: 'global' })
check('removeSecret deletes the global entry', removed && !hasSecret('GLOBAL_TOKEN', 'global'))
const afterRemoval = formatSecretList(
  summarizeSecrets(await loadSecrets(), 'C:/demo'),
  storePath,
)
check('removed secrets disappear from the list', !afterRemoval.includes('GLOBAL_TOKEN'))
check('remaining secrets stay listed', afterRemoval.includes('PROJECT_TOKEN'))

// ---------------------------------------------------------------------------
// Command metadata
// ---------------------------------------------------------------------------
check('command is a local-jsx command', secretCommand.type === 'local-jsx')
check('command name is secret', secretCommand.name === 'secret')
check(
  'command has a description',
  secretCommand.description.toLowerCase().includes('secret'),
)
check('command documents the global flag', (secretCommand.argumentHint ?? '').includes('--global'))
check('command is immediate', secretCommand.immediate === true)
check('command lazily loads its implementation', typeof secretCommand.load === 'function')
check(
  'usage documents set and remove',
  SECRET_USAGE.includes('/secret set NAME') &&
    SECRET_USAGE.includes('/secret remove NAME'),
)
check(
  'usage never asks for a value on the command line',
  !SECRET_USAGE.includes('set NAME VALUE'),
)

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
