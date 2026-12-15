/**
 * Startup banner for the session server.
 */
import type { ServerConfig } from './types.js'

/** Print the server banner (URL, auth token and connect hint) to stderr. */
export function printBanner(
  config: ServerConfig,
  authToken: string,
  port: number,
): void {
  const httpUrl = config.unix
    ? `unix:${config.unix}`
    : `http://${config.host}:${port}`
  const connectUrl = config.unix
    ? `cc+unix://${authToken}@${config.unix}`
    : `cc://${authToken}@${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${port}`

  process.stderr.write(
    [
      '',
      '  Fang session server',
      `  Listening   ${httpUrl}`,
      `  Auth token  ${authToken}`,
      `  Connect     claude ${connectUrl}`,
      '',
    ].join('\n') + '\n',
  )
}
