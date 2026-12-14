/**
 * Small type-level utilities shared across the codebase.
 */

/**
 * Recursively marks a type as readonly. Functions are preserved as-is,
 * Maps/Sets become their readonly counterparts, arrays become readonly
 * arrays and object properties become readonly.
 */
export type DeepImmutable<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends Map<infer K, infer V>
    ? ReadonlyMap<DeepImmutable<K>, DeepImmutable<V>>
    : T extends Set<infer U>
      ? ReadonlySet<DeepImmutable<U>>
      : T extends readonly (infer U)[]
        ? readonly DeepImmutable<U>[]
        : T extends object
          ? { readonly [K in keyof T]: DeepImmutable<T[K]> }
          : T

/**
 * All orderings of the members of a union, as tuples.
 *
 * @example
 * Permutations<'a' | 'b'> // ['a', 'b'] | ['b', 'a']
 */
export type Permutations<T, U = T> = [T] extends [never]
  ? []
  : T extends unknown
    ? [T, ...Permutations<Exclude<U, T>>]
    : never
