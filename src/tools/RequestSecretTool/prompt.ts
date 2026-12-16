export const DESCRIPTION =
  'Ask the user for a named environment secret (API key, token) without it passing through the conversation'

export const PROMPT = `Request a named environment secret (such as an API key) from the user.

The user types the value into a local, masked prompt. The value is stored in Fang's secret store on this machine and is never shown to you, written to the transcript, or sent to the model. Once stored:
- every shell command, MCP stdio server and LSP server this session spawns receives it in its environment
- tool output that contains it is best-effort redacted

Use this when a command or task needs an environment variable that is not configured (for example ELEVENLABS_API_KEY). Pass the variable name, a short reason shown to the user, and optionally the scope:
- \`project\` (default): only this project root uses the secret
- \`global\`: every project uses it

Rules:
- Never ask the user to paste a secret into chat. Use this tool instead.
- The user can also add or remove secrets themselves with \`/secret\`.
- The name must be an uppercase POSIX identifier such as GITHUB_TOKEN.
- After the user provides the value, retry the command that needed it.
- If the prompt cannot be shown (non-interactive session), tell the user to set the variable in their environment and restart Fang.`
