/**
 * Types for LSP server configuration and lifecycle.
 */

/** Communication transport used to talk to an LSP server. */
export type LspTransport = 'stdio' | 'socket'

/**
 * Configuration of a single LSP server, as declared in a plugin's
 * `.lsp.json` or manifest. Mirrors LspServerConfigSchema.
 */
export type LspServerConfig = {
  /** Command to execute the LSP server (e.g. "typescript-language-server"). */
  command: string
  /** Command-line arguments to pass to the server. */
  args?: string[]
  /** Mapping from file extension to LSP language ID. */
  extensionToLanguage: Record<string, string>
  /** Communication transport mechanism. Defaults to 'stdio'. */
  transport?: LspTransport
  /** Environment variables to set when starting the server. */
  env?: Record<string, string>
  /** Initialization options passed to the server during initialization. */
  initializationOptions?: unknown
  /** Settings sent via workspace/didChangeConfiguration. */
  settings?: unknown
  /** Workspace folder path to use for the server. */
  workspaceFolder?: string
  /** Maximum time to wait for server startup (ms). */
  startupTimeout?: number
  /** Maximum time to wait for graceful shutdown (ms). */
  shutdownTimeout?: number
  /** Whether to restart the server if it crashes. */
  restartOnCrash?: boolean
  /** Maximum number of restart attempts before giving up. */
  maxRestarts?: number
}

/** Where a server configuration came from. */
export type LspServerScope =
  | 'user'
  | 'project'
  | 'local'
  | 'enterprise'
  | 'dynamic'

/** A server configuration tagged with its scope and originating plugin. */
export type ScopedLspServerConfig = LspServerConfig & {
  scope: LspServerScope
  /** Plugin (or settings source) that declared the server. */
  source: string
}

/** Lifecycle state of a running LSP server instance. */
export type LspServerState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'
