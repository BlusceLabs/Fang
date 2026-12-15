import { chmodSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { getErrnoCode } from '../errors.js'
import { getFsImplementation } from '../fsOperations.js'
import {
  jsonParse,
  jsonStringify,
  writeFileSync_DEPRECATED,
} from '../slowOperations.js'
import type { SecureStorage, SecureStorageData } from './types.js'

function getStoragePath(): { storageDir: string; storagePath: string } {
  const storageDir = getClaudeConfigHomeDir()
  const storageFileName = '.credentials.json'
  return { storageDir, storagePath: join(storageDir, storageFileName) }
}

/**
 * Credentials written by older builds lived in ~/.claude/. Read (and clear)
 * them too so existing logins keep working after the move to ~/.fang.
 */
function getLegacyStoragePath(): string | undefined {
  if (process.env.FANG_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR) return undefined
  const legacyDir = join(homedir(), '.claude')
  const { storagePath } = getStoragePath()
  const legacyPath = join(legacyDir, '.credentials.json')
  return legacyPath === storagePath ? undefined : legacyPath
}

/** Every credentials file that may hold data (current location first). */
export function getCredentialsFilePaths(): string[] {
  const paths = [getStoragePath().storagePath]
  const legacy = getLegacyStoragePath()
  if (legacy) paths.push(legacy)
  return paths
}

export const plainTextStorage = {
  name: 'plaintext',
  read(): SecureStorageData | null {
    // sync IO: called from sync context (SecureStorage interface)
    for (const path of [getStoragePath().storagePath, getLegacyStoragePath()]) {
      if (!path) continue
      try {
        const data = getFsImplementation().readFileSync(path, {
          encoding: 'utf8',
        })
        return jsonParse(data)
      } catch {
        // Try the next location.
      }
    }
    return null
  },
  async readAsync(): Promise<SecureStorageData | null> {
    for (const path of [getStoragePath().storagePath, getLegacyStoragePath()]) {
      if (!path) continue
      try {
        const data = await getFsImplementation().readFile(path, {
          encoding: 'utf8',
        })
        return jsonParse(data)
      } catch {
        // Try the next location.
      }
    }
    return null
  },
  update(data: SecureStorageData): { success: boolean; warning?: string } {
    // sync IO: called from sync context (SecureStorage interface)
    try {
      const { storageDir, storagePath } = getStoragePath()
      try {
        getFsImplementation().mkdirSync(storageDir)
      } catch (e: unknown) {
        const code = getErrnoCode(e)
        if (code !== 'EEXIST') {
          throw e
        }
      }

      writeFileSync_DEPRECATED(storagePath, jsonStringify(data), {
        encoding: 'utf8',
        flush: false,
      })
      chmodSync(storagePath, 0o600)
      return {
        success: true,
        warning: 'Warning: Storing credentials in plaintext.',
      }
    } catch {
      return { success: false }
    }
  },
  delete(): boolean {
    // sync IO: called from sync context (SecureStorage interface)
    const { storagePath } = getStoragePath()
    let success = true
    try {
      getFsImplementation().unlinkSync(storagePath)
    } catch (e: unknown) {
      if (getErrnoCode(e) !== 'ENOENT') {
        success = false
      }
    }
    // Best effort: also clear the legacy location.
    const legacyPath = getLegacyStoragePath()
    if (legacyPath) {
      try {
        getFsImplementation().unlinkSync(legacyPath)
      } catch {
        // Missing or unreadable legacy file: nothing else to do.
      }
    }
    return success
  },
} satisfies SecureStorage
