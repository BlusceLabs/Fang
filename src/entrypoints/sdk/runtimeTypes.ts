/**
 * SDK runtime types - callbacks and interfaces with methods.
 *
 * Serializable types are generated from the Zod schemas in coreSchemas.ts
 * (see coreTypes.generated.ts); this module holds the hand-written,
 * non-serializable half of the public API.
 */
import type { Server } from 'http'
import type { z } from 'zod/v4'
import type {
  AccountInfo,
  AgentDefinition,
  HookEvent,
  HookInput,
  HookJSONOutput,
  McpSdkServerConfig,
  McpServerStatus,
  McpSetServersResult,
  ModelInfo,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  RewindFilesResult,
  SDKMessage,
  SDKUserMessage,
  SdkBeta,
  SdkPluginConfig,
  SettingSource,
  SlashCommand,
  ThinkingConfig,
} from './coreTypes.js'

// ---------------------------------------------------------------------------
// Effort
// ---------------------------------------------------------------------------

/** Reasoning effort levels supported by effort-capable models. */
export type EffortLevel = 'low' | 'medium' | 'high' | 'max'

// ---------------------------------------------------------------------------
// MCP (in-process SDK servers)
// ---------------------------------------------------------------------------

/** Shape accepted by z.object() for SDK MCP tool input. */
export type AnyZodRawShape = Record<string, z.ZodTypeAny>

/** Object type produced by a zod raw shape. */
export type InferShape<Schema extends AnyZodRawShape> = z.infer<
  z.ZodObject<Schema>
>

/** A tool served by an in-process SDK MCP server. */
export type SdkMcpToolDefinition<
  Schema extends AnyZodRawShape = AnyZodRawShape,
> = {
  name: string
  description: string
  inputSchema: Schema
  handler: (
    args: InferShape<Schema>,
    extra: unknown,
  ) => Promise<{
    content: Array<{ type: string; [key: string]: unknown }>
    isError?: boolean
  }>
  annotations?: Record<string, unknown>
  searchHint?: string
  alwaysLoad?: boolean
}

/** In-process MCP server config with its server instance attached. */
export type McpSdkServerConfigWithInstance = McpSdkServerConfig & {
  instance: Server
}

// ---------------------------------------------------------------------------
// Hooks and permissions
// ---------------------------------------------------------------------------

/** Callback invoked for a hook event. */
export type HookCallback = (
  input: HookInput,
  toolUseID: string | null,
  options: { signal: AbortSignal },
) => Promise<HookJSONOutput>

/** Matcher + callbacks registered for one hook event. */
export type HookCallbackMatcher = {
  matcher?: string
  hooks: HookCallback[]
}

/**
 * Callback the CLI uses to ask the SDK consumer for permission.
 * Resolves with the permission decision.
 */
export type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { signal: AbortSignal; suggestions?: PermissionUpdate[] },
) => Promise<PermissionResult>

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** Options accepted by `query()`. */
export type Options = {
  /** Working directory for the session. */
  cwd?: string
  /** Cancels the query and all running tools. */
  abortController?: AbortController
  /** Extra directories the session may access. */
  additionalDirectories?: string[]
  /** Tools allowed without asking. */
  allowedTools?: string[]
  /** Tools always denied. */
  disallowedTools?: string[]
  /** Tool set to expose: explicit names or the claude_code preset. */
  tools?: string[] | { type: 'preset'; preset: 'claude_code' }
  /** MCP servers to connect. */
  mcpServers?: Record<string, unknown>
  /** Initial permission mode. */
  permissionMode?: PermissionMode
  /** Permission callback; replaces the interactive prompt. */
  canUseTool?: CanUseTool
  /** Hook callbacks by event. */
  hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>
  /** Model to use. */
  model?: string
  /** Model to fall back to when the primary is unavailable. */
  fallbackModel?: string
  /** Maximum number of agentic turns. */
  maxTurns?: number
  /** Maximum cost in USD before stopping. */
  maxBudgetUsd?: number
  /** System prompt override, or the preset with an optional append. */
  systemPrompt?:
    | string
    | { type: 'preset'; preset: 'claude_code'; append?: string }
  /** Extra text appended to the system prompt. */
  appendSystemPrompt?: string
  /** Settings sources to load (user/project/local). */
  settingSources?: SettingSource[]
  /** Emit partial assistant messages while streaming. */
  includePartialMessages?: boolean
  /** Fork the session instead of continuing it. */
  forkSession?: boolean
  /** Resume a session by id. */
  resume?: string
  /** Continue the most recent session. */
  continue?: boolean
  /** Agent definitions available to the Agent tool. */
  agents?: Record<string, AgentDefinition>
  /** Plugins to load. */
  plugins?: SdkPluginConfig[]
  /** Beta features to request. */
  betas?: SdkBeta[]
  /** Thinking configuration. */
  thinking?: ThinkingConfig
  /** Reasoning effort for effort-capable models. */
  effort?: EffortLevel
  /** Only use configured MCP servers (no discovery). */
  strictMcpConfig?: boolean
  /** Environment variables for the underlying process. */
  env?: Record<string, string>
  /** Receives the CLI's stderr output. */
  stderr?: (data: string) => void
}

