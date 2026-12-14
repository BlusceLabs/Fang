// Module augmentation for React's compiler runtime.
//
// @types/react intentionally hides the runtime's exports ("not meant to be
// used directly"), but files transformed by the React compiler import the
// memo-cache helper `c`. Declare it here so those files typecheck.

declare module 'react/compiler-runtime' {
  /**
   * Allocates the memo cache for a compiled component.
   * @param size number of cache slots
   */
  export function c(size: number): any[]
}
