#!/usr/bin/env bun
/**
 * Self-checks for the reload scheduler (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-reload-scheduler.ts
 */
import { createReloadScheduler } from '../src/utils/reloadScheduler.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** A deterministic timer queue: advance(ms) fires everything that is due. */
function fakeClock() {
  let now = 0
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    setTimeout: (fn: () => void, ms: number): unknown => {
      const id = nextId++
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout: (handle: unknown): void => {
      timers.delete(handle as number)
    },
    advance: async (ms: number): Promise<void> => {
      now += ms
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now) {
          timers.delete(id)
          timer.fn()
        }
      }
      await flush()
    },
    pending: (): number => timers.size,
  }
}

// --- a burst collapses into one reload ---------------------------------------
const clock = fakeClock()
let calls = 0
const scheduler = createReloadScheduler({
  reload: () => {
    calls++
  },
  debounceMs: 100,
  setTimeout: clock.setTimeout,
  clearTimeout: clock.clearTimeout,
})
scheduler.request()
scheduler.request()
scheduler.request()
await clock.advance(99)
check('a burst is debounced', calls === 0)
await clock.advance(1)
await scheduler.idle()
check('the burst runs one reload', calls === 1)
check('nothing is left pending', clock.pending() === 0)

// --- a request during a reload runs exactly once more ------------------------
const clock2 = fakeClock()
let overlappingCalls = 0
let resolveFirst: (() => void) | undefined
const overlapping = createReloadScheduler({
  reload: () => {
    overlappingCalls++
    if (overlappingCalls === 1) {
      return new Promise<void>(resolve => {
        resolveFirst = resolve
      })
    }
  },
  debounceMs: 100,
  setTimeout: clock2.setTimeout,
  clearTimeout: clock2.clearTimeout,
})
overlapping.request()
await clock2.advance(100)
check('the first reload started', overlappingCalls === 1)
overlapping.request()
overlapping.request()
resolveFirst!()
await flush()
await clock2.advance(100)
await overlapping.idle()
check('requests during a reload coalesce into one follow-up', overlappingCalls === 2)

// --- idle waits for the follow-up --------------------------------------------
const clock3 = fakeClock()
let settled = 0
const slow = createReloadScheduler({
  reload: async () => {
    settled++
  },
  debounceMs: 50,
  setTimeout: clock3.setTimeout,
  clearTimeout: clock3.clearTimeout,
})
slow.request()
const idle = slow.idle()
await clock3.advance(50)
let idleResolved = false
void idle.then(() => {
  idleResolved = true
})
await flush()
check('idle resolves after the reload', idleResolved && settled === 1)

// --- dispose cancels pending work --------------------------------------------
const clock4 = fakeClock()
let disposedCalls = 0
const disposable = createReloadScheduler({
  reload: () => {
    disposedCalls++
  },
  debounceMs: 100,
  setTimeout: clock4.setTimeout,
  clearTimeout: clock4.clearTimeout,
})
disposable.request()
disposable.dispose()
await clock4.advance(100)
check('dispose cancels a pending reload', disposedCalls === 0)

// --- errors are reported and the scheduler stays usable ---------------------
const clock5 = fakeClock()
const errors: unknown[] = []
let errorCalls = 0
const failing = createReloadScheduler({
  reload: () => {
    errorCalls++
    if (errorCalls === 1) throw new Error('boom')
  },
  debounceMs: 10,
  onError: error => errors.push(error),
  setTimeout: clock5.setTimeout,
  clearTimeout: clock5.clearTimeout,
})
failing.request()
await clock5.advance(10)
await failing.idle()
check('a reload error is reported', errors.length === 1 && (errors[0] as Error).message === 'boom')
failing.request()
await clock5.advance(10)
await failing.idle()
check('the scheduler keeps working after an error', errorCalls === 2)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
