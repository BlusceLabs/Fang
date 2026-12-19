#!/usr/bin/env bun
/**
 * Self-checks for gateway model discovery in the provider catalog (this
 * checkout has no test framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-gateway-catalog.ts
 */
import { createTtlCache } from '../src/utils/ttlCache.js'
import {
  discoveryConfigFromEnv,
  discoveredModels,
  toModelsDevModel,
  withDiscoveredGatewayModels,
  withDiscoveredModels,
  type DiscoveryEnvironment,
} from '../src/services/ai/gatewayCatalog.js'
import type { DiscoveredModel } from '../src/services/ai/discovery.js'
import type { ModelsDevCatalog } from '../src/services/ai/modelsDev.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const catalog: ModelsDevCatalog = {
  acme: {
    id: 'acme',
    name: 'Acme AI',
    models: { 'acme-coder': { id: 'acme-coder', name: 'Acme Coder' } },
  },
  other: { id: 'other', models: {} },
}

// --- configuration ----------------------------------------------------------
check('discovery is off without a format', discoveryConfigFromEnv({}) === undefined)
check('an unknown format is ignored', discoveryConfigFromEnv({ FANG_DISCOVERY: 'nope' }) === undefined)
check('a format is parsed', discoveryConfigFromEnv({ FANG_DISCOVERY: 'OpenAI' })?.format === 'openai')
check(
  'a path is parsed',
  discoveryConfigFromEnv({ FANG_DISCOVERY: 'openai', FANG_DISCOVERY_PATH: '/models' })?.path === '/models',
)

// --- fetching ---------------------------------------------------------------
const freshness = createTtlCache<string, DiscoveredModel[]>({ ttlMs: 60_000 })
const requests: Array<{ url: string; auth: string | undefined }> = []
const fakeFetch = (body: unknown, status = 200) =>
  (async (input: unknown, init?: { headers?: Record<string, string> }) => {
    requests.push({
      url: String(input),
      auth: init?.headers?.authorization,
    })
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch

const page = { object: 'list', data: [{ id: 'gpt-6' }, { id: 'acme-coder' }] }
const first = await discoveredModels({
  baseUrl: 'https://ai.acme.com/v1',
  config: { format: 'openai' },
  apiKey: 'key-1',
  fetchImpl: fakeFetch(page),
  cache: freshness,
})
check('the list is fetched next to the base URL', requests[0]?.url === 'https://ai.acme.com/v1/models', requests[0]?.url)
check('the request carries chat credentials', requests[0]?.auth === 'Bearer key-1')
check('models are decoded', first.length === 2 && first[0]!.id === 'gpt-6')

await discoveredModels({
  baseUrl: 'https://ai.acme.com/v1',
  config: { format: 'openai' },
  apiKey: 'key-1',
  fetchImpl: fakeFetch(page),
  cache: freshness,
})
check('a repeated list is cached', requests.length === 1)

await discoveredModels({
  baseUrl: 'https://ai.acme.com/v1',
  config: { format: 'openai' },
  apiKey: 'key-1',
  fetchImpl: fakeFetch(page),
  cache: createTtlCache({ ttlMs: 60_000 }),
})
check('another cache fetches again', requests.length === 2)

let refused = false
try {
  await discoveredModels({
    baseUrl: 'https://ai.acme.com/v1',
    config: { format: 'openai' },
    fetchImpl: fakeFetch({ error: 'forbidden' }, 403),
    cache: createTtlCache({ ttlMs: 60_000 }),
  })
} catch {
  refused = true
}
check('a refused list throws', refused)
check(
  'an invalid base URL yields nothing',
  (await discoveredModels({
    baseUrl: 'not a url',
    config: { format: 'openai' },
    fetchImpl: fakeFetch(page),
    cache: createTtlCache({ ttlMs: 60_000 }),
  })).length === 0,
)

// --- metadata mapping -------------------------------------------------------
const mapped = toModelsDevModel({
  id: 'gw-model',
  name: 'Gateway Model',
  contextLimit: 128000,
  maxOutputTokens: 8192,
  input: ['text', 'image'],
  output: ['text'],
  reasoning: true,
  toolCall: false,
  pricing: { input: 3, output: 15 },
})
check('limits map to the catalog shape', mapped.limit?.context === 128000 && mapped.limit?.output === 8192)
check('modalities map', JSON.stringify(mapped.modalities) === JSON.stringify({ input: ['text', 'image'], output: ['text'] }))
check('capabilities map', mapped.reasoning === true && mapped.tool_call === false)
check('prices map', mapped.cost?.input === 3 && mapped.cost?.output === 15)

const bare = toModelsDevModel({ id: 'bare' })
check('a bare model gets safe defaults', bare.name === 'bare' && bare.tool_call === true && JSON.stringify(bare.modalities) === JSON.stringify({ input: ['text'], output: ['text'] }))

// --- catalog merge ----------------------------------------------------------
const discovered: DiscoveredModel[] = [
  { id: 'gpt-6', name: 'GPT-6' },
  { id: 'acme-coder', name: 'Gateway Coder' },
]
const merged = withDiscoveredModels(catalog, discovered, 'acme')
check('new models are merged', merged.acme!.models['gpt-6']?.name === 'GPT-6')
check('catalog entries win on the same id', merged.acme!.models['acme-coder']?.name === 'Acme Coder')
check('other providers are untouched', merged.other === catalog.other)
check('the source catalog is not mutated', catalog.acme!.models['gpt-6'] === undefined)
check('an unknown provider is a no-op', withDiscoveredModels(catalog, discovered, 'nope') === catalog)
check('no provider is a no-op', withDiscoveredModels(catalog, discovered, undefined) === catalog)
check('no models is a no-op', withDiscoveredModels(catalog, [], 'acme') === catalog)

// --- end to end -------------------------------------------------------------
const environment: DiscoveryEnvironment = {
  providerId: 'acme',
  baseUrl: 'https://ai.acme.com/v1',
  apiKey: 'key-1',
}
const withGateway = await withDiscoveredGatewayModels(catalog, {
  config: { format: 'openai' },
  environment,
  fetchImpl: fakeFetch(page),
  cache: createTtlCache({ ttlMs: 60_000 }),
})
check('the active provider gains the gateway list', withGateway.acme!.models['gpt-6'] !== undefined)
check('the catalog models stay', withGateway.acme!.models['acme-coder'] !== undefined)

const noConfig = await withDiscoveredGatewayModels(catalog, { environment, fetchImpl: fakeFetch(page) })
check('without a format nothing is fetched', noConfig === catalog)

const failed = await withDiscoveredGatewayModels(catalog, {
  config: { format: 'openai' },
  environment,
  fetchImpl: (async () => {
    throw new Error('down')
  }) as unknown as typeof fetch,
  cache: createTtlCache({ ttlMs: 60_000 }),
})
check('a discovery failure keeps the catalog', failed === catalog)

const noProvider = await withDiscoveredGatewayModels(catalog, {
  config: { format: 'openai' },
  environment: { ...environment, providerId: undefined },
  fetchImpl: fakeFetch(page),
  cache: createTtlCache({ ttlMs: 60_000 }),
})
check('without an active provider nothing is merged', noProvider === catalog)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
