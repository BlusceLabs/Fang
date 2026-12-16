/**
 * Checks for warming:
 * - duration parsing and configuration normalization
 * - the scheduler with a fake clock: interval, idle window, request resets,
 *   in-flight suppression, cache-miss stop, failure retry
 * - the transient keep-alive prompt never mutates history
 *
 *   bun scripts/check-warming.ts
 */
Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

import {
  buildWarmingMessages,
  parseDurationMs,
  resolveWarmingConfig,
  WarmingScheduler,
  type WarmingConfig,
  type WarmingSnapshot,
  type WarmingUsage,
} from '../src/services/warming/index.js'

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
// Duration parsing and config normalization
// ---------------------------------------------------------------------------
check('numbers are milliseconds', parseDurationMs(1200) === 1200)
check('"30 minutes"', parseDurationMs('30 minutes') === 1_800_000)
check('"4m"', parseDurationMs('4m') === 240_000)
check('"90s"', parseDurationMs('90s') === 90_000)
check('"1 hour"', parseDurationMs('1 hour') === 3_600_000)
check('"500ms"', parseDurationMs('500ms') === 500)
check('fractions are allowed', parseDurationMs('1.5s') === 1500)
check('garbage is rejected', parseDurationMs('soon') === null)
check('zero is rejected', parseDurationMs(0) === null && parseDurationMs('0m') === null)
check('negatives are rejected', parseDurationMs(-5) === null)

check('unset means off', resolveWarmingConfig(undefined) === null)
check('false means off', resolveWarmingConfig(false) === null)
const defaults = resolveWarmingConfig(true)
check(
  'true uses the defaults',
  defaults?.intervalMs === 240_000 && defaults?.durationMs === 1_800_000 && Boolean(defaults?.prompt),
)
const partial = resolveWarmingConfig({ interval: '2 minutes' })
check(
  'object form merges over the defaults',
  partial?.intervalMs === 120_000 && partial?.durationMs === 1_800_000,
)
check('invalid durations disable warming', resolveWarmingConfig({ interval: 'soon' }) === null)
check(
  'interval must be shorter than duration',
  resolveWarmingConfig({ interval: '1 hour' }) === null,
)

// ---------------------------------------------------------------------------
// Scheduler harness: fake clock and timer queue
// ---------------------------------------------------------------------------
class FakeClock {
  now = 0
  private timers: Array<{ at: number; fn: () => void; id: number; done: boolean }> = []
  private nextId = 1

  setTimeout = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId++
    this.timers.push({ at: this.now + ms, fn, id, done: false })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  clearTimeout = (handle: ReturnType<typeof setTimeout>): void => {
    const timer = this.timers.find(t => t.id === (handle as unknown as number))
    if (timer) timer.done = true
  }

  async advance(ms: number, scheduler: WarmingScheduler): Promise<void> {
    const target = this.now + ms
    for (;;) {
      const due = this.timers
        .filter(t => !t.done && t.at <= target)
        .sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.now = due.at
      due.done = true
      due.fn()
      await scheduler.flush()
    }
    this.now = target
  }
}

function harness(config: Partial<WarmingConfig> = {}) {
  const clock = new FakeClock()
  const sent: Array<{ snapshot: WarmingSnapshot; prompt: string }> = []
  const usage: Array<WarmingUsage | Error> = []
  const logs: string[] = []
  const scheduler = new WarmingScheduler(
    { prompt: 'keep warm', intervalMs: 1000, durationMs: 5000, ...config },
    {
      now: () => clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      log: message => logs.push(message),
      send: async (snapshot, prompt) => {
        sent.push({ snapshot, prompt })
        const next = usage.shift()
        if (next instanceof Error) throw next
        return next
      },
    },
  )
  return { clock, sent, usage, logs, scheduler }
}

// ---------------------------------------------------------------------------
// Interval and idle window
// ---------------------------------------------------------------------------
{
  const { clock, sent, scheduler } = harness()
  const snapshot: WarmingSnapshot = { system: 'sys', messages: [{ role: 'user', content: 'hi' }] }
  scheduler.requestFinished(snapshot)
  check('a finished request schedules warming', scheduler.isActive() && sent.length === 0)

  await clock.advance(999, scheduler)
  check('nothing is sent before the interval', sent.length === 0)

  await clock.advance(1, scheduler)
  check('a warm is sent at the interval', sent.length === 1)
  check('the keep-alive prompt is used', sent[0]?.prompt === 'keep warm')
  check('the snapshot is re-sent', sent[0]?.snapshot === snapshot)

  await clock.advance(4000, scheduler)
  check('warming repeats every interval', sent.length === 4, `${sent.length}`)
  check('warming stops when the idle window elapses', scheduler.isStopped())

  await clock.advance(10_000, scheduler)
  check('nothing is sent after stopping', sent.length === 4)
}

// ---------------------------------------------------------------------------
// Real requests reset the window
// ---------------------------------------------------------------------------
{
  const { clock, sent, scheduler } = harness()
  scheduler.requestFinished({ messages: [] })
  await clock.advance(1500, scheduler)
  check('first warm went out', sent.length === 1)

  scheduler.requestStarted()
  await clock.advance(2000, scheduler)
  check('a real request cancels the pending warm', sent.length === 1)

  scheduler.requestFinished({ messages: [{ role: 'user', content: 'second' }] })
  await clock.advance(1000, scheduler)
  check('the next request restarts the window', sent.length === 2)
  check(
    'the newest snapshot is warmed',
    JSON.stringify(sent[1]?.snapshot.messages) === JSON.stringify([{ role: 'user', content: 'second' }]),
  )

  scheduler.requestStarted()
  scheduler.requestFinished(null)
  await clock.advance(1000, scheduler)
  check('a null finish resumes instead of stalling', sent.length === 3)
}

// ---------------------------------------------------------------------------
// Cache miss, failures
// ---------------------------------------------------------------------------
{
  const h = harness()
  h.usage.push({ cache_read_input_tokens: 0 })
  h.scheduler.requestFinished({ messages: [] })
  await h.clock.advance(1000, h.scheduler)
  check('a reported cache miss stops warming', h.scheduler.isStopped() && h.sent.length === 1)
  await h.clock.advance(5000, h.scheduler)
  check('no warms after a cache miss', h.sent.length === 1)
}
{
  const { clock, sent, usage, logs, scheduler } = harness()
  usage.push(new Error('network down'))
  scheduler.requestFinished({ messages: [] })
  await clock.advance(1000, scheduler)
  check('a failed warm is logged', logs.some(line => line.includes('network down')))
  await clock.advance(1000, scheduler)
  check('warming retries at the next interval', sent.length === 2)
}

// ---------------------------------------------------------------------------
// Transient prompt
// ---------------------------------------------------------------------------
{
  const snapshot: WarmingSnapshot = {
    messages: [{ role: 'user', content: 'history' }],
  }
  const messages = buildWarmingMessages(snapshot, 'ping')
  check('the keep-alive prompt is appended', messages.length === 2 && messages[1]?.content === 'ping')
  check('the snapshot history is not mutated', snapshot.messages.length === 1)
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
