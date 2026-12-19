#!/usr/bin/env bun
/**
 * Self-checks for the guided tour (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-tour.ts
 */
import {
  FULL_TOUR,
  parseTourInput,
  presetSteps,
  QUICK_TOUR,
  stepIndex,
  TOUR_PRESETS,
} from '../src/components/Tour/tourSteps.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- built-in tours -----------------------------------------------------------
check('quick and full are the presets', JSON.stringify(TOUR_PRESETS) === JSON.stringify(['quick', 'full']))
check('quick is the four essentials', QUICK_TOUR.length === 4)
check('full extends quick', FULL_TOUR.length > QUICK_TOUR.length)
check(
  'full starts with quick',
  QUICK_TOUR.every((step, i) => FULL_TOUR[i] === step),
)
check('presetSteps selects', presetSteps('quick') === QUICK_TOUR && presetSteps('full') === FULL_TOUR)
check(
  'every built-in step has something to show',
  FULL_TOUR.every(step => step.target || step.title || step.text),
)

// --- input parsing ------------------------------------------------------------
const bare = parseTourInput({})
check('no argument starts the full tour', bare.ok && bare.steps.length === FULL_TOUR.length && bare.preset === undefined)

const quick = parseTourInput({ preset: 'Quick' })
check('a preset is case-insensitive', quick.ok && quick.preset === 'quick' && quick.steps.length === 4)

const unknown = parseTourInput({ preset: 'tour' })
check('an unknown preset is rejected', !unknown.ok && unknown.error.includes('preset must be one of'))

const both = parseTourInput({ preset: 'quick', steps: [{ title: 'x' }] })
check(
  'a preset and steps are mutually exclusive',
  !both.ok && both.error.includes('not both') === true,
)

const custom = parseTourInput({
  steps: [{ title: 'First', text: 'Look here' }, { target: 'the input box' }],
})
check('custom steps are accepted in order', custom.ok && custom.steps.length === 2 && custom.steps[0]!.title === 'First')
check('a target-only step is valid', custom.ok && custom.steps[1]!.target === 'the input box')

check('an empty steps array is rejected', !parseTourInput({ steps: [] }).ok)
check('a non-array is rejected', !parseTourInput({ steps: 'nope' }).ok)
check('a non-object step is rejected', (() => { const r = parseTourInput({ steps: ['nope'] }); return !r.ok && r.error.includes('steps[0]') })())
check(
  'a step with nothing to show is rejected',
  (() => { const r = parseTourInput({ steps: [{ side: 'top' }] }); return !r.ok && r.error.includes('steps[0] needs') })(),
)
check(
  'unknown step keys are dropped',
  (() => {
    const r = parseTourInput({ steps: [{ title: 'x', selector: '.dom-only' }] })
    return r.ok && !('selector' in r.steps[0]!)
  })(),
)

// --- position -----------------------------------------------------------------
check('no position starts at the first step', stepIndex(undefined, 5) === 0)
check('a position is kept', stepIndex(2, 5) === 2)
check('a position past the end is clamped', stepIndex(99, 5) === 4)
check('a negative position is clamped', stepIndex(-3, 5) === 0)
check('an empty list is safe', stepIndex(3, 0) === 0)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
