/**
 * Telemetry for remote skill discovery and loading.
 */
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../analytics/index.js'

/** URL scheme a remote skill was loaded from. */
export type RemoteSkillUrlScheme = 'gs' | 'http' | 'https' | 's3'

type RemoteSkillLoadedParams = {
  slug: string
  cacheHit: boolean
  latencyMs: number
  urlScheme: RemoteSkillUrlScheme
  fileCount?: number
  totalBytes?: number
  fetchMethod?: string
  error?: string
}

/**
 * Log a remote skill load. The slug is only logged as a length to avoid
 * sending skill names to analytics.
 */
export function logRemoteSkillLoaded(params: RemoteSkillLoadedParams): void {
  logEvent('tengu_remote_skill_loaded', {
    cache_hit: params.cacheHit,
    latency_ms: params.latencyMs,
    url_scheme:
      params.urlScheme as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    slug_length: params.slug.length,
    ...(params.fileCount !== undefined && { file_count: params.fileCount }),
    ...(params.totalBytes !== undefined && { total_bytes: params.totalBytes }),
    ...(params.fetchMethod && {
      fetch_method:
        params.fetchMethod as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    }),
    ...(params.error && {
      error: params.error as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    }),
  })
}

/** Log a discovery pass: how many skills were found for a query. */
export function logRemoteSkillDiscovery(params: {
  queryLength: number
  discoveredCount: number
  source: 'native' | 'aki' | 'both'
}): void {
  logEvent('tengu_remote_skill_discovery', {
    query_length: params.queryLength,
    discovered_count: params.discoveredCount,
    source:
      params.source as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })
}
