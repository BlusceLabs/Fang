/**
 * Headless (`-p`) client for direct-connect sessions: sends one prompt over
 * the websocket and prints the response in text, json or stream-json format.
 */
import * as readline from 'readline'
import type { RemotePermissionResponse } from '../remote/RemoteSessionManager.js'
import { jsonStringify } from '../utils/slowOperations.js'
import {
  type DirectConnectConfig,
  DirectConnectSessionManager,
} from './directConnectManager.js'

type MessageRecord = { type: string; [key: string]: unknown }

function asRecord(value: unknown): MessageRecord | null {
  return value && typeof value === 'object'
    ? (value as MessageRecord)
    : null
}

function contentText(record: MessageRecord): string | null {
  const message = asRecord(record['message'])
  if (!message) return null
  const content = message['content']
  const parts: string[] = []
  if (typeof content === 'string') {
    parts.push(content)
  } else if (Array.isArray(content)) {
    for (const block of content) {
      const b = asRecord(block)
      if (b?.['type'] === 'text' && typeof b['text'] === 'string') {
        parts.push(b['text'])
      }
    }
  }
  return parts.length > 0 ? parts.join('\n') : null
}

function resultText(record: MessageRecord): string | null {
  const result = record['result']
  return typeof result === 'string' && result ? result : null
}

function isErrorResult(record: MessageRecord): boolean {
  if (record['is_error'] === true) return true
  const subtype = record['subtype']
  return typeof subtype === 'string' && subtype !== 'success'
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) return false
    await sleep(25)
  }
  return true
}

/**
 * Run a headless direct-connect session.
 *
 * @param config connection info from createDirectConnectSession
 * @param prompt initial prompt ('' to send nothing)
 * @param outputFormat 'text' | 'json' | 'stream-json'
 * @param interactive keep the connection open and read further prompts from stdin
 */
export async function runConnectHeadless(
  config: DirectConnectConfig,
  prompt: string,
  outputFormat: string,
  interactive: boolean,
): Promise<void> {
  let resultRecord: MessageRecord | null = null
  let resolveResult: (() => void) | null = null
  let resolveDisconnect: (() => void) | null = null
  const resultPromise = new Promise<void>(resolve => {
    resolveResult = resolve
  })
  const disconnectPromise = new Promise<void>(resolve => {
    resolveDisconnect = resolve
  })

  const manager = new DirectConnectSessionManager(config, {
    onMessage(message) {
      const record = asRecord(message)
      if (!record) return

      if (outputFormat === 'stream-json') {
        process.stdout.write(jsonStringify(record) + '\n')
      } else if (outputFormat === 'text') {
        const text =
          record.type === 'assistant' ? contentText(record) : null
        if (text) process.stdout.write(text + '\n')
      }

      if (record.type === 'result') {
        resultRecord = record
        resolveResult?.()
      }
    },
    onPermissionRequest(request, requestId) {
      // No UI to prompt in headless mode - deny by default. Use
      // --dangerously-skip-permissions when creating the session to allow.
      const response: RemotePermissionResponse = {
        behavior: 'deny',
        message: `Permission denied for ${request.tool_name}: headless connect mode cannot prompt`,
      }
      manager.respondToPermissionRequest(requestId, response)
    },
    onError(error) {
      process.stderr.write(`Error: ${error.message}\n`)
    },
    onDisconnected() {
      resolveDisconnect?.()
    },
  })

  manager.connect()
  const connected = await waitUntil(() => manager.isConnected(), 10_000)
  if (!connected) {
    manager.disconnect()
    throw new Error(`Failed to connect to ${config.serverUrl}`)
  }

  if (prompt) {
    manager.sendMessage(prompt)
  }

  if (interactive) {
    // Keep the session open; each stdin line is another prompt.
    const rl = readline.createInterface({ input: process.stdin })
    rl.on('line', line => {
      const trimmed = line.trim()
      if (trimmed) manager.sendMessage(trimmed)
    })
    await new Promise<void>(resolve => {
      rl.on('close', resolve)
      disconnectPromise.then(() => {
        rl.close()
        resolve()
      })
    })
    manager.disconnect()
    return
  }

  await Promise.race([resultPromise, disconnectPromise])
  manager.disconnect()

  if (outputFormat === 'json') {
    process.stdout.write(
      jsonStringify(resultRecord ?? { type: 'result', subtype: 'error' }) +
        '\n',
    )
  } else if (outputFormat === 'text' && resultRecord) {
    const text = resultText(resultRecord)
    if (text) process.stdout.write(text + '\n')
  }

  if (!resultRecord) {
    process.stderr.write('Connection closed before a result was received\n')
    process.exitCode = 1
  } else if (isErrorResult(resultRecord)) {
    process.exitCode = 1
  }
}
