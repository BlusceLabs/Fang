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
    array: readonly T[],
    iteratee: ((value: T, index: number, array: readonly T[]) => unknown) | PropertyKey,
  ): T[]
  export default uniqBy
}

declare module 'lodash-es/reject.js' {
  function reject<T>(
    collection: readonly T[] | null | undefined,
    predicate: (value: T, index: number, array: readonly T[]) => unknown,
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
    predicate: (value: T, index: number, array: readonly T[]) => unknown,
  ): [T[], T[]]
  export default partition
}

declare module 'lodash-es/pickBy.js' {
  function pickBy<T extends object>(
    object: T | null | undefined,
    predicate?: (value: T[keyof T], key: string) => unknown,
  ): Partial<T>
  export default pickBy
}

declare module 'lodash-es/sumBy.js' {
  function sumBy<T>(
    array: readonly T[],
    iteratee: ((value: T) => number | string) | keyof T,
  ): number
  export default sumBy
}

declare module 'lodash-es/zipObject.js' {
  function zipObject<K extends PropertyKey, V>(
    keys: readonly K[],
    values?: readonly V[],
  ): Record<K, V>
  export default zipObject
}

declare module 'lodash-es/last.js' {
  function last<T>(array: readonly T[]): T | undefined
  export default last
}

declare module 'lodash-es/sample.js' {
  function sample<T>(array: readonly T[]): T | undefined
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
  function memoize<F extends (...args: never[]) => unknown>(
    fn: F,
    resolver?: (...args: Parameters<F>) => unknown,
  ): F & {
    cache: Map<unknown, unknown>
  }
  export default memoize
}

declare module 'lodash-es/throttle.js' {
  function throttle<F extends (...args: never[]) => unknown>(
    fn: F,
    waitMs?: number,
    options?: { leading?: boolean; trailing?: boolean },
  ): F & { cancel(): void; flush(): void }
  export default throttle
}

declare module 'lodash-es/noop.js' {
  function noop(): void
  export default noop
}

declare module 'asciichart' {
  export type AsciichartOptions = {
    height?: number
    width?: number
    padding?: string
    format?: (value: number) => string
    colors?: unknown[]
    min?: number
    max?: number
    symbols?: string[]
    offset?: number
  }
  /** Plot one series, or several series (array of arrays) on one chart. */
  export function plot(
    series: number | number[] | number[][],
    options?: AsciichartOptions,
  ): string
  const asciichart: { plot: typeof plot }
  export default asciichart
}

declare module 'stack-utils' {
  export type StackLineData = {
    file?: string
    line?: number
    column?: number
    function?: string
    method?: string
    type?: string
    native?: boolean
  }
  class StackUtils {
    constructor(options?: {
      cwd?: string
      internals?: RegExp[]
      wrapCallSite?: (callSite: unknown) => unknown
    })
    static nodeInternals(): RegExp[]
    clean(stack: string | string[]): string
    parseLine(line: string): StackLineData | null
  }
  export default StackUtils
}

declare module 'plist' {
  export function parse(text: string): Record<string, unknown>
  export function build(value: unknown): string
}

declare module 'cacache' {
  export namespace ls {
    function stream(
      cache: string,
    ): AsyncIterable<{
      key: string
      time: number
      integrity?: string
      path?: string
    }>
  }
  export namespace rm {
    function entry(cache: string, key: string): Promise<void>
  }
}

declare module 'cli-highlight' {
  export function highlight(code: string, options?: Record<string, unknown>): string
  export function parse(code: string, options?: Record<string, unknown>): unknown
  export function supportsLanguage(language: string): boolean
  const mod: {
    highlight: typeof highlight
    parse: typeof parse
    supportsLanguage: typeof supportsLanguage
  }
  export default mod
}

declare module 'proper-lockfile' {
  export interface LockOptions {
    /** Time (ms) after which the lock is considered stale. */
    stale?: number
    /** Time (ms) between lock updates. */
    update?: number
    /** Number of retries, or a retry configuration. */
    retries?: number | object
    /** Resolve symlinks before locking. */
    realpath?: boolean
    /** Filesystem implementation to use. */
    fs?: unknown
    /** Called when the lock can no longer be kept up to date. */
    onCompromised?: (err: Error) => void
    /** Explicit lockfile path (defaults to `<file>.lock`). */
    lockfilePath?: string
  }

