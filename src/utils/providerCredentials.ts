/**
 * Per-provider API keys for Fang, stored in secure storage.
 *
 * Keys saved by `/connect` live under `fangApiKeys`, keyed by models.dev
 * provider id. An explicit FANG_API_KEY environment variable still wins at
 * runtime; otherwise a stored key is used before the provider's catalog env
 * vars (e.g. OPENAI_API_KEY).
 */

import { getSecureStorage } from './secureStorage/index.js'
import type { SecureStorageData } from './secureStorage/types.js'

export type ProviderApiKeys = Record<string, string>

function readKeys(data: SecureStorageData | null): ProviderApiKeys {
  const values = data?.fangApiKeys
  if (!values || typeof values !== 'object') return {}
  return { ...values }
}

function normalizeProviderId(providerId: string): string {
  return providerId.toLowerCase()
}

/** Stored key for one provider, if any. */
export function getStoredProviderApiKey(
  providerId: string,
): string | undefined {
  try {
    const keys = readKeys(getSecureStorage().read())
    return keys[normalizeProviderId(providerId)]
  } catch {
    return undefined
  }
}

/** Snapshot of all stored provider keys (one storage read). */
export function getStoredProviderApiKeys(): ProviderApiKeys {
  try {
    return readKeys(getSecureStorage().read())
  } catch {
    return {}
  }
}

/** Save (or replace) the key for a provider. */
export function setStoredProviderApiKey(
  providerId: string,
  apiKey: string,
): { success: boolean; warning?: string } {
  try {
    const storage = getSecureStorage()
    const data = storage.read() ?? {}
    const keys = { ...readKeys(data), [normalizeProviderId(providerId)]: apiKey }
    return storage.update({ ...data, fangApiKeys: keys })
  } catch {
    return { success: false }
  }
}

/** Remove the stored key for a provider. */
export function removeStoredProviderApiKey(providerId: string): boolean {
  try {
    const storage = getSecureStorage()
    const data = storage.read()
    if (!data) return true
    const id = normalizeProviderId(providerId)
    const keys = readKeys(data)
    if (!(id in keys)) return true
    delete keys[id]
    return storage.update({ ...data, fangApiKeys: keys }).success
  } catch {
    return false
  }
}
