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
