/**
 * Local environment-secret store.
 *
 * Secrets are kept in `<config>/secrets.json` (mode 0600 where the platform
 * supports it) and are never sent to the model. They are:
 *   - injected into every child process this CLI spawns (shell tools, MCP
 *     stdio servers, LSP servers, hooks) through `subprocessEnv()`
 *   - best-effort redacted from tool output through `getRedactor()`
 *
 * Two scopes exist: `global` applies to every project, `project` applies to
 * the project root of the current session. A project secret overrides a
 * global secret with the same name.
 */

import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises'
import { readFileSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { getProjectRoot } from '../../bootstrap/state.js'
import { logForDebugging } from '../../utils/debug.js'
import { getFangConfigHomeDir } from '../../utils/envUtils.js'
import { setLogRedactor } from '../../utils/logRedaction.js'
import { createRedactor, type Redactor, type RetiredSecret } from './redact.js'

export type { Redactor, RetiredSecret } from './redact.js'

export type SecretScope = 'global' | 'project'

export type SecretSummary = {
  name: string
  scope: SecretScope
  updatedAt: number
}

type SecretRecord = {
  value: string
  updatedAt: number
}

type SecretsFile = {
  version: 1
  global: Record<string, SecretRecord>
  projects: Record<string, Record<string, SecretRecord>>
}

export const SECRETS_FILE_NAME = 'secrets.json'
export const SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/
export const MAX_SECRET_NAME_LENGTH = 128
export const MAX_SECRET_VALUE_LENGTH = 65_536

/**
 * Names whose inherited value controls how processes are launched. Letting a
 * stored secret override them would let a secret change the shell's own
 * behaviour (or the CLI's), so they are rejected.
 */
export const RESERVED_SECRET_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'IFS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'BUN_OPTIONS',
  'CLAUDE_CONFIG_DIR',
  'FANG_CONFIG_DIR',
  'FANG_OAUTH_TOKEN',
  'FANG_FLAGS',
  'FANG_SESSION_ID',
  'FANG_PASSWORD',
])

const MAX_RETIRED_PER_SCOPE = 64
const WRITE_RETRY_DELAYS_MS = [10, 25, 50, 100, 200]

export class SecretsStoreError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SecretsStoreError'
  }
}

// ---------------------------------------------------------------------------
// Paths and keys
// ---------------------------------------------------------------------------

export function getSecretsFilePath(): string {
  return join(getFangConfigHomeDir(), SECRETS_FILE_NAME)
}

/**
 * Stable key for a project's secrets. Windows paths are case-insensitive, so
 * they are folded to avoid two entries for the same checkout.
 */
