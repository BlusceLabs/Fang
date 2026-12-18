#!/usr/bin/env bun
/**
 * Self-checks for command-queue admission (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Reusing a queued item's uuid is a retry: the first admission wins and the
 * retried payload is ignored. The same uuid in a different mode is a
 * different item, and a uuid can be admitted again after it leaves the queue.
 *
 * Run: bun scripts/check-command-queue.ts
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// Sandbox the XDG roots before the queue's storage imports read them.
const sandbox = mkdtempSync(join(tmpdir(), 'fang-queue-'))
process.env.HOME = sandbox
process.env.XDG_DATA_HOME = join(sandbox, 'data')
process.env.XDG_CACHE_HOME = join(sandbox, 'cache')
process.env.XDG_STATE_HOME = join(sandbox, 'state')
process.env.FANG_CONFIG_DIR = join(sandbox, 'config')

const queue = await import('../src/utils/messageQueueManager.js')
const queued = () => queue.getCommandQueue()
const id = (value: string) =>
  value as unknown as Parameters<typeof queue.enqueue>[0]['uuid']

try {
  const user = id('user-1')
  queue.enqueue({ value: 'first', mode: 'prompt', uuid: user })
  queue.enqueue({ value: 'retry', mode: 'prompt', uuid: user })
  check('a repeated uuid is admitted once', queued().length === 1)
  check('the first payload wins', queued()[0]?.value === 'first')

  queue.enqueue({ value: 'shell', mode: 'bash', uuid: user })
  check(
    'the same uuid in another mode is a different item',
    queued().length === 2,
  )

  queue.enqueue({ value: 'a', mode: 'prompt' })
  queue.enqueue({ value: 'b', mode: 'prompt' })
  check('commands without a uuid are never deduplicated', queued().length === 4)

  queue.resetCommandQueue()
  queue.enqueue({ value: 'again', mode: 'prompt', uuid: user })
  check('a uuid can be re-admitted after it leaves the queue', queued().length === 1)

  queue.resetCommandQueue()
  queue.enqueuePendingNotification({
    value: 'note 1',
    mode: 'task-notification',
    uuid: id('note-1'),
  })
  queue.enqueuePendingNotification({
    value: 'note 2',
    mode: 'task-notification',
    uuid: id('note-1'),
  })
  check('notifications deduplicate the same way', queued().length === 1)
  check('the first notification wins', queued()[0]?.value === 'note 1')
  check(
    'notifications default to the later priority',
    queued()[0]?.priority === 'later',
  )
} finally {
  queue.resetCommandQueue()
  rmSync(sandbox, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
