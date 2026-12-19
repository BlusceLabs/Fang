/**
 * Gateway model discovery for the provider catalog.
 *
 * A custom provider can declare how to read its model list instead of being
 * limited to what models.dev knows:
 *
 *   FANG_DISCOVERY=openai          (or openrouter / litellm)
 *   FANG_DISCOVERY_PATH=/models   (optional, a path on the base URL's host)
 *
 * Discovery authenticates exactly as chat does - the same FANG_API_KEY or
 * stored provider key - and only ever talks to the configured base URL's
 * host. Discovered models are merged into the catalog for the active
 * provider, so /models and model resolution see them; a catalog entry with
 * the same id wins, because it carries richer metadata. Discovery never
 * breaks model listing: any failure keeps the catalog as it was.
 */

import { getStoredProviderApiKey } from '../../utils/providerCredentials.js'
import { createTtlCache, type TtlCache } from '../../utils/ttlCache.js'
import {
  collectDiscoveryPages,
  discoveryUrl,
  withSafeDefaults,
  type DiscoveryConfig,
  type DiscoveryFormat,
  type DiscoveredModel,
} from './discovery.js'
import type {
  ModelsDevCatalog,
  ModelsDevModel,
  ModelsDevProvider,
} from './modelsDev.js'

const FORMATS: ReadonlySet<string> = new Set<DiscoveryFormat>([
  'openai',
  'openrouter',
  'litellm',
])

export type DiscoveryEnvironment = {
  providerId?: string
  baseUrl?: string
  apiKey?: string
}

/** Discovery is opt-in through FANG_DISCOVERY=<format>. */
export function discoveryConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): DiscoveryConfig | undefined {
  const format = env.FANG_DISCOVERY?.trim().toLowerCase()
  if (!format || !FORMATS.has(format)) return undefined
  return {
    format: format as DiscoveryFormat,
    ...(env.FANG_DISCOVERY_PATH ? { path: env.FANG_DISCOVERY_PATH } : {}),
  }
}

/** Provider, base URL and key for the discovery request, from chat's sources. */
export function discoveryEnvironment(
  env: Record<string, string | undefined> = process.env,
): DiscoveryEnvironment {
  const providerId = env.FANG_PROVIDER?.toLowerCase() || undefined
  return {
    providerId,
    baseUrl: env.FANG_BASE_URL,
    apiKey:
      env.FANG_API_KEY ??
      (providerId ? getStoredProviderApiKey(providerId) : undefined),
  }
}

/** One 60-second cache per list URL, shared by every caller in the process. */
const lists: TtlCache<string, DiscoveredModel[]> = createTtlCache({
  ttlMs: 60_000,
})

export async function discoveredModels(options: {
  baseUrl: string
  config: DiscoveryConfig
  apiKey?: string
  fetchImpl?: typeof fetch
  cache?: TtlCache<string, DiscoveredModel[]>
}): Promise<DiscoveredModel[]> {
  const { baseUrl, config, apiKey } = options
  const fetchImpl = options.fetchImpl ?? fetch
  const cache = options.cache ?? lists
  const url = discoveryUrl(baseUrl, config)
  if (!url) return []

  return cache.get(url, async () => {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
    return collectDiscoveryPages(
      config.format,
      async cursor => {
        const page = new URL(url)
        // The OpenAI-style list pages with `after`; the other formats'
        // request cursors are not specified here, so they read one page.
        if (cursor !== undefined && config.format === 'openai') {
          page.searchParams.set('after', cursor)
        } else if (cursor !== undefined) {
          return { object: 'list', data: [] }
        }
        const response = await fetchImpl(page, {
          headers,
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) {
          throw new Error(`model discovery returned ${response.status}`)
        }
        return response.json()
      },
      config.format === 'openai' ? 50 : 1,
    )
  })
}

/**
 * Merge discovered models into the active provider's catalog entry. Catalog
 * entries win on the same id; an unknown provider is left alone.
 */
export function withDiscoveredModels(
  catalog: ModelsDevCatalog,
  models: readonly DiscoveredModel[],
  providerId: string | undefined,
): ModelsDevCatalog {
  if (!providerId || models.length === 0) return catalog
  const provider = catalog[providerId]
  if (!provider) return catalog

  const merged: ModelsDevProvider = {
    ...provider,
    models: { ...provider.models },
  }
  for (const model of models) {
    if (merged.models[model.id]) continue
    merged.models[model.id] = toModelsDevModel(model)
  }
  return { ...catalog, [providerId]: merged }
}

/** The catalog entry for a discovered model, using the gateway's own metadata. */
export function toModelsDevModel(model: DiscoveredModel): ModelsDevModel {
  const safe = withSafeDefaults(model)
  const limit = {
    ...(safe.contextLimit !== undefined && { context: safe.contextLimit }),
    ...(safe.maxInputTokens !== undefined && { input: safe.maxInputTokens }),
    ...(safe.maxOutputTokens !== undefined && { output: safe.maxOutputTokens }),
  }
  return {
    id: safe.id,
    name: safe.name,
    ...(Object.keys(limit).length > 0 && { limit }),
    ...(safe.reasoning !== undefined && { reasoning: safe.reasoning }),
    ...(safe.toolCall !== undefined && { tool_call: safe.toolCall }),
    ...((safe.input ?? safe.output) && {
      modalities: { input: safe.input, output: safe.output },
    }),
    ...(safe.pricing && {
      cost: { input: safe.pricing.input, output: safe.pricing.output },
    }),
  }
}

/**
 * The catalog with the active provider's discovered models merged in.
 * Without FANG_DISCOVERY, a base URL, or a known provider this is a no-op,
 * and any discovery failure keeps the catalog as it was.
 */
export async function withDiscoveredGatewayModels(
  catalog: ModelsDevCatalog,
  options: {
    config?: DiscoveryConfig
    environment?: DiscoveryEnvironment
    fetchImpl?: typeof fetch
    cache?: TtlCache<string, DiscoveredModel[]>
  } = {},
): Promise<ModelsDevCatalog> {
  const config = options.config ?? discoveryConfigFromEnv()
  if (!config) return catalog
  const environment = options.environment ?? discoveryEnvironment()
  if (!environment.baseUrl || !environment.providerId) return catalog

  try {
    const models = await discoveredModels({
      baseUrl: environment.baseUrl,
      apiKey: environment.apiKey,
      config,
      ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
      ...(options.cache && { cache: options.cache }),
    })
    return withDiscoveredModels(catalog, models, environment.providerId)
  } catch {
    return catalog
  }
}