export function projectKeyFromPath(root: string): string {
  const normalized = root.normalize('NFC').replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function currentProjectKey(): string {
  const root = getProjectRoot()
  return projectKeyFromPath(root.length > 0 ? root : process.cwd())
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Returns an error message, or null when the name is usable. */
export function validateSecretName(name: string): string | null {
  if (name.length === 0) return 'Secret name must not be empty'
  if (name.length > MAX_SECRET_NAME_LENGTH) {
    return `Secret name must be at most ${MAX_SECRET_NAME_LENGTH} characters`
  }
  if (!SECRET_NAME_PATTERN.test(name)) {
    return `Secret name must be an uppercase POSIX identifier (e.g. ELEVENLABS_API_KEY), got "${name}"`
  }
  if (RESERVED_SECRET_NAMES.has(name)) {
    return `Environment variable name is reserved: ${name}`
  }
  return null
}

/** Returns an error message, or null when the value is usable. */
export function validateSecretValue(value: string): string | null {
  if (value.length === 0) return 'Secret value must not be empty'
  if (value.length > MAX_SECRET_VALUE_LENGTH) {
    return `Secret value must be at most ${MAX_SECRET_VALUE_LENGTH} characters`
  }
  if (value.includes('\0')) return 'Secret value must not contain NUL bytes'
  // A newline at the end is what `echo` adds; anything more means the user
  // pasted more than a single value.
  const trimmed = value.replace(/[\r\n]+$/, '')
  if (/[\r\n]/.test(trimmed)) {
    return 'Secret value must be a single line'
  }
  return null
}

// ---------------------------------------------------------------------------
// File layer
// ---------------------------------------------------------------------------

function emptyStore(): SecretsFile {
  return { version: 1, global: {}, projects: {} }
}

/**
 * Shared empty snapshot for read-only paths. Caching its identity keeps the
 * redactor/env caches warm before the first secret is ever written.
 */
const EMPTY_STORE: SecretsFile = emptyStore()

/** Copy-on-write clone so a failed write cannot mutate the cached snapshot. */
function cloneStore(store: SecretsFile): SecretsFile {
  const projects: Record<string, Record<string, SecretRecord>> = {}
  for (const [key, bucket] of Object.entries(store.projects)) {
    projects[key] = { ...bucket }
  }
  return { version: 1, global: { ...store.global }, projects }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function normalizeRecordMap(input: unknown): Record<string, SecretRecord> {
  if (typeof input !== 'object' || input === null) return {}
  const out: Record<string, SecretRecord> = {}
  for (const [name, raw] of Object.entries(input)) {
    if (typeof raw !== 'object' || raw === null) continue
    const record = raw as { value?: unknown; updatedAt?: unknown }
    if (typeof record.value !== 'string') continue
    out[name] = {
      value: record.value,
      updatedAt:
        typeof record.updatedAt === 'number' ? record.updatedAt : Date.now(),
    }
  }
  return out
}

/**
 * Parse a store file. Unknown or older shapes are rejected rather than
 * guessed, so a corrupt file is reported instead of silently losing secrets.
 */
export function parseSecretsFile(raw: string): SecretsFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new SecretsStoreError('secrets.json is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new SecretsStoreError('secrets.json must contain an object')
  }
  const file = parsed as {
    version?: unknown
    global?: unknown
    projects?: unknown
  }
  if (file.version !== 1) {
    throw new SecretsStoreError('secrets.json has an unsupported version')
  }
  const projections: Record<string, Record<string, SecretRecord>> = {}
  if (typeof file.projects === 'object' && file.projects !== null) {
    for (const [key, value] of Object.entries(file.projects)) {
      projections[key] = normalizeRecordMap(value)
    }
  }
  return { version: 1, global: normalizeRecordMap(file.global), projects: projections }
}

type StoreCache = {
  file: string
  mtimeMs: number
  size: number
  store: SecretsFile
}

let storeCache: StoreCache | null = null

function cacheIsCurrent(file: string, mtimeMs: number, size: number): boolean {
  return (
    storeCache !== null &&
    storeCache.file === file &&
    storeCache.mtimeMs === mtimeMs &&
    storeCache.size === size
  )
}

/**
 * Synchronous read used on hot paths (child-process env, redaction). Falls
 * back to the last good snapshot when the file is momentarily unreadable.
 */
const warned = new Set<string>()

/**
 * Warn once per path when a credential file is group/world-readable.
 *
 * Hand-made secret files (or ones an older release wrote without an explicit
 * mode) commonly end up 0o644 under the default umask. No-op on non-POSIX:
 * Windows ACLs don't map onto group/other bits, and st_mode there is
 * synthesized.
 */
function warnIfBroadlyReadable(path: string): void {
  if (process.platform === 'win32' || warned.has(path)) return
  let mode: number
  try {
    mode = statSync(path).mode
  } catch {
    return
  }
  if ((mode & 0o044) === 0) return
  warned.add(path)
  logForDebugging(
    `${path} is group/world-readable (mode 0${(mode & 0o777).toString(8)}) and contains secrets. Run: chmod 600 ${path}`,
    { level: 'warn' },
  )
}

export function loadSecretsSync(): SecretsFile {
  const file = getSecretsFilePath()
  try {
    const info = statSync(file)
    if (cacheIsCurrent(file, info.mtimeMs, info.size)) {
      return storeCache!.store
    }
    warnIfBroadlyReadable(file)
    const store = parseSecretsFile(readFileSync(file, 'utf8'))
    storeCache = { file, mtimeMs: info.mtimeMs, size: info.size, store }
    return store
  } catch (error) {
    if (isNotFound(error)) {
      storeCache = null
      return EMPTY_STORE
    }
    logForDebugging(
      `secrets: could not read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return storeCache?.store ?? EMPTY_STORE
  }
}

export async function loadSecrets(): Promise<SecretsFile> {
  const file = getSecretsFilePath()
  try {
    const info = await stat(file)
    if (cacheIsCurrent(file, info.mtimeMs, info.size)) {
      return storeCache!.store
    }
    const store = parseSecretsFile(await readFile(file, 'utf8'))
    storeCache = { file, mtimeMs: info.mtimeMs, size: info.size, store }
    return store
  } catch (error) {
    if (isNotFound(error)) {
      storeCache = null
      return emptyStore()
    }
    const detail = error instanceof Error ? error.message : String(error)
    if (error instanceof SecretsStoreError) throw error
    throw new SecretsStoreError(`Could not read ${file}: ${detail}`)
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined
      const retryable = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
      if (!retryable || attempt >= WRITE_RETRY_DELAYS_MS.length) throw error
      await new Promise(resolve => setTimeout(resolve, WRITE_RETRY_DELAYS_MS[attempt] ?? 200))
    }
  }
}

/**
 * Writes atomically: a sibling temporary file is written and renamed over the
 * target, so a crash never leaves a half-written store. The file is created
 * with mode 0600 where the platform honours it.
 */
export async function writeSecretsFile(store: SecretsFile): Promise<void> {
  const file = getSecretsFilePath()
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  const body = `${JSON.stringify(store, null, 2)}\n`
  try {
    await writeFile(temporary, body, { encoding: 'utf8', mode: 0o600 })
    await renameWithRetry(temporary, file)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw new SecretsStoreError(
      `Could not write ${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    await chmod(file, 0o600)
  } catch {
    // Windows and some filesystems do not support POSIX modes.
  }
  try {
    const info = await stat(file)
    storeCache = { file, mtimeMs: info.mtimeMs, size: info.size, store }
  } catch {
    storeCache = null
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function projectSecrets(
  store: SecretsFile,
  projectKey: string,
): Record<string, SecretRecord> {
  return store.projects[projectKey] ?? {}
}

/**
 * Effective secrets for a project: global first, project overrides. This is
 * the only function that returns values.
 */
export function resolveSecrets(
  store: SecretsFile,
  projectKey: string,
): Record<string, string> {
  const resolved: Record<string, string> = {}
  for (const [name, record] of Object.entries(store.global)) {
    resolved[name] = record.value
  }
  for (const [name, record] of Object.entries(projectSecrets(store, projectKey))) {
    resolved[name] = record.value
  }
  return resolved
}

/** Effective summaries for a project, sorted by name. Never includes values. */
export function summarizeSecrets(
  store: SecretsFile,
  projectKey: string,
): SecretSummary[] {
  const summaries = new Map<string, SecretSummary>()
  for (const [name, record] of Object.entries(store.global)) {
    summaries.set(name, { name, scope: 'global', updatedAt: record.updatedAt })
  }
  for (const [name, record] of Object.entries(projectSecrets(store, projectKey))) {
    summaries.set(name, { name, scope: 'project', updatedAt: record.updatedAt })
  }
  return Array.from(summaries.values()).sort((a, b) => a.name.localeCompare(b.name))
}

export function listSecretSummaries(projectKey = currentProjectKey()): SecretSummary[] {
  return summarizeSecrets(loadSecretsSync(), projectKey)
}

/** Whether this exact scope holds the name, ignoring project overrides. */
export function hasSecret(
  name: string,
  scope: SecretScope,
  projectKey = currentProjectKey(),
): boolean {
  const store = loadSecretsSync()
  const bucket = scope === 'global' ? store.global : store.projects[projectKey]
  return bucket?.[name] !== undefined
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type SetSecretInput = {
  name: string
  value: string
  scope: SecretScope
  projectKey?: string
}

export async function setSecret(input: SetSecretInput): Promise<SecretSummary> {
  const nameError = validateSecretName(input.name)
  if (nameError) throw new SecretsStoreError(nameError)
  const valueError = validateSecretValue(input.value)
  if (valueError) throw new SecretsStoreError(valueError)

  const projectKey = input.projectKey ?? currentProjectKey()
  const store = cloneStore(await loadSecrets())
  const bucket =
    input.scope === 'global'
      ? store.global
      : (store.projects[projectKey] ??= {})

  // Terminating newlines are an artefact of pasting or `echo`; keeping them
  // would put a stray newline in every spawned process's environment.
  const value = input.value.replace(/[\r\n]+$/, '')

  const previous = bucket[input.name]
  if (previous !== undefined && previous.value !== value) {
    rememberRetired(input.scope, projectKey, input.name, previous.value)
  }

  const updatedAt = Date.now()
  bucket[input.name] = { value, updatedAt }
  await writeSecretsFile(store)
  return { name: input.name, scope: input.scope, updatedAt }
}

export type RemoveSecretInput = {
  name: string
  scope: SecretScope
  projectKey?: string
}

/** Returns true when a secret was removed. */
export async function removeSecret(input: RemoveSecretInput): Promise<boolean> {
  const nameError = validateSecretName(input.name)
  if (nameError) throw new SecretsStoreError(nameError)

  const projectKey = input.projectKey ?? currentProjectKey()
  const store = cloneStore(await loadSecrets())
  const bucket =
    input.scope === 'global' ? store.global : store.projects[projectKey]
  if (bucket === undefined) return false
  const existing = bucket[input.name]
  if (existing === undefined) return false

  rememberRetired(input.scope, projectKey, input.name, existing.value)
  delete bucket[input.name]
  if (input.scope === 'project' && Object.keys(bucket).length === 0) {
    delete store.projects[projectKey]
  }
  await writeSecretsFile(store)
  return true
}

// ---------------------------------------------------------------------------
// Rotation memory and redaction
// ---------------------------------------------------------------------------

const retiredByScope = new Map<string, RetiredSecret[]>()

function scopeMemoryKey(scope: SecretScope, projectKey: string): string {
  return scope === 'global' ? 'global' : `project:${projectKey}`
}

function rememberRetired(
  scope: SecretScope,
  projectKey: string,
  name: string,
  value: string,
): void {
  const key = scopeMemoryKey(scope, projectKey)
  const current = retiredByScope.get(key) ?? []
  if (current.some(entry => entry.name === name && entry.value === value)) return
  const next = [...current, { name, value }]
  retiredByScope.set(key, next.slice(-MAX_RETIRED_PER_SCOPE))
  redactorCache = null
}

function retiredForProject(projectKey: string): RetiredSecret[] {
  return [
    ...(retiredByScope.get('global') ?? []),
    ...(retiredByScope.get(scopeMemoryKey('project', projectKey)) ?? []),
  ]
}

let redactorCache: { store: SecretsFile; projectKey: string; redactor: Redactor } | null =
  null

export function getRedactor(projectKey = currentProjectKey()): Redactor {
  if (!isSecretsEnabled()) return createRedactor({})
  const store = loadSecretsSync()
  if (
    redactorCache !== null &&
    redactorCache.store === store &&
    redactorCache.projectKey === projectKey
  ) {
    return redactorCache.redactor
  }
  const redactor = createRedactor(
    resolveSecrets(store, projectKey),
    retiredForProject(projectKey),
  )
  redactorCache = { store, projectKey, redactor }
  return redactor
}

export function redactSecretsText(text: string): string {
  const redactor = getRedactor()
  return redactor.active ? redactor.text(text) : text
}

/**
 * Deep-redacts strings inside a tool result before it reaches the model or
 * the transcript. Returns the same object when nothing matched.
 */
export function redactSecretsValue<T>(value: T): T {
  const redactor = getRedactor()
  return redactor.active ? redactor.value(value) : value
}

// The log writers cannot import this module (it logs through them), so the
// redactor is installed here: every log line written after the secrets
// service loads is redacted before it reaches disk.
setLogRedactor(redactSecretsText)

let envCache: { store: SecretsFile; projectKey: string; env: Record<string, string> } | null =
  null

/**
 * Environment to inject into child processes. Cached by store snapshot so the
 * per-spawn cost is one `statSync`.
 */
export function getSecretEnv(projectKey = currentProjectKey()): Record<string, string> {
  if (!isSecretsEnabled()) return {}
  const store = loadSecretsSync()
  if (
    envCache !== null &&
    envCache.store === store &&
    envCache.projectKey === projectKey
  ) {
    return envCache.env
  }
  const env = resolveSecrets(store, projectKey)
  envCache = { store, projectKey, env }
  return env
}

/** Drop memoized values after an out-of-process change. */
export function invalidateSecretsCache(): void {
  storeCache = null
  redactorCache = null
  envCache = null
}

export function isSecretsEnabled(): boolean {
  return process.env.FANG_DISABLE_SECRETS !== '1'
}
