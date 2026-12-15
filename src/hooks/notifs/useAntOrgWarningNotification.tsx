/**
 * Warns users signed in to an Anthropic-internal organization when they run
 * the external build, where internal-only features are unavailable.
 *
 * The organization UUID allowlist is stripped from external builds (the
 * strings are excluded), so it is read from the environment here.
 */
import { useEffect } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { getOauthAccountInfo } from '../../utils/auth.js'

const NOTIFICATION_KEY = 'ant-org-warning'

function getAntOrgUuids(): string[] {
  return (process.env.FANG_ANT_ORG_UUIDS ?? '')
    .split(',')
    .map(uuid => uuid.trim())
    .filter(Boolean)
}

export function useAntOrgWarningNotification(): void {
  const { addNotification } = useNotifications()

  useEffect(() => {
    // Internal builds don't need the warning.
    if (process.env.USER_TYPE === 'ant') return

    const orgUuid = getOauthAccountInfo()?.organizationUuid
    if (!orgUuid) return

    const antOrgs = getAntOrgUuids()
    if (antOrgs.length === 0 || !antOrgs.includes(orgUuid)) return

    addNotification({
      key: NOTIFICATION_KEY,
      priority: 'low',
      timeoutMs: 15_000,
      color: 'warning',
      text: 'You are signed in to an Anthropic organization using the external Fang build. Internal-only features will be unavailable.',
    })
  }, [addNotification])
}
