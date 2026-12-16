#!/usr/bin/env bun
/**
 * Self-checks for the replacement coordinator (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-replacement-coordinator.ts
 */
import {
  ReplacementCoordinator,
  sameRegistration,
} from '../src/utils/replacementCoordinator.js'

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
// sameRegistration
// ---------------------------------------------------------------------------
const shared = { a: 1 }
check('primitives compare by identity', sameRegistration('a', 'a') && !sameRegistration('a', 'b'))
check('arrays compare element-wise', sameRegistration([shared, 2], [shared, 2]))
check('array elements use identity', !sameRegistration([{ a: 1 }], [{ a: 1 }]))
check('different lengths differ', !sameRegistration([1], [1, 2]))
check('nested arrays compare recursively', sameRegistration([[shared], 1], [[shared], 1]))

// ---------------------------------------------------------------------------
// Basic generations
// ---------------------------------------------------------------------------
const registry = new Map<string, unknown>([['provider', 'base']])
const coordinator = new ReplacementCoordinator()
const restores: unknown[] = []
const restore = (value: unknown): boolean => {
  restores.push(value)
  registry.set('provider', value)
  return true
}

const a = coordinator.acquire('provider', {
  current: 'gen-a',
  previous: registry.get('provider'),
  restore,
})
registry.set('provider', a.current)
const b = coordinator.acquire('provider', {
  current: 'gen-b',
  previous: registry.get('provider'),
  restore,
})
registry.set('provider', b.current)

b.dispose()
check(
  'disposing the newest restores its live predecessor',
  registry.get('provider') === 'gen-a',
  String(registry.get('provider')),
)
a.dispose()
check('disposing the last restores the original', registry.get('provider') === 'base')
check('restores ran in unload order', restores.join(',') === 'gen-a,base', restores.join(','))

// ---------------------------------------------------------------------------
// Out-of-order unload
// ---------------------------------------------------------------------------
const c = coordinator.acquire('provider', {
  current: 'gen-c',
  previous: 'base',
  restore,
})
registry.set('provider', c.current)
const d = coordinator.acquire('provider', {
  current: 'gen-d',
  previous: 'gen-c',
  restore,
})
registry.set('provider', d.current)

c.dispose()
check('an older generation never mutates the slot', registry.get('provider') === 'gen-d')
d.dispose()
check('restore skips dead predecessors', registry.get('provider') === 'base')

// ---------------------------------------------------------------------------
// Identity collision: same value, different generations
// ---------------------------------------------------------------------------
const singleton = { provider: true }
const e = coordinator.acquire('provider', {
  current: singleton,
  previous: 'base',
  restore,
})
registry.set('provider', e.current)
const f = coordinator.acquire('provider', {
  current: singleton,
  previous: singleton,
  restore,
})
registry.set('provider', f.current)

e.dispose()
check(
  'an older generation with the same identity cannot restore',
  registry.get('provider') === singleton,
)
f.dispose()
check(
  'the newest generation unwinds past the identity twin',
  registry.get('provider') === 'base',
)

// ---------------------------------------------------------------------------
// finalize and idempotence
// ---------------------------------------------------------------------------
let finalized = 0
const g = coordinator.acquire('other', {
  current: 1,
  previous: 0,
  restore: () => {
    throw new Error('boom')
  },
  finalize: () => {
    finalized++
  },
})
try {
  g.dispose()
} catch {
  // restore threw, as expected
}
check('finalize runs when restore throws', finalized === 1)
g.dispose()
check('dispose is idempotent', finalized === 1)

// ---------------------------------------------------------------------------
// transaction
// ---------------------------------------------------------------------------
check('transaction returns the callback result', coordinator.transaction(() => 42) === 42)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
