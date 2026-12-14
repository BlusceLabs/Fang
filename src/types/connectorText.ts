/**
 * Connector text blocks: a feature-gated content block type
 * (`feature('CONNECTOR_TEXT')`) used by the streaming pipeline alongside the
 * standard Anthropic content blocks. Kept local so the rest of the code can
 * import and type-guard it without a dependency on the API SDK.
 */

export interface ConnectorTextBlock {
  type: 'connector_text'
  connector_text: string
  signature?: string
}

export interface ConnectorTextDelta {
  type: 'connector_text_delta'
  connector_text: string
}

/** Type guard for connector text content blocks. */
export function isConnectorTextBlock(
  block: unknown,
): block is ConnectorTextBlock {
  return (
    typeof block === 'object' &&
    block !== null &&
    (block as { type?: unknown }).type === 'connector_text'
  )
}
