/**
 * `claude self-hosted-runner` - headless runner for the SelfHostedRunner
 * WorkerService API.
 *
 * Registers once, then polls for work. The poll request IS the heartbeat, so
 * there is no separate keep-alive: as long as the runner polls, the service
 * knows it is alive.
 *
 * Usage:
 *   claude self-hosted-runner [--api-url <url>] [--token <token>]
 *     [--name <runner-name>] [--workspace-root <dir>]
 *     [--permission-mode <mode>] [--verbose]
 */
import { tmpdir } from 'os'
import { join } from 'path'
import axios from 'axios'
import { createSessionSpawner } from '../bridge/sessionRunner.js'
import {
  buildCCRv2SdkUrl,
  buildSdkUrl,
  decodeWorkSecret,
  registerWorker,
} from '../bridge/workSecret.js'
import { getOauthConfig } from '../constants/oauth.js'
import { getClaudeAIOAuthTokens } from '../utils/auth.js'
import { errorMessage } from '../utils/errors.js'
import { prepareWorkspace } from '../environment-runner/sessionExecutor.js'

// WorkerService API contract (register + poll; poll is heartbeat).
const REGISTER_PATH = '/v1/self_hosted_runner/workers'
const workerPath = (workerId: string): string =>
  `/v1/self_hosted_runner/workers/${workerId}`
const pollPath = (workerId: string): string => `${workerPath(workerId)}/work/poll`
const ackPath = (workerId: string, workId: string): string =>
  `${workerPath(workerId)}/work/${workId}/ack`

type RunnerOptions = {
  baseUrl: string
  token: string
  name: string
  workspaceRoot: string
  permissionMode?: string
  verbose: boolean
}

type RegisteredWorker = { worker_id: string }

type SelfHostedWork = {
  id: string
  session_id: string
  /** Base64url-encoded work secret (same format as environments work). */
  secret: string
}

const MAX_CONSECUTIVE_POLL_FAILURES = 10
const POLL_ERROR_DELAY_MS = 5_000

function parseArgs(args: string[]): RunnerOptions {
  const get = (flag: string): string | undefined => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : args[index + 1]
  }
  const token =
    get('--token') ??
    process.env.FANG_SELF_HOSTED_RUNNER_TOKEN ??
    getClaudeAIOAuthTokens()?.accessToken
  if (!token) {
    throw new Error(
      'Missing runner token: pass --token or log in with `claude auth login`',
    )
  }
  return {
    baseUrl:
      get('--api-url') ??
      process.env.ANTHROPIC_BASE_URL ??
      getOauthConfig().BASE_API_URL,
    token,
    name: get('--name') ?? `fang-runner-${process.pid}`,
    workspaceRoot:
      get('--workspace-root') ?? join(tmpdir(), 'fang-self-hosted-runner'),
    permissionMode: get('--permission-mode'),
    verbose: args.includes('--verbose'),
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

/** Entrypoint for `claude self-hosted-runner`. */
export async function selfHostedRunnerMain(args: string[]): Promise<void> {
  const options = parseArgs(args)
  const debug = (message: string): void => {
    if (options.verbose) process.stderr.write(`[self-hosted-runner] ${message}\n`)
  }

  const http = axios.create({
    baseURL: options.baseUrl,
    timeout: 30_000,
    headers: {
      authorization: `Bearer ${options.token}`,
      'anthropic-version': '2023-06-01',
    },
  })

  const registration = await http.post<RegisteredWorker>(REGISTER_PATH, {
    name: options.name,
    version: MACRO.VERSION,
  })
  const workerId = registration.data.worker_id
  if (!workerId) {
    throw new Error('WorkerService registration did not return a worker_id')
  }
  process.stderr.write(
    `Self-hosted runner registered as ${workerId} (${options.name})\n`,
  )

  const spawner = createSessionSpawner({
    execPath: process.execPath,
    scriptArgs: process.argv[1] ? [process.argv[1]] : [],
    env: process.env,
    verbose: options.verbose,
    sandbox: false,
    permissionMode: options.permissionMode,
    onDebug: debug,
  })

  let shuttingDown = false
  process.once('SIGTERM', () => {
    shuttingDown = true
  })
  process.once('SIGINT', () => {
    shuttingDown = true
  })

  let consecutiveFailures = 0
  while (!shuttingDown) {
    let work: SelfHostedWork | null = null
    try {
      // Poll doubles as heartbeat.
      const response = await http.get<{ work: SelfHostedWork | null }>(
        pollPath(workerId),
      )
      work = response.data.work
      consecutiveFailures = 0
    } catch (error) {
      consecutiveFailures++
      debug(`poll failed (${consecutiveFailures}): ${errorMessage(error)}`)
      if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
        throw new Error(
          `Giving up after ${consecutiveFailures} consecutive poll failures: ${errorMessage(error)}`,
        )
      }
      await sleep(POLL_ERROR_DELAY_MS)
      continue
    }
    if (!work) continue

    let ackStatus: 'completed' | 'failed' = 'failed'
    let ackError: string | undefined
    try {
      const secret = decodeWorkSecret(work.secret)
      const dir = await prepareWorkspace(
        options.workspaceRoot,
        work.session_id,
        secret,
      )
      const useCcrV2 = secret.use_code_sessions === true
      const sdkUrl = useCcrV2
        ? buildCCRv2SdkUrl(secret.api_base_url, work.session_id)
        : buildSdkUrl(secret.api_base_url, work.session_id)
      const workerEpoch = useCcrV2
        ? await registerWorker(sdkUrl, secret.session_ingress_token)
        : undefined
      const handle = spawner.spawn(
        {
          sessionId: work.session_id,
          sdkUrl,
          accessToken: secret.session_ingress_token,
          useCcrV2,
          workerEpoch,
        },
        dir,
      )
      const status = await handle.done
      debug(`session ${work.session_id} finished: ${status}`)
      ackStatus = 'completed'
    } catch (error) {
      ackError = errorMessage(error)
      debug(`work ${work.id} failed: ${ackError}`)
    } finally {
      await http
        .post(ackPath(workerId, work.id), {
          status: ackStatus,
          ...(ackError && { error: ackError }),
        })
        .catch(error => debug(`ack failed: ${errorMessage(error)}`))
    }
  }

  await http
    .delete(workerPath(workerId))
    .catch(error => debug(`deregister failed: ${errorMessage(error)}`))
  process.stderr.write('Self-hosted runner stopped\n')
}
