/**
 * `fang dashboard [--port N] [--host H] [--no-open] [--insecure]` - serve the
 * local web dashboard.
 *
 * Loopback only by default; binding elsewhere requires --insecure because the
 * page exposes session metadata (titles, projects, sizes) to the network.
 */
import { startDashboard } from '../../web/server.js'
import { isLoopbackHost } from '../../web/server.js'
import { errorMessage } from '../utils/errors.js'

type DashboardArgs = {
  host: string
  port: number
  open: boolean
  insecure: boolean
}

export function parseDashboardArgs(argv: string[]): DashboardArgs {
  const args: DashboardArgs = {
    host: '127.0.0.1',
    port: 0,
    open: true,
    insecure: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const value = (): string => {
      const next = argv[++index]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      return next
    }
    switch (arg) {
      case '--host':
        args.host = value()
        break
      case '--port':
        args.port = Number(value())
        break
      case '--no-open':
        args.open = false
        break
      case '--insecure':
        args.insecure = true
        break
      case '--help':
      case '-h':
        throw new Error(
          'Usage: fang dashboard [--port N] [--host H] [--no-open] [--insecure]',
        )
      default:
        throw new Error(`unknown argument: ${arg}`)
    }
  }
  if (
    !Number.isInteger(args.port) ||
    args.port < 0 ||
    args.port > 65_535
  ) {
    throw new Error(`invalid port: ${args.port}`)
  }
  return args
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'win32'
      ? ['cmd', '/c', 'start', '', url]
      : process.platform === 'darwin'
        ? ['open', url]
        : ['xdg-open', url]
  try {
    Bun.spawn(command, { stdio: ['ignore', 'ignore', 'ignore'] }).unref()
  } catch {
    // Headless environments: the URL is printed anyway.
  }
}

/** Entrypoint for the `fang dashboard` subcommand. */
export async function dashboardMain(argv: string[]): Promise<void> {
  let args: DashboardArgs
  try {
    args = parseDashboardArgs(argv)
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`)
    process.exitCode = 2
    return
  }
  if (!isLoopbackHost(args.host) && !args.insecure) {
    process.stderr.write(
      `Refusing to bind ${args.host}: the dashboard exposes session metadata to the network. ` +
        'Pass --insecure if that is intended (and put authentication in front of it).\n',
    )
    process.exitCode = 2
    return
  }

  const handle = startDashboard({ host: args.host, port: args.port })
  process.stdout.write(`Fang dashboard: ${handle.url}\n`)
  if (args.host !== '127.0.0.1' && args.host !== 'localhost') {
    process.stderr.write(
      `Warning: listening on ${args.host} - anyone who can reach this port sees your session metadata.\n`,
    )
  }
  if (args.open) {
    openBrowser(handle.url)
  }

  const stop = (): void => {
    handle.stop()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  // The listening server keeps the process alive until stopped.
}
