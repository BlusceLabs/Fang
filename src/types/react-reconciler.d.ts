// @types/react-reconciler is not installed in this workspace, so declare the
// surface the ink renderer uses.

declare module 'react-reconciler' {
  /** Opaque root handle returned by createContainer. */
  export type FiberRoot = unknown

  /** Host config object (ink provides its own implementation). */
  export type HostConfig = Record<string, unknown>

  export type ReconcilerInstance = {
    createContainer(...args: unknown[]): FiberRoot
    updateContainer(...args: unknown[]): unknown
    updateContainerSync(...args: unknown[]): unknown
    flushSyncFromReconciler(...args: unknown[]): unknown
    flushSyncWork(...args: unknown[]): unknown
    discreteUpdates<A, B, C = undefined, D = undefined, R = unknown>(
      fn: (a: A, b: B, c: C, d: D) => R,
      a: A,
      b: B,
      c?: C,
      d?: D,
    ): R
    injectIntoDevTools(config?: Record<string, unknown>): boolean
  }

  function createReconciler(config: HostConfig): ReconcilerInstance
  export default createReconciler
}

declare module 'react-reconciler/constants.js' {
  export const ConcurrentRoot: number
  export const LegacyRoot: number
  export const NoEventPriority: number
  export const DefaultEventPriority: number
  export const DiscreteEventPriority: number
  export const ContinuousEventPriority: number
}
