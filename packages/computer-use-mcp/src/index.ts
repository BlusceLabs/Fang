/**
 * Local build of `@ant/computer-use-mcp`.
 *
 * Exposes the type surface plus the handful of runtime helpers the CLI
 * imports: `API_RESIZE_PARAMS` / `targetImageSize`, `buildComputerUseTools`,
 * `createComputerUseMcpServer`, `bindSessionContext`, `DEFAULT_GRANT_FLAGS`.
 *
 * The native/host-dependent behavior is intentionally stubbed: dispatch
 * throws a descriptive error instead of driving the machine. Everything that
 * is pure (sizing math, tool definitions, server construction) is functional.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'

import type {
  ComputerUseCapabilities,
  ComputerUseHostAdapter,
  ComputerUseSessionContext,
  ComputerUseToolDef,
  CoordinateMode,
  CuCallToolResult,
} from './types.js'

export * from './types.js'
export { getSentinelCategory, type SentinelCategory } from './sentinelApps.js'

// ── Image sizing ───────────────────────────────────────────────────────────

/**
 * Target image constraints for the API. Long edge is capped and total pixel
 * count is capped so the server-side transcoder early-returns.
 */
export interface ApiResizeParams {
  maxLongEdge: number
  maxPixels: number
}

export const API_RESIZE_PARAMS: ApiResizeParams = {
  maxLongEdge: 1568,
  maxPixels: 1_150_000,
}

/**
 * Scale `width` × `height` down to fit `params`, preserving aspect ratio.
 * Never upscales; always returns at least 1×1.
 */
export function targetImageSize(
  width: number,
  height: number,
  params: ApiResizeParams = API_RESIZE_PARAMS,
): [number, number] {
  if (width <= 0 || height <= 0) return [1, 1]
  const longEdge = Math.max(width, height)
  let scale = Math.min(1, params.maxLongEdge / longEdge)
  const pixels = width * height * scale * scale
  if (pixels > params.maxPixels) {
    scale *= Math.sqrt(params.maxPixels / pixels)
  }
  return [
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  ]
}

// ── Tool definitions ──────────────────────────────────────────────────────

const COORD_SCHEMA = {
  type: 'array',
  items: { type: 'number' },
  minItems: 2,
  maxItems: 2,
  description: 'Screen coordinate [x, y].',
} as const

function coordinateTool(
  name: string,
  description: string,
  extraProps: Record<string, unknown> = {},
  required: string[] = ['coordinate'],
): ComputerUseToolDef {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: { coordinate: COORD_SCHEMA, ...extraProps },
      required,
    },
  }
}

/**
 * Build the `mcp__computer-use__*` tool list for the given capabilities.
 * `installedAppNames` (when provided) is folded into `request_access`'s
 * description as hints only.
 */
