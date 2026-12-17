#!/usr/bin/env bun
/**
 * Self-checks for the runtime scope stack (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-runtime-scope.ts
 */
import {
  getFangConfigHomeDir,
  resetFangHomeOverride,
  setFangHomeOverride,
} from '../src/utils/envUtils.js'
import {
  carry,
  currentScope,
  currentState,
  fence,
  group,
  isLocalScope,
  LOCAL_OWNER,
  LOCAL_TENANT,
  principal,
  pushState,
  scope,
  scopeHome,
  ScopeSwitchRefused,
  systemActor,
  turnScope,
} from '../src/utils/runtimeScope.js'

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

function throws(fn: () => unknown): boolean {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

// ---------------------------------------------------------------------------
// Values and validation
// ---------------------------------------------------------------------------
check('a principal needs an id', throws(() => principal('')))
check('a system actor needs a reason', throws(() => systemActor('')))
check('a group needs an id', throws(() => group('')))
check(
  'a fence needs positive parts',
  throws(() => fence(0, 1)) && throws(() => fence(1, 1.5)),
)

const local = scope({
  tenant: LOCAL_TENANT,
  agent: '/home/me/.fang',
  actor: principal('alice'),
})
check('a local scope defaults its owner to the actor', local.owner === local.actor)
check('a local scope may administer', local.canAdminister === true)
check(
  'a local scope names the profile home',
  isLocalScope(local) && scopeHome(local) === '/home/me/.fang',
)
const localSystem = scope({
  tenant: LOCAL_TENANT,
  agent: '/home/me/.fang',
  actor: systemActor('boot'),
})
check('a system actor falls back to the local owner', localSystem.owner === LOCAL_OWNER)

check(
  'a hosted scope must name owner and administer',
  throws(() => scope({ tenant: 'cloud', agent: 'a', actor: principal('p') })),
)
const hosted = scope({
  tenant: 'cloud',
  agent: 'agent-1',
  actor: principal('p'),
  owner: group('g'),
  canAdminister: false,
})
check('a hosted scope has no profile home', scopeHome(hosted) === null)

const turn = turnScope(local, 's1', 't1', fence(1, 2))
check(
  'a turn scope keeps the base and adds the turn',
  turn.tenant === LOCAL_TENANT && turn.session === 's1' && turn.fence.epoch === 1,
)

// ---------------------------------------------------------------------------
// Push / reset
// ---------------------------------------------------------------------------
const base = pushState({ home: '/base' })
check('push installs the change', currentState().home === '/base')
const bound = pushState({ scope: local })
check(
  'a second push layers on the first',
  currentScope() === local && currentState().home === '/base',
)
bound.reset()
check(
  'reset removes only its own change',
  currentScope() === null && currentState().home === '/base',
)
bound.reset()
check('a repeated reset does nothing', currentState().home === '/base')
base.reset()
check('the base change resets last', currentState().home === null)

// ---------------------------------------------------------------------------
// Out-of-order reset: inner changes go with their scope
// ---------------------------------------------------------------------------
const seed = pushState({ home: '/base' })
const inner = pushState({ scope: local })
const inside = pushState({ home: '/inside' })
inner.reset()
check(
  'a reset drops changes made inside the removed scope',
  currentState().home === '/base' && currentScope() === null,
)
inside.reset()
check('the dropped change token is inert', currentState().home === '/base')
seed.reset()

// ---------------------------------------------------------------------------
// Hosted refusal
// ---------------------------------------------------------------------------
const hostScope = pushState({ scope: local })
const bind = pushState({ scope: hosted })
let refusal: unknown
try {
  hostScope.reset()
} catch (error) {
  refusal = error
}
check(
  'leaving a hosted agent from inside is refused',
  refusal instanceof ScopeSwitchRefused,
)
bind.reset()
check('the hosted bind can leave itself', currentScope() === local)
hostScope.reset()
check('the outer change still resets', currentScope() === null)

// ---------------------------------------------------------------------------
// carry
// ---------------------------------------------------------------------------
const captured = pushState({ home: '/captured' })
let seen = ''
const probe = carry(() => {
  seen = currentState().home ?? ''
  pushState({ home: '/from-carry' })
})
const caller = pushState({ home: '/caller' })
probe()
check('carry sees the captured state', seen === '/captured', seen)
check('carry isolates changes from the caller', currentState().home === '/caller')
caller.reset()
captured.reset()

// ---------------------------------------------------------------------------
// Context-local Fang home override
// ---------------------------------------------------------------------------
const originalHome = process.env.FANG_CONFIG_DIR
process.env.FANG_CONFIG_DIR = '/env/home'
try {
  const bound = setFangHomeOverride('~/scoped')
  check(
    'a scoped home overrides the env home',
    getFangConfigHomeDir().endsWith('scoped'),
    getFangConfigHomeDir(),
  )
  resetFangHomeOverride(bound)
  check(
    'resetting restores the env home',
    getFangConfigHomeDir() === '/env/home',
    getFangConfigHomeDir(),
  )

  const [a, b] = await Promise.all([
    (async () => {
      const token = setFangHomeOverride('/a')
      await new Promise(resolve => setTimeout(resolve, 10))
      const value = getFangConfigHomeDir()
      resetFangHomeOverride(token)
      return value
    })(),
    (async () => {
      const token = setFangHomeOverride('/b')
      await new Promise(resolve => setTimeout(resolve, 5))
      const value = getFangConfigHomeDir()
      resetFangHomeOverride(token)
      return value
    })(),
  ])
  check(
    'concurrent contexts keep their own home',
    a === '/a' && b === '/b',
    `${a}, ${b}`,
  )
} finally {
  if (originalHome === undefined) delete process.env.FANG_CONFIG_DIR
  else process.env.FANG_CONFIG_DIR = originalHome
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
