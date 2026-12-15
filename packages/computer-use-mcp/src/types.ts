/**
 * Shared types for the computer-use MCP surface.
 *
 * Local build of `@ant/computer-use-mcp/types`. Shapes mirror the ones the
 * CLI source consumes (executor, host adapter, session binding, approval UI).
 */

// ── Coordinates / display ──────────────────────────────────────────────────

export type CoordinateMode = 'pixels' | 'normalized'

export interface DisplayGeometry {
  width: number
  height: number
  scaleFactor: number
  displayId?: number
}

// ── Apps ───────────────────────────────────────────────────────────────────

export interface FrontmostApp {
  bundleId: string
  displayName: string
}

export interface InstalledApp {
  bundleId: string
  displayName: string
  path: string
  iconDataUrl?: string
}

export interface RunningApp {
  bundleId: string
  displayName: string
  path?: string
  pid?: number
}

// ── Screenshots ────────────────────────────────────────────────────────────

export interface ScreenshotDims {
  width: number
  height: number
  displayWidth: number
  displayHeight: number
  displayId?: number
  originX?: number
  originY?: number
}

export interface ScreenshotResult extends ScreenshotDims {
  base64: string
}

export interface ResolvePrepareCaptureResult {
  hidden: string[]
  activated?: string
  displayId?: number
}

// ── Grants / permissions ──────────────────────────────────────────────────

export interface CuGrantFlags {
  clipboardRead: boolean
  clipboardWrite: boolean
  systemKeyCombos: boolean
}

export const DEFAULT_GRANT_FLAGS: CuGrantFlags = {
  clipboardRead: false,
  clipboardWrite: false,
  systemKeyCombos: false,
}

export interface AppGrant {
  bundleId: string
  displayName: string
  grantedAt: number
}

export interface CuPermissionRequestApp {
  requestedName: string
  resolved?: {
    bundleId: string
    displayName: string
    path?: string
  }
  alreadyGranted?: boolean
}

export interface CuPermissionRequest {
  apps: CuPermissionRequestApp[]
  requestedFlags: CuGrantFlags
  reason?: string
  willHide?: string[]
  tccState?: {
    accessibility: boolean
    screenRecording: boolean
  }
}

export interface CuPermissionDenied {
  bundleId: string
  displayName?: string
  reason: 'user_denied' | 'not_installed'
}

export interface CuPermissionResponse {
  granted: AppGrant[]
  denied: CuPermissionDenied[]
  flags: CuGrantFlags
}

// ── Sub gates ──────────────────────────────────────────────────────────────

export interface CuSubGates {
  pixelValidation: boolean
  clipboardPasteMultiline: boolean
  mouseAnimation: boolean
  hideBeforeAction: boolean
  autoTargetDisplay: boolean
  clipboardGuard: boolean
}

// ── Executor ───────────────────────────────────────────────────────────────

export interface ComputerUseCapabilities {
  screenshotFiltering: 'native' | 'none'
  platform: string
  hostBundleId?: string
}

export interface ComputerExecutor {
  capabilities: ComputerUseCapabilities

  prepareForAction(
    allowlistBundleIds: string[],
    displayId?: number,
  ): Promise<string[]>
  previewHideSet(
    allowlistBundleIds: string[],
    displayId?: number,
  ): Promise<Array<{ bundleId: string; displayName: string }>>

  getDisplaySize(displayId?: number): Promise<DisplayGeometry>
  listDisplays(): Promise<DisplayGeometry[]>
  findWindowDisplays(
    bundleIds: string[],
  ): Promise<Array<{ bundleId: string; displayIds: number[] }>>
  resolvePrepareCapture(opts: {
    allowedBundleIds: string[]
    preferredDisplayId?: number
    autoResolve: boolean
    doHide?: boolean
  }): Promise<ResolvePrepareCaptureResult>
  screenshot(opts: {
    allowedBundleIds: string[]
    displayId?: number
  }): Promise<ScreenshotResult>
  zoom(
    regionLogical: { x: number; y: number; w: number; h: number },
    allowedBundleIds: string[],
    displayId?: number,
  ): Promise<{ base64: string; width: number; height: number }>

  key(keySequence: string, repeat?: number): Promise<void>
  holdKey(keyNames: string[], durationMs: number): Promise<void>
  type(text: string, opts: { viaClipboard: boolean }): Promise<void>
  readClipboard(): Promise<string>
  writeClipboard(text: string): Promise<void>

  moveMouse(x: number, y: number): Promise<void>
  click(
    x: number,
    y: number,
    button: 'left' | 'right' | 'middle',
    count: 1 | 2 | 3,
    modifiers?: string[],
  ): Promise<void>
  mouseDown(): Promise<void>
  mouseUp(): Promise<void>
  getCursorPosition(): Promise<{ x: number; y: number }>
  drag(
    from: { x: number; y: number } | undefined,
    to: { x: number; y: number },
  ): Promise<void>
  scroll(x: number, y: number, dx: number, dy: number): Promise<void>

  getFrontmostApp(): Promise<FrontmostApp | null>
  appUnderPoint(
    x: number,
    y: number,
  ): Promise<{ bundleId: string; displayName: string } | null>
  listInstalledApps(): Promise<InstalledApp[]>
  getAppIcon(path: string): Promise<string | undefined>
  listRunningApps(): Promise<RunningApp[]>
  openApp(bundleId: string): Promise<void>
}

// ── Host adapter ──────────────────────────────────────────────────────────

export interface Logger {
  silly(message: string, ...args: unknown[]): void
  debug(message: string, ...args: unknown[]): void
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

export interface PixelCompareResult {
  skipped: boolean
  equal: boolean
}

export interface ComputerUseHostAdapter {
  serverName: string
  logger: Logger
  executor: ComputerExecutor
  ensureOsPermissions(): Promise<
    { granted: true } | { granted: false; accessibility: boolean; screenRecording: boolean }
  >
  isDisabled(): boolean
  getSubGates(): CuSubGates
  getAutoUnhideEnabled(): boolean
  cropRawPatch(...args: unknown[]): PixelCompareResult | null
}

// ── Session binding ───────────────────────────────────────────────────────

export type CuContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType?: string }
  | { type: 'audio'; data: string; mimeType?: string }
  | { type: 'resource'; resource: unknown }

export interface CuCallToolResult {
  content: CuContentBlock[] | CuContentBlock | unknown
  telemetry?: {
    error_kind?: string
    [key: string]: unknown
  }
}

export interface ComputerUseSessionContext {
  getAllowedApps(): readonly AppGrant[]
  getGrantFlags(): CuGrantFlags
  getUserDeniedBundleIds(): string[]
  getSelectedDisplayId(): number | undefined
  getDisplayPinnedByModel(): boolean
  getDisplayResolvedForApps(): string | undefined
  getLastScreenshotDims(): ScreenshotDims | undefined

  onPermissionRequest(
    request: CuPermissionRequest,
    dialogSignal?: unknown,
  ): Promise<CuPermissionResponse>
  onAllowedAppsChanged(apps: AppGrant[], flags: CuGrantFlags): void
  onAppsHidden(ids: string[]): void
  onResolvedDisplayUpdated(displayId: number): void
  onDisplayPinned(displayId: number | undefined): void
  onDisplayResolvedForApps(key: string): void
  onScreenshotCaptured(dims: ScreenshotDims): void

  checkCuLock(): Promise<{ holder: string | undefined; isSelf: boolean }>
  acquireCuLock(): Promise<void>
  formatLockHeldMessage(holder: string): string
}

// ── Tools ─────────────────────────────────────────────────────────────────

export interface ComputerUseToolDef {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
  }
}
