/**
 * Local build of `@ant/computer-use-input`.
 *
 * The real package wraps a Rust/enigo native binding (`prebuilds/*.node`,
 * path overridable via COMPUTER_USE_INPUT_NODE_PATH). This build ships no
 * native binary, so `isSupported` is `false` everywhere and every operation
 * rejects with a descriptive error. `inputLoader.ts` narrows on `isSupported`
 * and throws before calling any of them, so this is only reached if something
 * bypasses that guard.
 */

export interface FrontmostAppInfo {
  bundleId?: string | null
  appName?: string | null
}

export interface MouseLocation {
  x: number
  y: number
}

export type MouseButton = 'left' | 'right' | 'middle'
export type MouseButtonAction = 'click' | 'press' | 'release'
export type KeyAction = 'press' | 'release'
export type ScrollAxis = 'vertical' | 'horizontal'

/**
 * The full input surface, matching what `executor.ts` calls on macOS:
 * `moveMouse`, `mouseLocation`, `mouseButton`, `mouseScroll`, `key`, `keys`,
 * `typeText`, `getFrontmostAppInfo`.
 */
export interface ComputerUseInputAPI {
  moveMouse(x: number, y: number, animated?: boolean): Promise<void>
  mouseLocation(): Promise<MouseLocation>
  mouseButton(
    button: MouseButton,
    action: MouseButtonAction,
    count?: number,
  ): Promise<void>
  mouseScroll(amount: number, axis: ScrollAxis): Promise<void>
  key(keyName: string, action: KeyAction): Promise<void>
  keys(keys: string[]): Promise<void>
  typeText(text: string): Promise<void>
  getFrontmostAppInfo(): FrontmostAppInfo | null
}

/** Discriminated union: narrow on `isSupported` before using the API. */
export type ComputerUseInput =
  | ({ isSupported: true } & ComputerUseInputAPI)
  | { isSupported: false; platform: NodeJS.Platform }

function unavailable(operation: string): never {
  throw new Error(
    `@ant/computer-use-input: "${operation}" requires the native binding, which is not included in this local build (platform: ${process.platform}).`,
  )
}

/** No native binding is bundled, so input control is unsupported. */
export const isSupported: boolean = false

export const platform: NodeJS.Platform = process.platform

export async function moveMouse(): Promise<void> {
  return unavailable('moveMouse')
}
export async function mouseLocation(): Promise<MouseLocation> {
  return unavailable('mouseLocation')
}
export async function mouseButton(): Promise<void> {
  return unavailable('mouseButton')
}
export async function mouseScroll(): Promise<void> {
  return unavailable('mouseScroll')
}
export async function key(): Promise<void> {
  return unavailable('key')
}
export async function keys(): Promise<void> {
  return unavailable('keys')
}
export async function typeText(): Promise<void> {
  return unavailable('typeText')
}
export function getFrontmostAppInfo(): FrontmostAppInfo | null {
  return unavailable('getFrontmostAppInfo')
}

const input: ComputerUseInput = { isSupported: false, platform }

export default input
