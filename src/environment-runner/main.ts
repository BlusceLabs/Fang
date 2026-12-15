/**
 * `claude environment-runner` - headless BYOC runner.
 *
 * Claims work from the environments work queue using an environment id and
 * secret, executes each claimed session locally and reports completion.
 * Polling doubles as the runner's heartbeat.
 *
 * Usage:
 *   claude environment-runner --environment-id <id> --environment-secret <secret>
 *     [--api-url <url>] [--workspace-root <dir>] [--permission-mode <mode>]
 *     [--verbose]
 */
import { tmpdir } from 'os'
import { join } from 'path'
import { createBridgeApiClient } from '../bridge/bridgeApi.js'
import { createSessionSpawner } from '../bridge/sessionRunner.js'
import type { WorkResponse } from '../bridge/types.js'
import { getOauthConfig } from '../constants/oauth.js'
import { getClaudeAIOAuthTokens } from '../utils/auth.js'
import { errorMessage } from '../utils/errors.js'
import { executeWorkSession } from './sessionExecutor.js'

type RunnerOptions = {
  environmentId: string
  environmentSecret: string
  baseUrl: string
  workspaceRoot: string
  permissionMode?: string
  verbose: boolean
}

/** Delay after a poll failure before retrying. */
const POLL_ERROR_DELAY_MS = 5_000

function parseArgs(args: string[]): RunnerOptions {
  const get = (flag: string): string | undefined => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : args[index + 1]
  }

  const environmentId =
    get('--environment-id') ?? process.env.FANG_ENVIRONMENT_ID
  const environmentSecret =
    get('--environment-secret') ?? process.env.FANG_ENVIRONMENT_SECRET
  if (!environmentId) {
    throw new Error(
      'Missing --environment-id (or CLAUDE_ENVIRONMENT_ID)',
    )
  }
  if (!environmentSecret) {
    throw new Error(
      'Missing --environment-secret (or CLAUDE_ENVIRONMENT_SECRET)',
    )
  }

  return {
    environmentId,
    environmentSecret,
    baseUrl:
      get('--api-url') ??
      process.env.ANTHROPIC_BASE_URL ??
      getOauthConfig().BASE_API_URL,
    workspaceRoot: get('--workspace-root') ?? join(tmpdir(), 'fang-env-runner'),
    permissionMode: get('--permission-mode'),
    verbose: args.includes('--verbose'),
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

/** Entrypoint for `claude environment-runner`. */
export async function environmentRunnerMain(args: string[]): Promise<void> {
  const options = parseArgs(args)
  const debug = (message: string): void => {
    if (options.verbose) process.stderr.write(`[environment-runner] ${message}\n`)
  }

  const api = createBridgeApiClient({
    baseUrl: options.baseUrl,
    getAccessToken: () => getClaudeAIOAuthTokens()?.accessToken,
    runnerVersion: MACRO.VERSION,
    onDebug: debug,
  })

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

  process.stderr.write(
    `Environment runner started for ${options.environmentId}\n`,
  )

  while (!shuttingDown) {
    let work: WorkResponse | null = null
    try {
      work = await api.pollForWork(
        options.environmentId,
        options.environmentSecret,
      )
    } catch (error) {
      debug(`poll failed: ${errorMessage(error)}`)
      await sleep(POLL_ERROR_DELAY_MS)
      continue
    }
    if (!work || shuttingDown) continue

    await executeWorkSession(work, {
      environmentId: options.environmentId,
      workspaceRoot: options.workspaceRoot,
      spawner,
      api,
      onDebug: debug,
    })
  }

  process.stderr.write('Environment runner stopped\n')
}
