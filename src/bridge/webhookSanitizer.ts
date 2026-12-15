/**
 * Sanitizes untrusted content forwarded from GitHub webhooks before it is
 * injected into the conversation.
 *
 * GitHub payloads are attacker-controllable (issue titles, PR bodies, commit
 * messages), so control characters and ANSI escapes are stripped before the
 * text reaches the model or the renderer.
 */
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'

// CSI/OSC/other ANSI escape sequences.
const ANSI_ESCAPE_PATTERN =
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g

// Other C0 control chars except \n and \t.
const CONTROL_CHARS_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

function sanitizeText(text: string): string {
  return text
    .replace(ANSI_ESCAPE_PATTERN, '')
    .replace(CONTROL_CHARS_PATTERN, '')
}

/**
 * Strip dangerous characters from inbound webhook content. Non-text blocks
 * are passed through unchanged.
 */
export function sanitizeInboundWebhookContent(
  content: string | ContentBlockParam[],
): string | ContentBlockParam[] {
  if (typeof content === 'string') {
    return sanitizeText(content)
  }
  return content.map(block =>
    block.type === 'text' ? { ...block, text: sanitizeText(block.text) } : block,
  )
}
