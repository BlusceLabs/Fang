/**
 * Local build of `@ant/computer-use-swift`.
 *
 * The real package is a macOS-only native addon (SCContentFilter captures,
 * NSWorkspace app management, TCC checks, a CGEventTap escape hotkey). This
 * build keeps the complete TypeScript API surface but ships no binary:
 * `_drainMainRunLoop` is a no-op and every other operation throws.
 * `swiftLoader.ts` guards on `process.platform === 'darwin'` before loading,
 * so on non-macOS hosts nothing here is reached.
 */

// ── Result shapes (structurally match @ant/computer-use-mcp) ─────────────

export interface DisplayGeometry {
  width: number
  height: number
  scaleFactor: number
  displayId?: number
}

export interface InstalledAppInfo {
  bundleId: string
  displayName: string
  path: string
}

export interface RunningAppInfo {
  bundleId: string
  displayName: string
  path?: string
  pid?: number
}

export interface ScreenshotResult {
  base64: string
  width: number
  height: number
  displayWidth: number
  displayHeight: number
  displayId?: number
  originX?: number
  originY?: number
}

export interface ResolvePrepareCaptureResult {
  hidden: string[]
  activated?: string
  displayId?: number
}

export interface HiddenAppPreview {
  bundleId: string
  displayName: string
}

export interface WindowDisplays {
  bundleId: string
  displayIds: number[]
}

export interface AppUnderPoint {
  bundleId: string
  displayName: string
}

// ── API ───────────────────────────────────────────────────────────────────

export interface ComputerUseAPI {
  /** Pump CFRunLoop main queue once. No-op in the local build. */
  _drainMainRunLoop(): void

  tcc: {
    checkAccessibility(): boolean
    checkScreenRecording(): boolean
  }

  apps: {
    prepareDisplay(
      allowlistBundleIds: string[],
      hostBundleId: string,
      displayId?: number,
    ): Promise<{ hidden: string[]; activated?: string }>
    previewHideSet(
      bundleIds: string[],
      displayId?: number,
    ): Promise<HiddenAppPreview[]>
    findWindowDisplays(bundleIds: string[]): Promise<WindowDisplays[]>
    appUnderPoint(x: number, y: number): Promise<AppUnderPoint | null>
    listInstalled(): Promise<InstalledAppInfo[]>
    iconDataUrl(path: string): string | null
    listRunning(): Promise<RunningAppInfo[]>
    open(bundleId: string): Promise<void>
    unhide(bundleIds: string[]): Promise<void>
  }

  display: {
    getSize(displayId?: number): DisplayGeometry
    listAll(): DisplayGeometry[]
  }

  resolvePrepareCapture(
    allowedBundleIds: string[],
    hostBundleId: string,
    jpegQuality: number,
    targetWidth: number,
    targetHeight: number,
    displayId?: number,
    autoResolve?: boolean,
    doHide?: boolean,
  ): Promise<ResolvePrepareCaptureResult>

  screenshot: {
    captureExcluding(
      allowedBundleIds: string[],
      jpegQuality: number,
      targetWidth: number,
      targetHeight: number,
      displayId?: number,
    ): Promise<ScreenshotResult>
    captureRegion(
      allowedBundleIds: string[],
      x: number,
      y: number,
      width: number,
      height: number,
      outWidth: number,
      outHeight: number,
      jpegQuality: number,
      displayId?: number,
    ): Promise<{ base64: string; width: number; height: number }>
  }

  hotkey: {
    registerEscape(callback: () => void): boolean
    unregister(): void
    notifyExpectedEscape(): void
  }
}

function unavailable(operation: string): never {
  throw new Error(
    `@ant/computer-use-swift: "${operation}" requires the native Swift addon, which is not included in this local build.`,
  )
}

export const tcc: ComputerUseAPI['tcc'] = {
  checkAccessibility: () => false,
  checkScreenRecording: () => false,
}

export const apps: ComputerUseAPI['apps'] = {
  prepareDisplay: async () => unavailable('apps.prepareDisplay'),
  previewHideSet: async () => unavailable('apps.previewHideSet'),
  findWindowDisplays: async () => unavailable('apps.findWindowDisplays'),
  appUnderPoint: async () => unavailable('apps.appUnderPoint'),
  listInstalled: async () => unavailable('apps.listInstalled'),
  iconDataUrl: () => unavailable('apps.iconDataUrl'),
  listRunning: async () => unavailable('apps.listRunning'),
  open: async () => unavailable('apps.open'),
  unhide: async () => unavailable('apps.unhide'),
}

export const display: ComputerUseAPI['display'] = {
  getSize: () => unavailable('display.getSize'),
  listAll: () => unavailable('display.listAll'),
}

export async function resolvePrepareCapture(): Promise<ResolvePrepareCaptureResult> {
  return unavailable('resolvePrepareCapture')
}

export const screenshot: ComputerUseAPI['screenshot'] = {
  captureExcluding: async () => unavailable('screenshot.captureExcluding'),
  captureRegion: async () => unavailable('screenshot.captureRegion'),
}

export const hotkey: ComputerUseAPI['hotkey'] = {
  registerEscape: () => false,
  unregister: () => {},
  notifyExpectedEscape: () => {},
}

export function _drainMainRunLoop(): void {
  // No-op: there is no native run loop to pump in the local build.
}

const api: ComputerUseAPI = {
  _drainMainRunLoop,
  tcc,
  apps,
  display,
  resolvePrepareCapture,
  screenshot,
  hotkey,
}

export default api
