/**
 * Messaging between Remote Control peer sessions. Delivery goes through the
 * Sessions API (the same transport teleport uses), addressed by session id.
 */
import { sendEventToRemoteSession } from '../utils/teleport/api.js'
import { errorMessage } from '../utils/errors.js'

export type PeerMessageResult = {
  ok: boolean
  error?: string
}

/**
 * Send a text message to another live Claude session.
 * Never throws - delivery failures are returned in the result.
 */
export async function postInterClaudeMessage(
  sessionId: string,
  message: string,
): Promise<PeerMessageResult> {
  try {
    const delivered = await sendEventToRemoteSession(sessionId, message)
    return delivered
      ? { ok: true }
      : { ok: false, error: 'message was not accepted by the session' }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}