/** Internal-only options (superset of the public ones). */
export type InternalOptions = Options & {
  /** Entrypoint tag for analytics. */
  entrypoint?: string
  /** Extra CLI flags forwarded verbatim. */
  extraArgs?: Record<string, string | null>
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/**
 * Handle to a running query. Async-iterate it to receive SDK messages, and
 * call its methods to steer the session.
 */
export interface Query extends AsyncGenerator<SDKMessage, void> {
  /** Stop the current turn (tool calls are interrupted). */
  interrupt(): Promise<void>
  /** Change the permission mode mid-session. */
  setPermissionMode(mode: PermissionMode): Promise<void>
  /** Change the model mid-session (undefined = default). */
  setModel(model?: string): Promise<void>
  /** Set the thinking token budget (null = disable). */
  setMaxThinkingTokens(maxThinkingTokens: number | null): Promise<void>
  /** Slash commands available in this session. */
  supportedCommands(): Promise<SlashCommand[]>
  /** Models available to this account. */
  supportedModels(): Promise<ModelInfo[]>
  /** Connection status of every MCP server. */
  mcpServerStatus(): Promise<McpServerStatus[]>
  /** Add/remove MCP servers at runtime. */
  setMcpServers(
    servers: Record<string, unknown>,
  ): Promise<McpSetServersResult>
  /** Account/subscription information. */
  accountInfo(): Promise<AccountInfo>
  /** Rewind tracked files to the state at a user message. */
  rewindFiles(
    userMessageId: string,
    options?: { dryRun?: boolean },
  ): Promise<RewindFilesResult>
}

/** Internal query handle (same surface, internal callers only). */
export interface InternalQuery extends Query {}

// ---------------------------------------------------------------------------
// V2 sessions
// ---------------------------------------------------------------------------

/** Options for `unstable_v2_createSession` / `unstable_v2_resumeSession`. */
export type SDKSessionOptions = {
  model?: string
  permissionMode?: PermissionMode
  cwd?: string
  systemPrompt?: string
  allowedTools?: string[]
  mcpServers?: Record<string, unknown>
}

/** A persistent multi-turn session. */
export interface SDKSession {
  /** Session id. */
  readonly id: string
  /** Queue a user message. */
  send(message: string | SDKUserMessage): Promise<void>
  /** Stream the session's messages. */
  stream(): AsyncGenerator<SDKMessage, void>
  /** Close the session and its underlying process. */
  close(): Promise<void>
}

/** A message returned when reading a stored session. */
export type SessionMessage = SDKMessage

// ---------------------------------------------------------------------------
// Session management options
// ---------------------------------------------------------------------------

/** Options for `listSessions()`. */
export type ListSessionsOptions = {
  /** Project directory; omit to list across all projects. */
  dir?: string
  /** Page size. */
  limit?: number
  /** Page offset. */
  offset?: number
}

/** Options for `getSessionInfo()`. */
export type GetSessionInfoOptions = {
  /** Project directory; omit to search all project directories. */
  dir?: string
}

/** Options for `getSessionMessages()`. */
export type GetSessionMessagesOptions = GetSessionInfoOptions & {
  limit?: number
  offset?: number
  /** Also return system messages. */
  includeSystemMessages?: boolean
}

/** Options for session mutations (rename/tag). */
export type SessionMutationOptions = GetSessionInfoOptions

/** Options for `forkSession()`. */
export type ForkSessionOptions = GetSessionInfoOptions & {
  /** Branch only up to (and including) this message id. */
  upToMessageId?: string
  /** Title for the forked session. */
  title?: string
}

/** Result of `forkSession()`. */
export type ForkSessionResult = {
  /** UUID of the new forked session. */
  sessionId: string
}
