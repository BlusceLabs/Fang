/**
 * Loads remote (canonical) skill bundles from object storage or HTTP and
 * caches them in memory for the session.
 */
import axios from 'axios'
import { execFileNoThrow } from '../../utils/execFileNoThrow.js'

export type RemoteSkillLoadResult = {
  /** Whether the bundle came from the in-memory cache. */
  cacheHit: boolean
  /** Time spent loading, in ms. */
  latencyMs: number
  /** Path/URL the skill was loaded from (used in error messages). */
  skillPath: string
  /** SKILL.md content. */
  content: string
  /** Number of files in the bundle. */
  fileCount: number
  /** Total bundle size in bytes. */
  totalBytes: number
  /** How the bundle was fetched, e.g. 'http' or 'gcloud'. */
  fetchMethod: string
}

type CachedBundle = {
  content: string
  fileCount: number
  totalBytes: number
  fetchMethod: string
}

const cache = new Map<string, CachedBundle>()

/** Drop all cached remote skills (e.g. on /clear). */
export function clearRemoteSkillCache(): void {
  cache.clear()
}

async function fetchBundle(url: string): Promise<CachedBundle> {
  if (url.startsWith('gs://')) {
    const { stdout, stderr, code } = await execFileNoThrow('gcloud', [
      'storage',
      'cat',
      url,
    ])
    if (code !== 0) {
      throw new Error(`gcloud storage cat failed for ${url}: ${stderr}`)
    }
    return {
      content: stdout,
      fileCount: 1,
      totalBytes: Buffer.byteLength(stdout),
      fetchMethod: 'gcloud',
    }
  }

  if (url.startsWith('s3://')) {
    const { stdout, stderr, code } = await execFileNoThrow('aws', [
      's3',
      'cp',
      url,
      '-',
    ])
    if (code !== 0) {
      throw new Error(`aws s3 cp failed for ${url}: ${stderr}`)
    }
    return {
      content: stdout,
      fileCount: 1,
      totalBytes: Buffer.byteLength(stdout),
      fetchMethod: 'aws',
    }
  }

  if (url.startsWith('http://') || url.startsWith('https://')) {
    const response = await axios.get<unknown>(url, {
      responseType: 'text',
      timeout: 15_000,
      transformResponse: [data => data],
    })
    const content =
      typeof response.data === 'string'
        ? response.data
        : JSON.stringify(response.data)
    return {
      content,
      fileCount: 1,
      totalBytes: Buffer.byteLength(content),
      fetchMethod: 'http',
    }
  }

  throw new Error(`Unsupported remote skill URL scheme: ${url}`)
}

/**
 * Load a remote skill bundle, using the session cache when possible.
 * Throws when the bundle cannot be fetched.
 */
export async function loadRemoteSkill(
  slug: string,
  url: string,
): Promise<RemoteSkillLoadResult> {
  const start = Date.now()
  const cached = cache.get(slug)
  if (cached) {
    return {
      ...cached,
      cacheHit: true,
      latencyMs: Date.now() - start,
      skillPath: url,
    }
  }

  const bundle = await fetchBundle(url)
  cache.set(slug, bundle)
  return {
    ...bundle,
    cacheHit: false,
    latencyMs: Date.now() - start,
    skillPath: url,
  }
}
