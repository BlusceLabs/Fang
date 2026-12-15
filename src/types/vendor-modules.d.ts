// Minimal declarations for untyped third-party modules.
//
// The real typings for these packages (@types/lodash-es, @types/ws, ...) are
// not installed in this workspace, so consumers would otherwise fail with
// "Could not find a declaration file".

declare module 'lodash-es' {
  export function isEqual(a: unknown, b: unknown): boolean
  export function memoize<F extends (...args: never[]) => unknown>(fn: F): F & {
    cache: Map<unknown, unknown>
  }
}

declare module 'lodash-es/*' {
  const fn: any
  export default fn
}

// Frequently used lodash-es helpers with real signatures, so callbacks get
// contextual types instead of implicit `any`.
declare module 'lodash-es/uniqBy.js' {
  function uniqBy<T>(
    array: T[],
    iteratee: ((value: T, index: number, array: T[]) => unknown) | PropertyKey,
  ): T[]
  export default uniqBy
}

declare module 'lodash-es/reject.js' {
  function reject<T>(
    collection: T[] | null | undefined,
    predicate: (value: T, index: number, array: T[]) => unknown,
  ): T[]
  export default reject
}

declare module 'lodash-es/mapValues.js' {
  function mapValues<T extends object, R>(
    object: T,
    iteratee: (value: T[keyof T], key: string, object: T) => R,
  ): { [K in keyof T]: R }
  export default mapValues
}

declare module 'lodash-es/partition.js' {
  function partition<T>(
    collection: T[],
    predicate: (value: T, index: number, array: T[]) => unknown,
  ): [T[], T[]]
  export default partition
}

declare module 'lodash-es/pickBy.js' {
  function pickBy<T>(
    object: Record<string, T>,
    predicate: (value: T, key: string) => unknown,
  ): Record<string, T>
  export default pickBy
}

declare module 'lodash-es/sumBy.js' {
  function sumBy<T>(
    array: T[],
    iteratee: (value: T) => number | string,
  ): number
  export default sumBy
}

declare module 'lodash-es/zipObject.js' {
  function zipObject(
    keys: PropertyKey[],
    values: unknown[],
  ): Record<string, unknown>
  export default zipObject
}

declare module 'lodash-es/last.js' {
  function last<T>(array: T[]): T | undefined
  export default last
}

declare module 'lodash-es/sample.js' {
  function sample<T>(array: T[]): T | undefined
  export default sample
}

declare module 'lodash-es/capitalize.js' {
  function capitalize(text: string): string
  export default capitalize
}

declare module 'lodash-es/isObject.js' {
  function isObject(value: unknown): value is object
  export default isObject
}

declare module 'lodash-es/isPlainObject.js' {
  function isPlainObject(value: unknown): boolean
  export default isPlainObject
}

declare module 'lodash-es/cloneDeep.js' {
  function cloneDeep<T>(value: T): T
  export default cloneDeep
}

declare module 'lodash-es/memoize.js' {
  function memoize<F extends (...args: never[]) => unknown>(fn: F): F & {
    cache: Map<unknown, unknown>
  }
  export default memoize
}

declare module 'lodash-es/throttle.js' {
  function throttle<F extends (...args: never[]) => unknown>(
    fn: F,
    waitMs?: number,
  ): F
  export default throttle
}

declare module 'lodash-es/noop.js' {
  function noop(): void
  export default noop
}

declare module 'ws' {
  type Listener = (...args: any[]) => void

  class WebSocket {
    constructor(
      address: string | URL,
      protocols?: string | string[],
      options?: Record<string, unknown>,
    )
    static readonly CONNECTING: 0
    static readonly OPEN: 1
    static readonly CLOSING: 2
    static readonly CLOSED: 3
    readonly readyState: number
    readonly url: string
    binaryType: string
    on(event: string, listener: Listener): this
    once(event: string, listener: Listener): this
    off(event: string, listener: Listener): this
    removeListener(event: string, listener: Listener): this
    removeAllListeners(event?: string): this
    send(data: string | ArrayBufferLike | Blob | ArrayBufferView, cb?: (err?: Error) => void): void
    close(code?: number, reason?: string | Buffer): void
    terminate(): void
    ping(data?: string | Buffer, mask?: boolean): void
    pong(data?: string | Buffer, mask?: boolean): void
  }

  export default WebSocket
}

declare module 'semver' {
  export interface SemVer {
    version: string
    major: number
    minor: number
    patch: number
  }
  export function major(version: string): number
  export function minor(version: string): number
  export function patch(version: string): number
  export function coerce(version: string): SemVer | null
  export function satisfies(version: string, range: string): boolean
  export function valid(version: string): string | null
  export function compare(a: string, b: string): number
}

declare module 'qrcode' {
  export interface QRCodeOptions {
    type?: 'terminal' | 'utf8' | 'svg' | 'png'
    small?: boolean
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'
    margin?: number
    width?: number
    [key: string]: unknown
  }
  export function toString(
    text: string,
    options?: QRCodeOptions,
  ): Promise<string>
}
