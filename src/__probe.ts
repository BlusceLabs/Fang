import type { SDKMessage } from './entrypoints/agentSdkTypes.js'

// Probe: exact pattern used by extractPlanFromLog (optional chain + continue).
export function probe(log: SDKMessage[]): string | undefined {
  for (let i = log.length - 1; i >= 0; i--) {
    const msg = log[i]
    if (msg?.type !== 'assistant') continue
    const content = msg.message.content
    return Array.isArray(content) ? String(content.length) : String(content)
  }
  return undefined
}
