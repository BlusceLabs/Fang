/**
 * Per-tool debug session.
 *
 * Records a tool's calls to an in-memory log when a tool-specific env var
 * (e.g. `WEB_TOOLS_DEBUG=true`) is set, and flushes them to one JSON file
 * under `<Fang home>/logs` on save. Inactive sessions are a no-op, so a tool
 * can keep its debug calls inline.
 *
 * Adapted from NousResearch/hermes-agent (tools/debug_helpers.py).
 */

import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { getFangConfigHomeDir } from '../utils/envUtils.js'
import { isEnvTruthy } from '../utils/envUtils.js'
import { logForDebugging } from '../utils/debug.js'

export type DebugCall = {
  timestamp: string
  toolName: string
  [key: string]: unknown
}

export type DebugLog = {
  session_id: string
  start_time: string
  end_time: string
  debug_enabled: true
  total_calls: number
  tool_calls: DebugCall[]
}

export class DebugSession {
  readonly toolName: string
  readonly enabled: boolean
  readonly sessionId: string
  private readonly logDir: string
  private readonly startTime: string
  private calls: DebugCall[] = []

  constructor(
    toolName: string,
    options: {
      /** The tool-specific env var, e.g. WEB_TOOLS_DEBUG. */
      envVar: string
      /** Override for checks; defaults to `<Fang home>/logs`. */
      logDir?: string
      /** Force the session on or off regardless of the env var. */
      enabled?: boolean
    },
  ) {
    this.toolName = toolName
    this.enabled = options.enabled ?? isEnvTruthy(process.env[options.envVar])
    this.sessionId = this.enabled ? randomUUID() : ''
    this.logDir = options.logDir ?? join(getFangConfigHomeDir(), 'logs')
    this.startTime = this.enabled ? new Date().toISOString() : ''
    if (this.enabled) {
      mkdirSync(this.logDir, { recursive: true })
      logForDebugging(`${toolName} debug mode enabled - Session ID: ${this.sessionId}`)
    }
  }

  get active(): boolean {
    return this.enabled
  }

  /** Append one call entry; a no-op when inactive. */
  logCall(callName: string, callData: Record<string, unknown> = {}): void {
    if (!this.enabled) return
    this.calls.push({
      timestamp: new Date().toISOString(),
      toolName: callName,
      ...callData,
    })
  }

  /** Flush the log to a JSON file; returns its path, or undefined when inactive or on failure. */
  save(): string | undefined {
    if (!this.enabled) return undefined
    try {
      mkdirSync(this.logDir, { recursive: true })
      const filepath = join(this.logDir, `${this.toolName}_debug_${this.sessionId}.json`)
      const payload: DebugLog = {
        session_id: this.sessionId,
        start_time: this.startTime,
        end_time: new Date().toISOString(),
        debug_enabled: true,
        total_calls: this.calls.length,
        tool_calls: this.calls,
      }
      writeFileSync(filepath, JSON.stringify(payload, null, 2), 'utf8')
      logForDebugging(`${this.toolName} debug log saved: ${filepath}`)
      return filepath
    } catch (error) {
      logForDebugging(
        `Error saving ${this.toolName} debug log: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }
}
