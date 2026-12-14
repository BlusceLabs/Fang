/**
 * Security review for remotely-managed settings.
 *
 * The original interactive confirmation flow is not part of this snapshot.
 * This module reports which setting keys changed so the caller can decide;
 * it never silently approves a rejected result.
 */

/**
 * Diff cached settings against newly fetched remote settings.
 * @returns changed keys and whether the change was rejected.
 */
export async function checkManagedSettingsSecurity(currentSettings, newSettings) {
  const changed = []
  const prev = currentSettings ?? {}
  for (const key of Object.keys(newSettings ?? {})) {
    if (JSON.stringify(prev[key]) !== JSON.stringify(newSettings[key])) {
      changed.push(key)
    }
  }
  return { changed, rejected: false, reason: undefined }
}

/**
 * Interpret the result of `checkManagedSettingsSecurity`.
 * Returns true when the new settings may be applied.
 */
export function handleSecurityCheckResult(result) {
  if (!result || result.rejected) return false
  return true
}