export function buildComputerUseTools(
  capabilities: ComputerUseCapabilities,
  coordinateMode: CoordinateMode,
  installedAppNames?: string[],
): ComputerUseToolDef[] {
  const coordNote = `Coordinates are in ${coordinateMode}.`
  const appHint =
    installedAppNames && installedAppNames.length > 0
      ? ` Available applications: ${installedAppNames.join(', ')}.`
      : ''

  return [
    {
      name: 'screenshot',
      description: `Capture the screen${capabilities.screenshotFiltering === 'native' ? ' (other apps only)' : ''}. ${coordNote}`,
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'zoom',
      description: `Capture a screen region at higher resolution. ${coordNote}`,
      inputSchema: {
        type: 'object',
        properties: {
          region: {
            type: 'array',
            items: { type: 'number' },
            minItems: 4,
            maxItems: 4,
            description: 'Region [x, y, w, h].',
          },
        },
        required: ['region'],
      },
    },
    {
      name: 'request_access',
      description:
        `Request access to applications and system capabilities for this session.${appHint}`,
      inputSchema: {
        type: 'object',
        properties: {
          apps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                bundle_id: { type: 'string' },
                display_name: { type: 'string' },
              },
            },
          },
        },
      },
    },
    {
      name: 'list_granted_applications',
      description: 'List applications currently granted for this session.',
      inputSchema: { type: 'object', properties: {} },
    },
    coordinateTool('left_click', `Left click at a coordinate. ${coordNote}`),
    coordinateTool('right_click', `Right click at a coordinate. ${coordNote}`),
    coordinateTool('middle_click', `Middle click at a coordinate. ${coordNote}`),
    coordinateTool('double_click', `Double left click. ${coordNote}`),
    coordinateTool('triple_click', `Triple left click. ${coordNote}`),
    coordinateTool('mouse_move', `Move the cursor. ${coordNote}`),
    coordinateTool(
      'left_click_drag',
      `Press, drag to coordinate, release. ${coordNote}`,
      { start_coordinate: COORD_SCHEMA },
    ),
    {
      name: 'left_mouse_down',
      description: 'Press and hold the left mouse button.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'left_mouse_up',
      description: 'Release the left mouse button.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'cursor_position',
      description: 'Get the current cursor position.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'type',
      description: 'Type text into the focused application.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
    },
    {
      name: 'key',
      description: 'Press a key or key combination, e.g. "ctrl+shift+a".',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          repeat: { type: 'number' },
        },
        required: ['text'],
      },
    },
    {
      name: 'hold_key',
      description: 'Hold keys for a duration.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          duration: { type: 'number' },
        },
        required: ['text', 'duration'],
      },
    },
    coordinateTool(
      'scroll',
      `Scroll at a coordinate. ${coordNote}`,
      {
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number' },
      },
      ['coordinate', 'direction'],
    ),
    {
      name: 'open_application',
      description: 'Open an application by bundle id.',
      inputSchema: {
        type: 'object',
        properties: { bundle_id: { type: 'string' } },
        required: ['bundle_id'],
      },
    },
    {
      name: 'read_clipboard',
      description: 'Read the clipboard.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'write_clipboard',
      description: 'Write to the clipboard.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
    },
    {
      name: 'switch_display',
      description: 'Pin computer use to a display, or "auto".',
      inputSchema: {
        type: 'object',
        properties: { display: { type: 'string' } },
        required: ['display'],
      },
    },
    {
      name: 'wait',
      description: 'Wait for a number of seconds.',
      inputSchema: {
        type: 'object',
        properties: { duration: { type: 'number' } },
        required: ['duration'],
      },
    },
  ]
}

// ── MCP server ────────────────────────────────────────────────────────────

/**
 * Construct the in-process MCP server. ListTools is left to the caller (the
 * CLI replaces it); CallTool is stubbed because real dispatch goes through
 * `bindSessionContext` via the wrapper's `.call()` override.
 */
export function createComputerUseMcpServer(
  adapter: ComputerUseHostAdapter,
  coordinateMode: CoordinateMode,
): Server {
  void coordinateMode
  const server = new Server(
    { name: adapter.serverName, version: '0.0.0-local' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(CallToolRequestSchema, async () => {
    throw new Error(
      '[computer-use-mcp] CallTool is handled by the host wrapper, not the in-process server.',
    )
  })
  return server
}

// Shut up unused-import lint for the type-only Tool import in older configs.
export type { Tool }

// ── Session binding ──────────────────────────────────────────────────────

/**
 * Bind a session context to a dispatcher. The real package implements the
 * full tool-call pipeline (permission merge, lock gate, screenshot stash).
 * The local build returns a dispatcher that fails loudly for every tool.
 */
export function bindSessionContext(
  adapter: ComputerUseHostAdapter,
  coordinateMode: CoordinateMode,
  ctx: ComputerUseSessionContext,
): (name: string, args: unknown) => Promise<CuCallToolResult> {
  void adapter
  void coordinateMode
  void ctx
  return async (name: string): Promise<CuCallToolResult> => {
    throw new Error(
      `[computer-use-mcp] Tool "${name}" is not implemented in the local build of @ant/computer-use-mcp.`,
    )
  }
}
