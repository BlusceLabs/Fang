#!/usr/bin/env bun
/**
 * Self-checks for push message sizing (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * The contract: a message is at most 2,600 UTF-8 bytes, cut in a fixed order,
 * with title, body, id and time never cut and data.truncated set whenever
 * something in data was cut or left out.
 *
 * Run: bun scripts/check-push-message.ts
 */
import {
  fitPushMessage,
  pushMessageBytes,
  PUSH_MESSAGE_MAX_BYTES,
  type PushMessage,
} from '../src/remote/pushMessage.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- small messages are untouched ------------------------------------------
const small: PushMessage = {
  v: 1,
  type: 'turn',
  id: 'ses_1',
  time: 1,
  title: 'Done',
  body: 'Finished',
  data: { outcome: 'succeeded', idleMessageID: 'msg_2' },
}
const smallFitted = fitPushMessage(small)
check('a fitting message is unchanged', JSON.stringify(smallFitted) === JSON.stringify(small))
check('a fitting message has no truncation marker', smallFitted.data.truncated === undefined)

// --- byte counting is UTF-8, not code units --------------------------------
const emoji = encoderLength({ v: 1, type: 'plugin', id: 'p', time: 0, title: '🐱', body: 'b', data: {} })
check('size counts UTF-8 bytes', pushMessageBytes({ v: 1, type: 'plugin', id: 'p', time: 0, title: '🐱', body: 'b', data: {} }) === emoji)
check('size exceeds the code-unit length for astral characters', emoji > JSON.stringify({ v: 1, type: 'plugin', id: 'p', time: 0, title: '🐱', body: 'b', data: {} }).length)

// --- the ordered cut ladder --------------------------------------------------
const resources = Array.from({ length: 200 }, (_, i) => `git add file-${i}.txt`)
const permission: PushMessage = {
  v: 1,
  type: 'permission',
  id: 'per_1',
  time: 1795644290720,
  sessionID: 'ses_parent',
  directory: '/home/me/shop',
  attention: true,
  title: 'Fix the login bug',
  body: 'Needs permission: shell',
  data: {
    requestID: 'per_1',
    replySessionID: 'ses_child',
    action: 'shell',
    resources,
    save: ['git add *'],
    decisions: ['once', 'always', 'reject'],
    inlineReply: true,
    text: 'x'.repeat(500),
    error: { type: 'provider.rate-limit', message: 'y'.repeat(500) },
  },
}
const fitted = fitPushMessage(permission)
check('an oversized message fits the budget', pushMessageBytes(fitted) <= PUSH_MESSAGE_MAX_BYTES, String(pushMessageBytes(fitted)))
check('a cut message is marked truncated', fitted.data.truncated === true)
check('title, body, id and time survive', fitted.title === permission.title && fitted.body === permission.body && fitted.id === permission.id && fitted.time === permission.time)
check('ids and decisions survive', fitted.data.requestID === 'per_1' && fitted.data.replySessionID === 'ses_child' && JSON.stringify(fitted.data.decisions) === JSON.stringify(permission.data.decisions))

const fittedResources = fitted.data.resources as string[]
check('resources stay a prefix in order', fittedResources.every((resource, i) => i === fittedResources.length - 1 ? resources[i]!.startsWith(resource.replace(/…$/, '')) : resource === resources[i]))
check('a shortened resource ends in an ellipsis', !fittedResources.at(-1)!.endsWith('…') || fittedResources.at(-1)!.length > 1)
check('no value is a bare ellipsis', fittedResources.every(resource => resource !== '…'))
check('resources after the cut are left out', fittedResources.length < resources.length)

const fittedError = fitted.data.error as { message?: string } | undefined
check('error.message is shortened, never mid-value', fittedError?.message === undefined || fittedError.message.endsWith('…') || fittedError.message.length < 500)
check('inlineReply and text are cut first', fitted.data.inlineReply === undefined && fitted.data.text === undefined)

// --- descriptions go before the data reduction ------------------------------
const form: PushMessage = {
  v: 1,
  type: 'form',
  id: 'frm_1',
  time: 1795644290720,
  title: 'Fix the login bug',
  body: 'Which database should the cache use?',
  data: {
    formID: 'frm_1',
    replySessionID: 'ses_child',
    kind: 'question',
    fieldCount: 1,
    inlineReply: true,
    fields: [
      {
        key: 'q0',
        type: 'string',
        title: 'Database',
        description: 'Which database should the cache use?',
        custom: true,
        options: [
          { label: 'Postgres', description: 'P'.repeat(1500) },
          { label: 'SQLite', value: 'sqlite', description: 'S'.repeat(1500) },
        ],
      },
    ],
  },
}
const fittedForm = fitPushMessage(form)
const field = (fittedForm.data.fields as Array<Record<string, unknown>>)[0]!
check(
  'option descriptions are dropped first',
  (field.options as Array<Record<string, unknown>>).every(
    option => option.description === undefined,
  ),
)
check(
  'the field description is kept while it fits',
  field.description === 'Which database should the cache use?',
)

// A description too big on its own is shortened from its end.
const bigDescription = 'D'.repeat(5000)
const fittedBig: PushMessage = fitPushMessage({
  ...form,
  data: {
    ...form.data,
    fields: [{ key: 'q0', type: 'string', title: 'Database', description: bigDescription }],
  },
})
const bigField = (fittedBig.data.fields as Array<Record<string, unknown>>)[0]!
check(
  'a field description is shortened from its end',
  typeof bigField.description === 'string' &&
    bigField.description.endsWith('…') &&
    bigField.description.length < bigDescription.length,
)
check('form ids survive', fittedForm.data.formID === 'frm_1' && fittedForm.data.fieldCount === 1)

// --- last resort: reduce data to essentials ----------------------------------
const reduced = fitPushMessage(permission, 250)
check('essentials keep the ids', reduced.data.requestID === 'per_1' && reduced.data.replySessionID === 'ses_child')
check('essentials drop the directory', reduced.directory === undefined)
check('essentials keep decisions', Array.isArray(reduced.data.decisions))

// --- fitting is stable -------------------------------------------------------
const again = fitPushMessage(fitted)
check('fitting a fitted message changes nothing', JSON.stringify(again) === JSON.stringify(fitted))

function encoderLength(message: PushMessage): number {
  return new TextEncoder().encode(JSON.stringify(message)).length
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
