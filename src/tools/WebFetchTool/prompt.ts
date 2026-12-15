export const WEB_FETCH_TOOL_NAME = 'WebFetch'

export const DESCRIPTION = `
- Fetches content from an HTTP or HTTPS URL and returns it as text, markdown, or HTML. Markdown is the default.
- Takes a URL, an optional format (text, markdown, html), and an optional timeout in seconds (maximum 120).
- HTML pages are converted to markdown by default.
- Use this tool when you need to read web content.

Usage notes:
  - The URL must be a fully-formed valid URL
  - Prefer a more targeted tool when one is available (MCP fetch tools, or the gh CLI for GitHub URLs)
  - This tool is read-only and does not modify any files
  - When a URL redirects to a different host, the tool reports the redirect URL; call WebFetch again with that URL
  - Authenticated or private URLs usually fail; look for an MCP tool that provides authenticated access
  - Very large pages are truncated
`
