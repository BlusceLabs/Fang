import { z } from 'zod/v4'
import { getOriginalCwd, getSessionProjectDir } from '../../bootstrap/state.js'
import {
  readSession,
  searchSessions,
  type SessionReadMessage,
  type SessionSearchOutput,
} from '../../services/sessionSearch/index.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { getProjectDir, getProjectsDir } from '../../utils/sessionStorage.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { matchingRuleForInput } from '../../utils/permissions/filesystem.js'
import type { PermissionDecision } from '../../utils/permissions/PermissionResult.js'
import { SESSION_SEARCH_TOOL_NAME } from './constants.js'
import { SESSION_SEARCH_PROMPT } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    action: z
      .enum(['search', 'read'])
      .optional()
      .describe('"search" (default) to find/list sessions, "read" to read one session'),
    query: z
      .string()
      .optional()
      .describe(
        'Search text: words, "exact phrase", prefix*, AND/OR/NOT or -word. Omit to list sessions',
      ),
    session_id: z
      .string()
      .optional()
      .describe('Session to read (required for action "read") or restrict search to'),
    message_id: z
      .string()
      .optional()
      .describe('Message UUID anchor from a search match or older/newer cursor'),
    direction: z
      .enum(['around', 'before', 'after'])
      .optional()
      .describe('Which messages to read relative to message_id (default "around")'),
    scope: z
      .enum(['project', 'all'])
      .optional()
      .describe('Search scope: "project" (default) or "all" projects'),
    directory: z
      .string()
      .optional()
      .describe('Only include sessions from this project directory or below it'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe(
        'Max sessions (search default 5, max 20; list default 20, max 100) or messages (read default 7, max 50)',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('When listing sessions without query, skip this many'),
    full: z
      .boolean()
      .optional()
      .describe('When reading, include full tool calls/outputs and meta messages'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const summarySchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  directory: z.string(),
  created: z.string(),
  updated: z.string(),
})

const matchSchema = z.object({
  messageId: z.string().optional(),
  type: z.enum(['title', 'user', 'assistant']),
  timestamp: z.string(),
  snippet: z.string(),
})

const resultSchema = summarySchema.extend({
  matches: z.array(matchSchema),
  score: z.number(),
})

const toolCallDetailSchema = z.object({
  name: z.string(),
  input: z.string(),
  output: z.string().optional(),
  error: z.string().optional(),
})

const readMessageSchema = z.object({
  messageId: z.string(),
  type: z.enum(['user', 'assistant']),
  timestamp: z.string(),
  text: z.string().optional(),
  calls: z
    .array(z.union([z.string(), toolCallDetailSchema]))
    .optional(),
})

const outputSchema = lazySchema(() =>
  z.object({
    action: z.enum(['search', 'read']),
    results: z.array(resultSchema).optional(),
    sessions: z.array(summarySchema).optional(),
    next: z.number().optional(),
    session: summarySchema.optional(),
    older: z.string().optional(),
    newer: z.string().optional(),
    messages: z.array(readMessageSchema).optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

function formatSearchOutput(data: Output): string {
  if (data.results) {
    if (data.results.length === 0) return 'No matching sessions found.'
    const lines = [`Found ${data.results.length} session(s):`]
    for (const [index, result] of data.results.entries()) {
      lines.push(
        '',
        `${index + 1}. sessionId ${result.sessionId} - ${result.title}`,
        `   directory: ${result.directory || '(unknown)'} | updated: ${result.updated} | score: ${result.score}`,
      )
      for (const match of result.matches) {
        const location = match.messageId
          ? `messageId ${match.messageId}`
          : 'title'
        lines.push(
          `   - [${match.type} ${match.timestamp}${location === 'title' ? '' : ` ${location}`}] ${match.snippet}`,
        )
      }
    }
    return lines.join('\n')
  }
  if (data.sessions) {
    if (data.sessions.length === 0) return 'No sessions found.'
    const lines = [`Sessions (${data.sessions.length}):`]
    for (const session of data.sessions) {
      lines.push(
        `- sessionId ${session.sessionId} | ${session.title} | directory: ${session.directory || '(unknown)'} | updated: ${session.updated}`,
      )
    }
    if (data.next !== undefined) {
      lines.push(`More sessions available with offset: ${data.next}`)
    }
    return lines.join('\n')
  }
  return 'No results.'
}

function formatReadOutput(data: Output): string {
  if (!data.session) return 'Session not found.'
  const lines = [
    `Session ${data.session.sessionId}: ${data.session.title}`,
    `directory: ${data.session.directory || '(unknown)'} | updated: ${data.session.updated}`,
  ]
  if (data.older) lines.push(`older cursor: ${data.older}`)
  if (data.newer) lines.push(`newer cursor: ${data.newer}`)
  if (data.messages && data.messages.length > 0) {
    lines.push('', 'Messages:')
    for (const message of data.messages) {
      lines.push(
        `[${message.timestamp}] ${message.type} (messageId ${message.messageId})`,
      )
      if (message.text) lines.push(message.text)
      if (message.calls && message.calls.length > 0) {
        for (const call of message.calls) {
          if (typeof call === 'string') {
            lines.push(`  call: ${call}`)
          } else {
            lines.push(`  call: ${call.name}(${call.input})`)
            if (call.error) lines.push(`    error: ${call.error}`)
            else if (call.output) lines.push(`    output: ${call.output}`)
          }
        }
      }
    }
  } else {
    lines.push('', 'No messages in this page.')
  }
  return lines.join('\n')
}

export const SessionSearchTool = buildTool({
  name: SESSION_SEARCH_TOOL_NAME,
  searchHint: 'search or read past Fang sessions and transcripts',
  maxResultSizeChars: 100_000,
  strict: true,
  shouldDefer: true,
  async description() {
    return "Search or read Fang's past sessions"
  },
  async prompt() {
    return SESSION_SEARCH_PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.action === 'read'
      ? `read session ${input.session_id ?? ''}`
      : `session search: ${input.query ?? '(list)'}`
  },
  renderToolUseMessage(input) {
    if (input?.action === 'read') {
      return `Reading session ${input.session_id ?? ''}`
    }
    if (input?.query) return `Searching sessions for "${input.query}"`
    return 'Listing past sessions'
  },
  getActivityDescription(input) {
    if (input?.action === 'read') return 'Reading past session'
    if (input?.query) return `Searching sessions for "${input.query}"`
    return 'Listing past sessions'
  },
  async validateInput(input) {
    if (input.action === 'read' && !input.session_id?.trim()) {
      return {
        result: false,
        message: 'session_id is required when action is "read"',
        errorCode: 1,
      }
    }
    if (input.message_id && input.action !== 'read') {
      return {
        result: false,
        message: 'message_id is only valid with action "read"',
        errorCode: 2,
      }
    }
    return { result: true }
  },
  async checkPermissions(input, context): Promise<PermissionDecision> {
    const appState = context.getAppState()
    const paths: string[] = []
    if (input.action === 'read' || input.session_id) {
      paths.push(getProjectsDir())
    } else if (input.scope === 'all') {
      paths.push(getProjectsDir())
    } else {
      paths.push(
        getSessionProjectDir() ?? getProjectDir(getOriginalCwd()),
        getProjectsDir(),
      )
    }
    for (const path of paths) {
      const denyRule = matchingRuleForInput(
        path,
        appState.toolPermissionContext,
        'read',
        'deny',
      )
      if (denyRule !== null) {
        return {
          behavior: 'deny',
          message: `Permission to read sessions at ${path} has been denied.`,
          decisionReason: {
            type: 'rule',
            rule: denyRule,
          },
        }
      }
    }
    return {
      behavior: 'allow',
      updatedInput: input,
      decisionReason: {
        type: 'other',
        reason: 'SessionSearch only reads local session transcript files',
      },
    }
  },
  async call(input, context) {
    const action = input.action ?? 'search'
    if (action === 'read') {
      const output = await readSession({
        sessionId: input.session_id ?? '',
        ...(input.message_id !== undefined
          ? { messageId: input.message_id }
          : {}),
        ...(input.direction !== undefined ? { direction: input.direction } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.full !== undefined ? { full: input.full } : {}),
        signal: context.abortController.signal,
      })
      const messages: SessionReadMessage[] = output.messages
      return {
        data: {
          action: 'read',
          session: output.session,
          ...(output.older !== undefined ? { older: output.older } : {}),
          ...(output.newer !== undefined ? { newer: output.newer } : {}),
          messages,
        },
      }
    }
    const output: SessionSearchOutput = await searchSessions({
      ...(input.query !== undefined ? { query: input.query } : {}),
      ...(input.session_id !== undefined
        ? { sessionId: input.session_id }
        : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.directory !== undefined ? { directory: input.directory } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.offset !== undefined ? { offset: input.offset } : {}),
      signal: context.abortController.signal,
    })
    return {
      data: {
        action: 'search',
        ...(output.results !== undefined ? { results: output.results } : {}),
        ...(output.sessions !== undefined
          ? { sessions: output.sessions }
          : {}),
        ...(output.next !== undefined ? { next: output.next } : {}),
      },
    }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content:
        data.action === 'read'
          ? formatReadOutput(data)
          : formatSearchOutput(data),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
