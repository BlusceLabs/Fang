/**
 * Proactive mode: the agent stays awake between turns and receives periodic
 * `<tick>` prompts so it can keep making progress on its own.
 *
 * State is process-local: active / paused / context-blocked, plus the time of
 * the next scheduled tick (shown as a countdown in the prompt footer).
 */
import { createSignal } from '../utils/signal.js'

/** Why proactive mode was activated. */
export type ProactiveActivationReason =
  | 'command'
  | 'flag'
  | 'settings'
  | 'kairos'

type ProactiveState = {
  active: boolean
  paused: boolean
  /** A blocking API error/limit is in force; ticks are skipped. */
  contextBlocked: boolean
  reason?: ProactiveActivationReason
  nextTickAt: number | null
}

const state: ProactiveState = {
  active: false,
  paused: false,
  contextBlocked: false,
  nextTickAt: null,
}

const changed = createSignal()

function notify(): void {
  changed.emit()
}

/** Whether proactive mode is on. */
export function isProactiveActive(): boolean {
  return state.active
}

/** Whether proactive ticks are temporarily paused. */
export function isProactivePaused(): boolean {
  return state.paused
}

/** Whether ticks are blocked by a context/limit condition. */
export function isContextBlocked(): boolean {
  return state.contextBlocked
}

/** Epoch ms of the next scheduled tick, or null when none is scheduled. */
export function getNextTickAt(): number | null {
  return state.nextTickAt
}

/** Record when the next tick will fire (drives the footer countdown). */
export function setNextTickAt(at: number | null): void {
  if (state.nextTickAt === at) return
  state.nextTickAt = at
  notify()
}

/** Turn proactive mode on. Idempotent. */
export function activateProactive(
  reason: ProactiveActivationReason = 'command',
): void {
  if (state.active) return
  state.active = true
  state.paused = false
  state.reason = reason
  notify()
}

/** Turn proactive mode off and clear all derived state. */
export function deactivateProactive(): void {
  if (!state.active) return
  state.active = false
  state.paused = false
  state.contextBlocked = false
  state.reason = undefined
  state.nextTickAt = null
  notify()
}

/** Pause ticks (e.g. while a permission dialog is open). */
export function pauseProactive(): void {
  if (!state.active || state.paused) return
  state.paused = true
  notify()
}

/** Resume ticks after a pause. */
export function resumeProactive(): void {
  if (!state.active || !state.paused) return
  state.paused = false
  notify()
}

/**
 * Mark the context as blocked (e.g. after a rate-limit or API error) so
 * proactive ticks don't pile up. Cleared once a request succeeds again.
 */
export function setContextBlocked(blocked: boolean): void {
  if (state.contextBlocked === blocked) return
  state.contextBlocked = blocked
  notify()
}

/** Subscribe to any proactive state change. Returns an unsubscribe fn. */
export function subscribeToProactiveChanges(
  listener: () => void,
): () => void {
  return changed.subscribe(listener)
}
