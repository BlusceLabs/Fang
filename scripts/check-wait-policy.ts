#!/usr/bin/env bun
/**
 * Self-checks for the background-process wait policy (this checkout has no
 * test framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-wait-policy.ts
 */
import {
  createWaitPolicy,
  finiteStopNote,
  pollToWaitNote,
  shouldPromote,
  waitStopNote,
  WAIT_PROMOTE_AFTER,
} from '../src/tasks/waitPolicy.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- counting unchanged observations ------------------------------------------
{
  const policy = createWaitPolicy()
  check('the first silent check counts', policy.observe('s1', 0) === 1)
  check('a second silent check promotes', shouldPromote(policy.observe('s1', 0)))
  check('the default threshold is two', WAIT_PROMOTE_AFTER === 2)
}
{
  const policy = createWaitPolicy()
  policy.observe('s1', 0)
  policy.observe('s1', 0)
  check('new output resets the count', policy.observe('s1', 120) === 0)
  check('silence after output counts again', policy.observe('s1', 120) === 1)
}
{
  const policy = createWaitPolicy()
  check('sessions are counted separately', policy.observe('a', 0) === 1 && policy.observe('b', 0) === 1)
  check('a second observation of one does not affect the other', policy.observe('a', 0) === 2)
}
check('a low count does not promote', !shouldPromote(1))
check('a custom threshold applies', shouldPromote(3, 3) && !shouldPromote(2, 3))

// --- bounds and cleanup ---------------------------------------------------------
{
  const policy = createWaitPolicy({ maxTracked: 2 })
  policy.observe('a', 0)
  policy.observe('b', 0)
  policy.observe('c', 0)
  check('the oldest session is evicted', policy.size === 2)
  check('an evicted session starts over', policy.observe('a', 0) === 1)
}
{
  const policy = createWaitPolicy()
  policy.observe('s1', 0)
  policy.forget('s1')
  check('forget drops one session', policy.size === 0 && policy.observe('s1', 0) === 1)
  policy.observe('s2', 0)
  policy.reset()
  check('reset drops everything', policy.size === 0)
}

// --- notes ------------------------------------------------------------------------
check('the stop note names the session', waitStopNote('ses_1').includes('ses_1'))
check('the stop note says not to poll again', waitStopNote('ses_1').includes('Do NOT call wait or poll'))
check('the finite note explains the stop gate', finiteStopNote('ses_1').includes('one-shot run'))
check('the poll note points at a blocking wait', pollToWaitNote('ses_1').includes('block on it with a wait'))

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
