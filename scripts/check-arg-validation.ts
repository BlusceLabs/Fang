#!/usr/bin/env bun
/**
 * Self-checks for tool argument-name validation (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-arg-validation.ts
 */
import { checkToolArgs, flagUnknownArgs } from '../src/tools/argValidation.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const parameters = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    mode: { type: 'string', enum: ['read', 'write'] },
    limit: { type: 'integer' },
  },
  required: ['path'],
}

// --- built-in tools -----------------------------------------------------------
const ok = checkToolArgs(parameters, { path: 'a.ts' }, { toolName: 'Read', builtin: true })
check('a complete call is accepted', ok.refusal === undefined && ok.unknown.length === 0)
check('the valid names are listed', ok.valid === 'path, mode, limit')

const missing = checkToolArgs(parameters, { mode: 'read' }, { toolName: 'Read', builtin: true })
check('a missing required argument is refused', missing.refusal?.includes('missing required argument(s): path') === true, missing.refusal)
check('the refusal names the tool and says it did not run', missing.refusal?.includes('Read is missing') === true && missing.refusal?.includes('NOT invoked') === true)
check(
  'enum choices are shown for a missing argument',
  checkToolArgs(
    { ...parameters, required: ['mode'] },
    {},
    { toolName: 'Read', builtin: true },
  ).refusal?.includes('mode (one of: read, write)') === true,
)

const unknown = checkToolArgs(parameters, { path: 'a.ts', colour: 'red' }, { toolName: 'Read', builtin: true })
check('an unknown argument is reported, not refused', unknown.refusal === undefined && JSON.stringify(unknown.unknown) === JSON.stringify(['colour']))

const compat = checkToolArgs(
  parameters,
  { legacy: true },
  { toolName: 'Read', builtin: true, compatArgs: ['legacy'] },
)
check('a compat argument suppresses missing checks', compat.refusal === undefined)

const selfChecked = checkToolArgs(parameters, {}, { toolName: 'Read', builtin: true, selfCheckedArgs: ['path'] })
check('a self-checked argument is not required', selfChecked.refusal === undefined)

// --- open or third-party schemas ---------------------------------------------
const thirdParty = checkToolArgs(parameters, { path: 'a.ts', colour: 'red' }, { toolName: 'mcp__x' })
check('a third-party open schema is not judged', thirdParty.refusal === undefined && thirdParty.unknown.length === 0)

const closed = { ...parameters, additionalProperties: false }
const closedThird = checkToolArgs(closed, { path: 'a.ts', colour: 'red' }, { toolName: 'mcp__x' })
check('a closed third-party schema refuses unknown names', closedThird.refusal?.includes('colour: not a parameter of mcp__x') === true, closedThird.refusal)
check('the closed refusal says the tool did not run', closedThird.refusal?.includes('NOT invoked') === true)

const wrapped = checkToolArgs(closed, { arguments: { path: 'a.ts' } }, { toolName: 'mcp__x' })
check(
  'a wrapped call gets the unwrap hint',
  wrapped.refusal?.includes('Do not wrap the arguments in an "arguments" field') === true,
)

const served = checkToolArgs(closed, { path: 'a.ts', extra: 1 }, {
  toolName: 'mcp__x',
  servedSchema: { properties: { extra: { type: 'number' } }, additionalProperties: false },
})
check('a name the served schema adds is not refused', served.refusal === undefined)

const servedMissing = checkToolArgs(parameters, {}, {
  toolName: 'Read',
  builtin: true,
  servedSchema: { required: [] },
})
check('the served schema decides required', servedMissing.refusal === undefined)

const unavailable = checkToolArgs(parameters, {}, {
  toolName: 'Read',
  builtin: true,
  servedSchema: null,
})
check('an unreadable served schema skips checks', unavailable.refusal === undefined && unavailable.unknown.length === 0)

const branchy = { ...parameters, anyOf: [{ required: ['mode'] }] }
const openRoot = checkToolArgs(branchy, {}, { toolName: 'Read', builtin: true })
check('a union-shaped root is not judged', openRoot.refusal === undefined)

check('a non-object args value is not judged', checkToolArgs(parameters, 'nope', { toolName: 'Read', builtin: true }).refusal === undefined)
check('a missing schema is not judged', checkToolArgs(undefined, {}, { toolName: 'Read', builtin: true }).refusal === undefined)

// --- flagging unknown names in the result ------------------------------------
const flagged = flagUnknownArgs(JSON.stringify({ ok: true }), 'Read', ['colour'], 'path, mode')
const payload = JSON.parse(flagged) as { ok: boolean; _warning: string }
check('the warning is added to a JSON object result', payload.ok === true && payload._warning.includes('colour: not a parameter of Read'), flagged)

const merged = flagUnknownArgs(JSON.stringify({ _warning: 'tool warning' }), 'Read', ['x'], 'path')
check('an existing warning is kept', (JSON.parse(merged) as { _warning: string })._warning.startsWith('tool warning'))

const repeated = flagUnknownArgs(merged, 'Read', ['x'], 'path')
check('a repeated warning is not duplicated', repeated === merged)

check('a non-JSON result is unchanged', flagUnknownArgs('plain text', 'Read', ['x'], 'path') === 'plain text')
check('a non-object result is unchanged', flagUnknownArgs('[1]', 'Read', ['x'], 'path') === '[1]')
check('no unknown names means no change', flagUnknownArgs('{"a":1}', 'Read', [], 'path') === '{"a":1}')

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
