/**
 * Executes one claimed work item for a BYOC / self-hosted runner:
 * prepares the workspace from the work secret, registers the worker for
 * CCR v2 sessions, spawns the session and reports the outcome.
 */
import { mkdir } from 'fs/promises'
import { join } from 'path'
import type {
  SessionSpawner,
  WorkResponse,
  WorkSecret,
} from '../bridge/types.js'
import {
  buildCCRv2SdkUrl,
  buildSdkUrl,
  decodeWorkSecret,
  registerWorker,
} from '../bridge/workSecret.js'
import { logForDebugging } from '../utils/debug.js'
import { errorMessage } from '../utils/errors.js'
import { execFileNoThrow } from '../utils/execFileNoThrow.js'

/** The subset of the environments API a runner needs. */
export type RunnerWorkApi = {
  acknowledgeWork(
    environmentId: string,
    workId: string,
    sessionToken: string,
  ): Promise<void>
  stopWork(environmentId: string, workId: string, force: boolean): Promise<void>
  heartbeatWork(
    environmentId: string,
    workId: string,
    sessionToken: string,
  ): Promise<{ lease_extended: boolean; state: string }>
}

export type SessionExecutorDeps = {
  environmentId: string
  /** Directory under which per-session workspaces are created. */
  workspaceRoot: string
  spawner: SessionSpawner
  api: RunnerWorkApi
  heartbeatIntervalMs?: number
  onDebug?: (message: string) => void
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_')
}

/**
 * Clone the session's git sources into a fresh workspace directory and
 * return it.
 */
export async function prepareWorkspace(
  workspaceRoot: string,
  sessionId: string,
  secret: WorkSecret,
): Promise<string> {
  const dir = join(workspaceRoot, `session-${safeId(sessionId)}`)
  await mkdir(workspaceRoot, { recursive: true })

  let cloned = false
  let sourceIndex = 0
  for (const source of secret.sources) {
    if (source.type !== 'git_repository' || !source.git_info) continue
    const { repo, ref, token } = source.git_info
    const url =
      token && repo.startsWith('https://')
        ? repo.replace('https://', `https://x-access-token:${token}@`)
        : repo
    const target = cloned ? join(dir, `source-${sourceIndex}`) : dir
    sourceIndex++
    const args = [
      'clone',
      '--depth',
      '1',
      ...(ref ? ['--branch', ref] : []),
      url,
      target,
    ]
    const result = await execFileNoThrow('git', args)
    if (result.code !== 0) {
      throw new Error(`git clone failed for ${repo}: ${result.stderr}`)
    }
    cloned = true
  }

  if (!cloned) {
    await mkdir(dir, { recursive: true })
  }
  return dir
}

/**
 * Run one claimed work item to completion. Acknowledges the work, streams the
 * session, heartbeats its lease and stops the work when the session ends.
 */
export async function executeWorkSession(
  work: WorkResponse,
  deps: SessionExecutorDeps,
): Promise<void> {
  const debug = deps.onDebug ?? (() => {})
  const sessionId = work.data.id
  const secret = decodeWorkSecret(work.secret)

  await deps.api.acknowledgeWork(
    deps.environmentId,
    work.id,
    secret.session_ingress_token,
  )
  debug(`claimed work ${work.id} for session ${sessionId}`)

  const dir = await prepareWorkspace(
    deps.workspaceRoot,
    sessionId,
    secret,
  )

  const useCcrV2 = secret.use_code_sessions === true
  const sdkUrl = useCcrV2
    ? buildCCRv2SdkUrl(secret.api_base_url, sessionId)
    : buildSdkUrl(secret.api_base_url, sessionId)
  const workerEpoch = useCcrV2
    ? await registerWorker(sdkUrl, secret.session_ingress_token)
    : undefined

  const handle = deps.spawner.spawn(
    {
      sessionId,
      sdkUrl,
      accessToken: secret.session_ingress_token,
      useCcrV2,
      workerEpoch,
    },
    dir,
  )

  const heartbeat = setInterval(() => {
    void deps.api
      .heartbeatWork(
        deps.environmentId,
        work.id,
        secret.session_ingress_token,
      )
      .catch(error => debug(`heartbeat failed: ${errorMessage(error)}`))
  }, deps.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)
  heartbeat.unref?.()

  try {
    const status = await handle.done
    debug(`session ${sessionId} finished: ${status}`)
  } catch (error) {
    logForDebugging(`[runner] session ${sessionId} failed: ${errorMessage(error)}`)
  } finally {
    clearInterval(heartbeat)
    await deps.api
      .stopWork(deps.environmentId, work.id, false)
      .catch(error => debug(`stopWork failed: ${errorMessage(error)}`))
  }
}

