/**
 * Bridge to the native `fang-utils` Rust crate (crates/fang-utils).
 *
 * The crate builds two artifacts: the CLI binary (`scripts/build-rust.sh`)
 * and a shared library loaded here with Bun FFI. FFI keeps the calls
 * in-process; spawning the binary costs milliseconds per call and loses to
 * the JavaScript implementations at every input size measured.
 *
 * When the shared library has not been built, the pure TypeScript fallbacks
 * run so the CLI works without a Rust toolchain.
 */

import { dlopen, FFIType } from 'bun:ffi'
import { existsSync } from 'fs'
import { join } from 'path'
import stripAnsi from 'strip-ansi'
import { stringWidth } from '../../ink/stringWidth.js'

const CRATE_DIR = join(import.meta.dir, '..', '..', '..', 'crates', 'fang-utils')

// Keep in sync with ABI_VERSION in crates/fang-utils/src/lib.rs.
const ABI_VERSION = 1

const LIBRARY_NAME =
  process.platform === 'win32'
    ? 'fang_utils.dll'
    : process.platform === 'darwin'
      ? 'libfang_utils.dylib'
      : 'libfang_utils.so'

function libraryPath(): string | undefined {
  for (const profile of ['release', 'debug']) {
    const candidate = join(CRATE_DIR, 'target', profile, LIBRARY_NAME)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// Below this size the FFI encode/decode costs more than the JS regex; above
// it the native strip wins (measured crossover around 10-16 KB).
export const NATIVE_STRIP_MIN_CHARS = 16 * 1024

type NativeHelpers = {
  stripAnsi(text: string): string
}

let helpers: NativeHelpers | null | undefined

function loadHelpers(): NativeHelpers | null {
  const path = libraryPath()
  if (!path) return null
  try {
    const { symbols } = dlopen(path, {
      fang_abi_version: { args: [], returns: FFIType.u32 },
      fang_strip_ansi: {
        args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
        returns: FFIType.u64,
      },
    })
    if (symbols.fang_abi_version() !== ABI_VERSION) return null

    return {
      stripAnsi(text) {
        const input = encoder.encode(text)
        const out = new Uint8Array(input.length)
        const needed = Number(
          symbols.fang_strip_ansi(input, input.length, out, out.length),
        )
        return decoder.decode(out.subarray(0, Math.min(needed, out.length)))
      },
    }
  } catch {
    return null
  }
}

function getHelpers(): NativeHelpers | null {
  if (helpers === undefined) helpers = loadHelpers()
  return helpers
}

/** True when the native shared library was built and loaded. */
export function isNativeAvailable(): boolean {
  return getHelpers() !== null
}

/** Display width in terminal cells, ignoring ANSI escapes. */
export function displayWidth(text: string): number {
  return stringWidth(stripAnsi(text))
}

/** Text with ANSI escape sequences removed. */
export function stripAnsiCodes(text: string): string {
  if (text.length < NATIVE_STRIP_MIN_CHARS) return stripAnsi(text)
  return getHelpers()?.stripAnsi(text) ?? stripAnsi(text)
}

/** Truncate to at most `maxWidth` display cells. */
export function truncateToWidth(text: string, maxWidth: number): string {
  const plain = stripAnsiCodes(text)
  let width = 0
  let out = ''
  for (const char of plain) {
    const w = stringWidth(char)
    if (width + w > maxWidth) break
    width += w
    out += char
  }
  return out
}
