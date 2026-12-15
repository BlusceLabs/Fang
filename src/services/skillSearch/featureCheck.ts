/**
 * Feature gate for the experimental (remote) skill search.
 */

/**
 * Whether skill search is enabled. Remote discovery is ant-only while it is
 * experimental, and can be disabled with the escape-hatch env var.
 */
export function isSkillSearchEnabled(): boolean {
  if (process.env.FANG_DISABLE_SKILL_SEARCH === '1') return false
  return process.env.USER_TYPE === 'ant'
}

/** Whether remote (AKI-backed) skill loading is enabled. */
export function isRemoteSkillLoadingEnabled(): boolean {
  return isSkillSearchEnabled() && process.env.FANG_DISABLE_REMOTE_SKILLS !== '1'
}
