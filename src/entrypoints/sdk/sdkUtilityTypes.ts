// Utility types that can't be expressed as Zod schemas.
import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'

/**
 * Token usage with all optional API fields narrowed to concrete values.
 * Mirrors the shape returned by the Messages API usage object (see
 * EMPTY_USAGE for the zero value).
 */
export type NonNullableUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  server_tool_use: {
    web_search_requests: number
    web_fetch_requests: number
  }
  service_tier: BetaUsage['service_tier']
  cache_creation: {
    ephemeral_1h_input_tokens: number
    ephemeral_5m_input_tokens: number
  }
  inference_geo: string
  iterations: BetaUsage['iterations']
  speed: BetaUsage['speed']
  fallback_credit: BetaUsage['fallback_credit']
  output_tokens_details: BetaUsage['output_tokens_details']
}
