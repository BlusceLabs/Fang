export const MONITOR_TOOL_NAME = 'Monitor'

export const DESCRIPTION = 'Monitor an MCP server in the background'

export const PROMPT = `Start a background monitor on an MCP server.

The monitor watches the named server's activity for the rest of the session and surfaces notable events (connection changes, tool/resource updates) as a background task. It is non-blocking: the task keeps running while you continue working, and the user can inspect or stop it from the background tasks dialog.

Use it when the user asks you to keep an eye on a server or when you need to wait on server-side changes before continuing. Do not start duplicate monitors for the same server.`
