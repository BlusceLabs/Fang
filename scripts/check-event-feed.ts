#!/usr/bin/env bun
/**
 * Self-checks for the event feed (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-event-feed.ts
 */
import {
  EventFeed,
  FeedEncodingError,
  SubscriberOverflowError,
} from '../src/utils/eventFeed.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

async function failure(iterator: AsyncIterator<unknown>): Promise<Error> {
  try {
    await iterator.next()
  } catch (error) {
    return error as Error
  }
  return new Error('expected a failure')
}

// --- encode once for many subscribers ---------------------------------------
let encodes = 0
const feed = new EventFeed<string>({
  encode: event => {
    encodes++
    return String(event)
  },
})
check('nothing is encoded without subscribers', feed.publish('gone') === 0 && encodes === 0)

const a = feed.subscribe()
const b = feed.subscribe()
check('one publish accepts for both', feed.publish('one') === 2)
check('the event is encoded once', encodes === 1)
check('subscribers get identical frames', (await a.next()).value === 'one' && (await b.next()).value === 'one')

// --- filtering happens before encoding and capacity --------------------------
const filtered = new EventFeed<string>({
  encode: event => String(event),
  filter: event => event !== 'internal',
  capacity: 1,
})
const f = filtered.subscribe()
check('a filtered event is not accepted', filtered.publish('internal') === 0)
check('a filtered event does not consume capacity', filtered.publish('public') === 1)
check('the filtered subscriber got the public event', (await f.next()).value === 'public')

// --- independent overflow ----------------------------------------------------
const bounded = new EventFeed<string>({ encode: e => String(e), capacity: 2 })
const slow = bounded.subscribe()
const fast = bounded.subscribe()
bounded.publish('1')
check('fast consumes one', (await fast.next()).value === '1')
bounded.publish('2')
check('fast consumes two', (await fast.next()).value === '2')
bounded.publish('3')
check('the overflow-causing frame is not accepted by the slow subscriber', (await slow.next()).value === '1')
check('previously accepted frames drain first', (await slow.next()).value === '2')
const overflow = await failure(slow)
check('the slow subscriber fails with overflow', overflow instanceof SubscriberOverflowError, overflow.message)
check('the healthy subscriber still gets the frame', (await fast.next()).value === '3')
bounded.publish('4')
check('publication continues after an overflow', (await fast.next()).value === '4')

// --- encoding failure --------------------------------------------------------
const fragile = new EventFeed<string>({
  encode: event => {
    if (event === 'bad') throw new Error('boom')
    return String(event)
  },
})
const x = fragile.subscribe()
const y = fragile.subscribe()
fragile.publish('ok')
fragile.publish('bad')
check('a prior frame drains before the failure', (await x.next()).value === 'ok')
const xError = await failure(x)
check('the second subscriber drains too', (await y.next()).value === 'ok')
const yError = await failure(y)
check('an encoding failure fails current subscribers', xError instanceof FeedEncodingError && yError instanceof FeedEncodingError)
check('the cause is preserved', (xError.cause as Error)?.message === 'boom')
const later = fragile.subscribe()
fragile.publish('after')
check('the feed stays available for later subscribers', (await later.next()).value === 'after')

// --- subscriber lifecycle ----------------------------------------------------
const lifecycle = new EventFeed<string>({ encode: e => String(e) })
const l = lifecycle.subscribe()
await l.return!()
check('a returned subscriber is removed', lifecycle.subscriberCount === 0 && lifecycle.publish('x') === 0)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
