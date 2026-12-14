/**
 * Types for the queued-command log entries persisted to the transcript.
 */

/** Operations recorded against the command queue. */
export type QueueOperation = 'enqueue' | 'dequeue' | 'remove' | 'popAll'

/** A queue-operation entry in the transcript. */
export type QueueOperationMessage = {
  type: 'queue-operation'
  operation: QueueOperation
  timestamp: string
  sessionId: string
  /** Text content of the command involved, when it has one. */
  content?: string
}
