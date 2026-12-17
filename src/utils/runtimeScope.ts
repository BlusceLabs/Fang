/**
 * The runtime scope: which tenant, agent and actor the current activity serves.
 *
 * The JavaScript analog of the Python ContextVar module. AsyncLocalStorage
 * holds ONE immutable ScopeState (scope + profile home + secrets + terminal
 * policy), so the pieces cannot drift apart: a bind is one change to that
 * value, and a reset removes its change and replays the later ones, dropping
 * any made inside a scope the result no longer has. An out-of-order, repeated
 * or stale reset therefore lands on a state whole binds produce, never one
 * profile's home next to another's secrets.
 *
 * `carry(fn)` preserves the bound state across callbacks that escape their
 * async context. Whether a change is allowed while a scope is bound is decided
 * by the refusal rule in popState.
 */
import { AsyncLocalStorage } from 'async_hooks'

export const LOCAL_TENANT = 'local'

function requireNonEmpty(value: string, what: string): string {
  if (typeof value !== 'string' || !value) {
    throw new Error(`${what} must be a non-empty string`)
  }
  return value
}

export type Principal = { kind: 'principal'; id: string }
export type SystemActor = { kind: 'system'; reason: string }
export type Group = { kind: 'group'; id: string }
export type Actor = Principal | SystemActor
export type Owner = Principal | Group

/** A person: the member of a tenant an activity acts for. */
export function principal(id: string): Principal {
  return { kind: 'principal', id: requireNonEmpty(id, 'Principal.id') }
}

/** Work no person started (boot probes, config reloads): names why it runs. */
export function systemActor(reason: string): SystemActor {
  return { kind: 'system', reason: requireNonEmpty(reason, 'System.reason') }
}

/** A set of a tenant's principals that owns shared agents. */
export function group(id: string): Group {
  return { kind: 'group', id: requireNonEmpty(id, 'Group.id') }
}

/** The single user of a local install. */
export const LOCAL_OWNER: Principal = principal('owner')

