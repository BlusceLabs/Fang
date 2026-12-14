import type { StdoutMessage } from 'src/entrypoints/sdk/controlTypes.js'
import type { StreamClientEvent } from './SSETransport.js'

/**
 * Common interface for the IO transports used by remote sessions.
 *
 * Implementations: WebSocketTransport (WS reads + WS writes),
 * HybridTransport (WS reads + POST writes) and SSETransport (SSE reads +
 * POST writes).
 */
export interface Transport {
  /** Open the underlying connection. */
  connect(): Promise<void>
  /** Send a message to the remote end. */
  write(message: StdoutMessage): Promise<void>
  /** Close the transport and release its resources. */
  close(): void
  /** Whether the transport currently has a live connection. */
  isConnectedStatus(): boolean
  /** Whether the transport has been closed (or is closing). */
  isClosedStatus(): boolean
  /** Register the handler for raw inbound data. */
  setOnData(callback: (data: string) => void): void
  /** Register the handler for connection close. */
  setOnClose(callback: (closeCode?: number) => void): void
  /** Register the handler for inbound stream events. */
  setOnEvent(callback: (event: StreamClientEvent) => void): void
}