  export interface UnlockOptions {
    fs?: unknown
    realpath?: boolean
    /** Explicit lockfile path (defaults to `<file>.lock`). */
    lockfilePath?: string
  }

  export interface CheckOptions {
    stale?: number
    fs?: unknown
    realpath?: boolean
    /** Explicit lockfile path (defaults to `<file>.lock`). */
    lockfilePath?: string
  }

  export function lock(
    file: string,
    options?: LockOptions,
  ): Promise<() => Promise<void>>
  export function lockSync(file: string, options?: LockOptions): () => void
  export function unlock(file: string, options?: UnlockOptions): Promise<void>
  export function check(file: string, options?: CheckOptions): Promise<boolean>
}

declare module 'ws' {
  type Listener = (...args: any[]) => void

  class WebSocket {
    constructor(address: string | URL)
    constructor(address: string | URL, options: Record<string, unknown>)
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
    compare(other: SemVer | string): -1 | 0 | 1
  }
  export type SemverOptions = {
    loose?: boolean
    includePrerelease?: boolean
  }
  export function major(version: string, options?: SemverOptions): number
  export function minor(version: string, options?: SemverOptions): number
  export function patch(version: string, options?: SemverOptions): number
  export function coerce(version: string): SemVer | null
  export function satisfies(
    version: string,
    range: string,
    options?: SemverOptions,
  ): boolean
  export function valid(version: string): string | null
  export function gt(a: string, b: string, options?: SemverOptions): boolean
  export function gte(a: string, b: string, options?: SemverOptions): boolean
  export function lt(a: string, b: string, options?: SemverOptions): boolean
  export function lte(a: string, b: string, options?: SemverOptions): boolean
  export function compare(
    a: string,
    b: string,
    options?: SemverOptions,
  ): -1 | 0 | 1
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


declare module 'picomatch' {
  type Matcher = (input: string) => boolean
  type MatcherOptions = {
    dot?: boolean
    nocase?: boolean
    nonegate?: boolean
    noglobstar?: boolean
    basename?: boolean
    matchBase?: boolean
    [key: string]: unknown
  }
  function picomatch(
    glob: string | string[],
    options?: MatcherOptions,
  ): Matcher
  namespace picomatch {
    function isMatch(
      input: string,
      glob: string | string[],
      options?: MatcherOptions,
    ): boolean
  }
  export default picomatch
}

// Native addons built alongside the product. Absent from this workspace, so
// the declarations describe the surface the TypeScript code calls.
declare module 'audio-capture-napi' {
  export function isNativeAudioAvailable(): boolean
  export function isNativeRecordingActive(): boolean
  export function stopNativeRecording(): void
  export function startNativeRecording(
    onData: (data: Buffer) => void,
    onEnd: () => void,
  ): boolean
}

declare module 'url-handler-napi' {
  export function waitForUrlEvent(timeoutMs: number): string | null
}

declare module 'image-processor-napi' {
  type NativeSharpInstance = {
    metadata(): Promise<{ width: number; height: number; format: string }>
    resize(
      width: number,
      height: number,
      options?: { fit?: string; withoutEnlargement?: boolean },
    ): NativeSharpInstance
    jpeg(options?: { quality?: number }): NativeSharpInstance
    png(options?: {
      compressionLevel?: number
      palette?: boolean
      colors?: number
    }): NativeSharpInstance
    webp(options?: { quality?: number }): NativeSharpInstance
    toBuffer(): Promise<Buffer>
  }
  type NativeSharp = (input: Buffer) => NativeSharpInstance
  type NativeClipboardModule = {
    hasClipboardImage?: () => boolean
    readClipboardImage?: (
      maxWidth: number,
      maxHeight: number,
    ) => {
      png: Buffer
      width: number
      height: number
      originalWidth: number
      originalHeight: number
    } | null
  } | null
  export function getNativeModule(): NativeClipboardModule
  const sharp: NativeSharp
  export { sharp }
  export default sharp
}