function positiveInt(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${what} must be a positive int`)
  }
}

/** The lease a turn runs under: owner epoch and session runtime generation. */
export type Fence = { epoch: number; generation: number }

export function fence(epoch: number, generation: number): Fence {
  positiveInt(epoch, 'Fence.epoch')
  positiveInt(generation, 'Fence.generation')
  return { epoch, generation }
}

/**
 * Who an activity serves: `(tenant, agent, actor)`, plus the agent's owner and
 * whether the activity may administer the agent.
 *
 * A local scope may omit owner/canAdminister (local person, may administer).
 * A hosted scope must name both, as its identity verifier read them from a
 * signed claim.
 */
export type Scope = {
  tenant: string
  agent: string
  actor: Actor
  owner: Owner
  canAdminister: boolean
}

export type ScopeInput = {
  tenant: string
  agent: string
  actor: Actor
  owner?: Owner
  canAdminister?: boolean
}

export function scope(input: ScopeInput): Scope {
  const tenant = requireNonEmpty(input.tenant, 'Scope.tenant')
  const agent = requireNonEmpty(input.agent, 'Scope.agent')
  const actor = input.actor
  if (actor?.kind !== 'principal' && actor?.kind !== 'system') {
    throw new TypeError('Scope.actor must be a Principal or a System')
  }
  const isLocal = tenant === LOCAL_TENANT
  if (
    (input.owner === undefined || input.canAdminister === undefined) &&
    !isLocal
  ) {
    throw new Error(
      'a hosted Scope must name its owner and whether it may administer',
    )
  }
  const owner =
    input.owner ?? (actor.kind === 'principal' ? actor : LOCAL_OWNER)
  if (owner?.kind !== 'principal' && owner?.kind !== 'group') {
    throw new TypeError('Scope.owner must be a Principal or a Group')
  }
  const canAdminister = input.canAdminister ?? true
  if (typeof canAdminister !== 'boolean') {
    throw new TypeError('Scope.canAdminister must be a bool')
  }
  return { tenant, agent, actor, owner, canAdminister }
}

export function isLocalScope(value: Scope): boolean {
  return value.tenant === LOCAL_TENANT
}

/** The profile home this scope's state lives in; null for a hosted scope. */
export function scopeHome(value: Scope): string | null {
  return isLocalScope(value) ? value.agent : null
}

/** A Scope for one turn: adds the session, the turn id and its fence. */
export type TurnScope = Scope & { session: string; turn: string; fence: Fence }

export function turnScope(
  base: Scope,
  session: string,
  turn: string,
  turnFence: Fence,
): TurnScope {
  positiveInt(turnFence.epoch, 'Fence.epoch')
  positiveInt(turnFence.generation, 'Fence.generation')
  return {
    ...base,
    session: requireNonEmpty(session, 'TurnScope.session'),
    turn: requireNonEmpty(turn, 'TurnScope.turn'),
    fence: turnFence,
  }
}

/**
 * A change that would split the bound scope, or move a hosted one.
 *
 * Bind a new scope at the activity's entry point instead.
 */
export class ScopeSwitchRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScopeSwitchRefused'
  }
}

/** An installed secret mapping plus the home it was built for. */
export type BoundSecrets = {
  mapping: Record<string, string>
  profileHome: string | null
}

/** Everything the current activity's profile state is read from, as one value. */
export type ScopeState = {
  scope: Scope | null
  /** Profile home override (null: the process home). */
  home: string | null
  /** Secret scope (null: unscoped, process env semantics). */
  secrets: BoundSecrets | null
  /** Terminal policy mapping or refusal (null: process env). */
  terminal: unknown
}

const EMPTY: ScopeState = {
  scope: null,
  home: null,
  secrets: null,
  terminal: null,
}

/**
 * One pushState: the fields it set, the scope it was made in (its owner), and
 * a weak reference to its token. A change whose token is gone can never be
 * reset, so it is permanent.
 */
class Change {
  readonly fields: Partial<ScopeState>
  readonly owner: Scope | null
  token: WeakRef<StateToken> | null = null

  constructor(fields: Partial<ScopeState>, owner: Scope | null) {
    this.fields = fields
    this.owner = owner
  }

  resettable(): boolean {
    return this.token?.deref() !== undefined
  }
}

type Node = { state: ScopeState; change: Change; parent: Node | null }

const stateStorage = new AsyncLocalStorage<Node | null>()

export function currentState(): ScopeState {
  return stateStorage.getStore()?.state ?? EMPTY
}

/** The bound scope, or null outside any scoped activity. */
export function currentScope(): Scope | null {
  return currentState().scope
}

/** Undoes one pushState. Resetting twice, or after its change was removed, does nothing. */
export class StateToken {
  readonly change: Change

  constructor(change: Change) {
    this.change = change
    change.token = new WeakRef(this)
  }

  reset(): void {
    popState(this)
  }
}

// Explicit constructor: an object literal assigned back into `rebuilt` makes
// TypeScript infer `rebuilt` from itself, which collapses `below` to `never`.
function link(state: ScopeState, change: Change, parent: Node | null): Node {
  return { state, change, parent }
}

/**
 * Merge every run of adjacent changes that can no longer be reset and share
 * an owner into one change: they are permanent and replay together, so
 * discarding tokens keeps the chain as long as the number of live tokens, not
 * the number of calls. Returns `node` itself when nothing folds.
 */
function fold(node: Node | null): Node | null {
  const chain: Node[] = []
  while (node !== null) {
    chain.push(node)
    node = node.parent
  }
  let rebuilt: Node | null = null
  let folded = false
  for (const current of chain.reverse()) {
    if (
      rebuilt !== null &&
      !current.change.resettable() &&
      !rebuilt.change.resettable() &&
      current.change.owner === rebuilt.change.owner
    ) {
      const merged = new Change(
        { ...rebuilt.change.fields, ...current.change.fields },
        current.change.owner,
      )
      rebuilt = link(current.state, merged, rebuilt.parent)
      folded = true
    } else {
      rebuilt = folded ? link(current.state, current.change, rebuilt) : current
    }
  }
  return rebuilt
}

/** Install the current state with `fields` of ScopeState changed. */
export function pushState(fields: Partial<ScopeState>): StateToken {
  const node = fold(stateStorage.getStore() ?? null)
  const state = node?.state ?? EMPTY
  const change = new Change(fields, state.scope)
  const token = new StateToken(change)
  // enterWith is the ContextVar.set analog: the change stays until reset,
  // rather than being scoped to a callback like run().
  stateStorage.enterWith({
    state: { ...state, ...fields },
    change,
    parent: node,
  })
  return token
}

function agentOf(scopeValue: Scope | null): [string, string] | null {
  return scopeValue === null ? null : [scopeValue.tenant, scopeValue.agent]
}

function sameAgent(left: [string, string] | null, right: [string, string] | null): boolean {
  return left === right || (left !== null && right !== null && left[0] === right[0] && left[1] === right[1])
}

/**
 * Remove `token`'s change from this context's state.
 *
 * Later changes are replayed in order, except those made inside a scope the
 * replayed state no longer has: state pushed inside a scope goes with that
 * scope. Leaving a hosted agent is refused unless this token is the bind that
 * entered it.
 */
export function popState(token: StateToken): void {
  let node = stateStorage.getStore() ?? null
  const later: Change[] = []
  while (node !== null && node.change !== token.change) {
    later.push(node.change)
    node = node.parent
  }
  if (node === null) {
    return
  }
  const before = currentState()
  let rebuilt = node.parent
  for (const change of later.reverse()) {
    const state = rebuilt?.state ?? EMPTY
    if (state.scope === change.owner) {
      rebuilt = {
        state: { ...state, ...change.fields },
        change,
        parent: rebuilt,
      }
    }
  }
  const after = rebuilt?.state ?? EMPTY
  if (
    before.scope !== null &&
    !isLocalScope(before.scope) &&
    !sameAgent(agentOf(after.scope), agentOf(before.scope))
  ) {
    const base = node.parent?.state ?? EMPTY
    const entered =
      sameAgent(agentOf((token.change.fields.scope as Scope) ?? null), agentOf(before.scope)) &&
      !sameAgent(agentOf(before.scope), agentOf(base.scope))
    if (!entered) {
      throw new ScopeSwitchRefused(
        `a reset would leave hosted agent ${JSON.stringify(before.scope.agent)} (tenant ` +
          `${JSON.stringify(before.scope.tenant)}) from inside it; only the bind that entered it can`,
      )
    }
  }
  stateStorage.enterWith(rebuilt)
}

/**
 * Wrap `fn` to run in a copy of the caller's context.
 *
 * Callbacks invoked from a different async context do not inherit the
 * caller's bound ScopeState; `carry(fn)` preserves the bound profile home,
 * secrets and terminal policy, and stays safe to invoke repeatedly.
 */
export function carry<Args extends unknown[], R>(
  fn: (...args: Args) => R,
): (...args: Args) => R {
  const node = stateStorage.getStore() ?? null
  return (...args) => stateStorage.run(node, () => fn(...args))
}
