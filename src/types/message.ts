/**
 * Core message types exchanged between the query loop, the UI and the SDK.
 */
import type { APIError } from '@anthropic-ai/sdk'
import type {
  BetaContentBlock,
  BetaMessage,
  BetaRawMessageStreamEvent,
  BetaToolUseBlock,
  BetaUsage,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type {
  ContentBlockParam,
} from '@anthropic-ai/sdk/resources/messages.mjs'
import type { UUID } from 'crypto'
import type {
  BranchAction,
  CommitKind,
  PrAction,
} from '../tools/shared/gitOperationTracking.js'
import type { Attachment } from '../utils/attachments.js'
import type { HookProgress } from './hooks.js'
import type { PermissionMode } from './permissions.js'
import type { ToolProgressData } from './tools.js'

// ---------------------------------------------------------------------------
// Base messages
// ---------------------------------------------------------------------------

/** A user message (typed input, tool results, meta messages, ...). */
export type UserMessage = {
  type: 'user'
  message: {
    role: 'user'
    content: string | ContentBlockParam[]
  }
  /** Hidden from the transcript (system-generated). */
  isMeta?: boolean
  /** Only rendered in transcript mode. */
  isVisibleInTranscriptOnly?: boolean
  /** Synthetic message not persisted to the transcript. */
  isVirtual?: boolean
  /** This user message carries a compaction summary. */
  isCompactSummary?: boolean
  /** Metadata about a partial-compaction summary. */
  summarizeMetadata?: {
    messagesSummarized: number
    userContext?: string
    direction?: PartialCompactDirection
  }
  uuid: UUID
  timestamp: string
  /** Structured tool output, matching the tool's own Output type. */
  toolUseResult?: unknown
  /** MCP protocol metadata forwarded to SDK consumers (never sent to model). */
  mcpMeta?: {
    _meta?: Record<string, unknown>
    structuredContent?: Record<string, unknown>
  }
  imagePasteIds?: number[]
  /** UUID of the assistant message containing the matching tool_use. */
  sourceToolAssistantUUID?: UUID
  /** For tool_result messages: the tool_use id this result belongs to. */
  sourceToolUseID?: string
  /** Permission mode when the message was sent (for rewind restoration). */
  permissionMode?: PermissionMode
  /** Plan content carried by a plan-mode exit message. */
  planContent?: string
  /** Provenance of this message. undefined = human (keyboard). */
  origin?: MessageOrigin
}

/** An assistant message from the model (possibly a synthetic error message). */
export type AssistantMessage = {
  type: 'assistant'
  message: {
    id: string
    role: 'assistant'
    model: string
    content: BetaContentBlock[]
    stop_reason: BetaMessage['stop_reason']
    stop_sequence: string | null
    type: 'message'
    usage: BetaUsage
    container?: unknown
    context_management?: unknown
  }
  uuid: UUID
  timestamp: string
  requestId: string | undefined
  isMeta?: boolean
  isVirtual?: boolean
  /** Marks messages synthesized from API errors. */
  isApiErrorMessage?: boolean
  /** Machine-readable API error kind, e.g. 'max_output_tokens'. */
  apiError?: string
  error?: string
  errorDetails?: string
  advisorModel?: string
  /** Internal research metadata attached to streamed messages. */
  research?: unknown
}

/** The API-level error kind on an assistant message. */
export type AssistantMessageError = AssistantMessage['error']

/** Where a message came from. */
export type MessageOrigin =
  | { kind: 'human' }
  | { kind: 'task-notification' }
  | { kind: 'coordinator' }
  | { kind: 'channel'; server: string }

/** Progress update emitted by a running tool. */
export type ProgressMessage<P = ToolProgressData | HookProgress> = {
  type: 'progress'
  data: P
  toolUseID: string
  parentToolUseID: string
  uuid: UUID
  timestamp: string
}

/** An attachment (file contents, reminders, hook output, ...) in the transcript. */
export type AttachmentMessage<T = Attachment> = {
  type: 'attachment'
  attachment: T
  uuid: UUID
  timestamp: string
}

/** Severity of a system message. */
export type SystemMessageLevel = 'info' | 'warning' | 'error' | 'suggestion'

type SystemMessageBase = {
  type: 'system'
  timestamp: string
  uuid: UUID
  isMeta?: boolean
  level?: SystemMessageLevel
  toolUseID?: string
  preventContinuation?: boolean
  /** Human-readable text, when the system message has one. */
  content?: string
}

/** Plain informational system text. */
export type SystemInformationalMessage = SystemMessageBase & {
  subtype: 'informational'
  content: string
  level: SystemMessageLevel
}

/** A locally-executed slash command's input, echoed into the transcript. */
export type SystemLocalCommandMessage = SystemMessageBase & {
  subtype: 'local_command'
  content: string
  level: 'info'
}

/** An API error surfaced as a system message. */
export type SystemAPIErrorMessage = SystemMessageBase & {
  subtype: 'api_error'
  level: 'error'
  cause?: Error
  error: APIError
  retryInMs: number
  retryAttempt: number
  maxRetries: number
}

/** Metadata about a compaction boundary. */
export type CompactMetadata = {
  trigger: 'manual' | 'auto'
  preTokens: number
  /** Messages before/after the boundary that were preserved verbatim. */
  preservedSegment?: {
    headUuid: UUID
    anchorUuid: UUID
    tailUuid: UUID
  }
  userContext?: string
  messagesSummarized?: number
  /** Tool names discovered (loaded) before compaction. */
  preCompactDiscoveredTools?: string[]
}

/** Marker inserted when the conversation is compacted. */
export type SystemCompactBoundaryMessage = SystemMessageBase & {
  subtype: 'compact_boundary'
  content: string
  level: 'info'
  compactMetadata: CompactMetadata
  logicalParentUuid?: UUID | null
}

/** Snapshot of session files (plan, todos) for remote sessions. */
export type SystemFileSnapshotMessage = SystemMessageBase & {
  subtype: 'file_snapshot'
  content: string
  level: 'info'
  snapshotFiles: Array<{
    key: string
    path: string
    content: string
  }>
}

/** Marker inserted when older messages are snipped from the model view. */
export type SystemSnipBoundaryMessage = SystemMessageBase & {
  subtype: 'snip_boundary'
  content: string
  level: 'info'
  snipMetadata?: {
    /** UUIDs of messages removed from the model-facing view. */
    snippedMessageUuids?: UUID[]
    /** Approximate tokens saved by the snip. */
    tokensSaved?: number
  }
}

/** Marker inserted when context is microcompacted. */
export type SystemMicrocompactBoundaryMessage = SystemMessageBase & {
  subtype: 'microcompact_boundary'
  content: string
  level: 'info'
  microcompactMetadata: {
    trigger: 'auto'
    preTokens: number
    tokensSaved: number
    compactedToolIds: string[]
    clearedAttachmentUUIDs: string[]
  }
}

/** Summary of the stop hooks that ran at the end of a turn. */
export type SystemStopHookSummaryMessage = SystemMessageBase & {
  subtype: 'stop_hook_summary'
  hookCount: number
  hookInfos: StopHookInfo[]
  hookErrors: string[]
  preventedContinuation: boolean
  stopReason: string | undefined
  hasOutput: boolean
  level: SystemMessageLevel
  hookLabel?: string
  totalDurationMs?: number
}

/** Duration and token-budget info for a turn. */
export type SystemTurnDurationMessage = SystemMessageBase & {
  subtype: 'turn_duration'
  durationMs: number
  budgetTokens?: number
  budgetLimit?: number
  budgetNudges?: number
  messageCount?: number
}

/** Thinking placeholder; intentionally not rendered. */
export type SystemThinkingMessage = SystemMessageBase & {
  subtype: 'thinking'
  content?: string
}

/** A summary produced while the user was away. */
export type SystemAwaySummaryMessage = SystemMessageBase & {
  subtype: 'away_summary'
  content: string
}

/** Notification that memory files were written. */
export type SystemMemorySavedMessage = SystemMessageBase & {
  subtype: 'memory_saved'
  writtenPaths: string[]
  /** Verb shown in the summary, e.g. 'Saved' or 'Updated'. */
  verb?: string
}

/** Notification that background agents were stopped by the user. */
export type SystemAgentsKilledMessage = SystemMessageBase & {
  subtype: 'agents_killed'
}

/** Per-turn API metrics (ant-only diagnostics). */
export type SystemApiMetricsMessage = SystemMessageBase & {
  subtype: 'api_metrics'
  ttftMs: number
  otps: number
  isP50?: boolean
  hookDurationMs?: number
  turnDurationMs?: number
  toolDurationMs?: number
  classifierDurationMs?: number
  toolCount?: number
  hookCount?: number
  classifierCount?: number
  configWriteCount?: number
}

/** Remote-control bridge status. */
export type SystemBridgeStatusMessage = SystemMessageBase & {
  subtype: 'bridge_status'
  content: string
  url: string
  upgradeNudge?: string
}

/** A scheduled task fired. */
export type SystemScheduledTaskFireMessage = SystemMessageBase & {
  subtype: 'scheduled_task_fire'
  content: string
}

/** Permission commands were auto-allowed and the request retried. */
export type SystemPermissionRetryMessage = SystemMessageBase & {
  subtype: 'permission_retry'
  content: string
  commands: string[]
  level: 'info'
}

/** Any system message. */
export type SystemMessage =
  | SystemInformationalMessage
  | SystemLocalCommandMessage
  | SystemAPIErrorMessage
  | SystemCompactBoundaryMessage
  | SystemMicrocompactBoundaryMessage
  | SystemStopHookSummaryMessage
  | SystemTurnDurationMessage
  | SystemThinkingMessage
  | SystemAwaySummaryMessage
  | SystemMemorySavedMessage
  | SystemAgentsKilledMessage
  | SystemApiMetricsMessage
  | SystemBridgeStatusMessage
  | SystemScheduledTaskFireMessage
  | SystemPermissionRetryMessage
  | SystemFileSnapshotMessage
  | SystemSnipBoundaryMessage

// ---------------------------------------------------------------------------
// Stream control events
// ---------------------------------------------------------------------------

/** AI-SDK style stream parts forwarded by the AI provider layer. */
export type AiStreamPart =
  | { type: 'text-start'; id?: string }
  | { type: 'text-delta'; id?: string; text: string }

/** Raw streaming event forwarded from the API. */
export type StreamEvent = {
  type: 'stream_event'
  event: BetaRawMessageStreamEvent | AiStreamPart
  /** Time to first token, when known. */
  ttftMs?: number
}

/** Emitted when a new API request starts. */
export type RequestStartEvent = {
  type: 'stream_request_start'
}

/** Control signal removing a previously emitted message. */
export type TombstoneMessage = {
  type: 'tombstone'
  message: Message
}

/** Human-readable summary of a batch of tool uses (SDK only). */
export type ToolUseSummaryMessage = {
  type: 'tool_use_summary'
  summary: string
  precedingToolUseIds: string[]
  uuid: UUID
  timestamp: string
}

/** Info about one stop hook for the summary message. */
export type StopHookInfo = {
  command: string
  promptText?: string
  durationMs?: number
}

/** Direction of a partial compaction. */
export type PartialCompactDirection = 'from' | 'up_to'

/** Message produced by hook execution. */
export type HookResultMessage = AttachmentMessage | ProgressMessage<HookProgress>

/** Any message in the conversation. */
export type Message =
  | UserMessage
  | AssistantMessage
  | ProgressMessage
  | AttachmentMessage
  | SystemMessage

// ---------------------------------------------------------------------------
// Normalized messages
// ---------------------------------------------------------------------------

/** User message whose content is always an array of blocks. */
export type NormalizedUserMessage = UserMessage & {
  message: UserMessage['message'] & { content: ContentBlockParam[] }
}

/** Assistant message split to one content block per message. */
export type NormalizedAssistantMessage<T = BetaContentBlock> = AssistantMessage & {
  message: AssistantMessage['message'] & { content: T[] }
}

/** Any normalized message. */
export type NormalizedMessage =
  | NormalizedUserMessage
  | NormalizedAssistantMessage
  | AttachmentMessage
  | ProgressMessage
  | SystemMessage

// ---------------------------------------------------------------------------
// Renderable / grouped messages
// ---------------------------------------------------------------------------

/** A message that can be collapsed into a read/search group. */
export type CollapsibleMessage =
  | NormalizedAssistantMessage
  | NormalizedUserMessage
  | GroupedToolUseMessage

/** Several tool uses of the same tool grouped into one row. */
export type GroupedToolUseMessage = {
  type: 'grouped_tool_use'
  toolName: string
  messages: NormalizedAssistantMessage<BetaToolUseBlock>[]
  results: NormalizedUserMessage[]
  displayMessage: NormalizedAssistantMessage<BetaToolUseBlock>
  uuid: string
  timestamp: string
  messageId: string
}

/** Consecutive read/search operations collapsed into one summary row. */
export type CollapsedReadSearchGroup = {
  type: 'collapsed_read_search'
  searchCount: number
  readCount: number
  listCount: number
  replCount: number
  memorySearchCount: number
  memoryReadCount: number
  memoryWriteCount: number
  readFilePaths: string[]
  searchArgs: string[]
  latestDisplayHint: string | undefined
  messages: CollapsibleMessage[]
  displayMessage: CollapsibleMessage
  uuid: UUID
  timestamp: string
  teamMemorySearchCount?: number
  teamMemoryReadCount?: number
  teamMemoryWriteCount?: number
  mcpCallCount?: number
  mcpServerNames?: string[]
  bashCount?: number
  gitOpBashCount?: number
  commits?: { sha: string; kind: CommitKind }[]
  pushes?: { branch: string }[]
  branches?: { ref: string; action: BranchAction }[]
  prs?: { number: number; url?: string; action: PrAction }[]
  hookTotalMs?: number
  hookCount?: number
  hookInfos?: StopHookInfo[]
  relevantMemories?: { path: string; content: string; mtimeMs: number }[]
}

/** Any message the UI can render. */
export type RenderableMessage =
  | NormalizedMessage
  | GroupedToolUseMessage
  | CollapsedReadSearchGroup
