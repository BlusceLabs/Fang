/**
 * Bridge to the native `fang-utils` Rust crate (crates/fang-utils).
 *
 * The binary is used when it has been built (`scripts/build-rust.sh` or
 * `cargo build --release`), otherwise a pure TypeScript fallback runs so the
 * CLI works without a Rust toolchain.
 */

import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import stripAnsi from 'strip-ansi'
import { stringWidth } from '../../ink/stringWidth.js'

const CRATE_DIR = join(import.meta.dir, '..', '..', '..', 'crates', 'fang-utils')

function binaryPath(): string | undefined {
  const exe = process.platform === 'win32' ? 'fang-utils.exe' : 'fang-utils'
  for (const profile of ['release', 'debug']) {
    const candidate = join(CRATE_DIR, 'target', profile, exe)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** True when the native binary is available. */
export function isNativeAvailable(): boolean {
  return binaryPath() !== undefined
}

function runNative(args: string[]): string | undefined {
  const bin = binaryPath()
  if (!bin) return undefined
  try {
    return execFileSync(bin, args, {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}

/** Display width in terminal cells, ignoring ANSI escapes. */
export function displayWidth(text: string): number {
  const native = runNative(['width', text])
  if (native !== undefined) {
    const n = Number(native)
    if (Number.isFinite(n)) return n
  }
  return stringWidth(stripAnsi(text))
}

/** Text with ANSI escape sequences removed. */
export function stripAnsiCodes(text: string): string {
  return runNative(['strip', text]) ?? stripAnsi(text)
}

/** Truncate to at most `maxWidth` display cells. */
export function truncateToWidth(text: string, maxWidth: number): string {
  const native = runNative(['truncate', String(maxWidth), text])
  if (native !== undefined) return native
  let width = 0
  let out = ''
  for (const char of stripAnsi(text)) {
    const w = stringWidth(char)
    if (width + w > maxWidth) break
    width += w
    out += char
  }
  return out
}
