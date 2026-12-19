/**
 * models.dev model catalog.
 *
 * `https://models.dev/api.json` lists every known model across providers
 * (id, name, limits, modalities, cost…). Fang resolves models through this
 * catalog instead of hardcoding ids, so any provider/model listed there can
 * be used by setting FANG_PROVIDER / FANG_MODEL.
 *
 * The catalog is fetched once per process and cached; the last successful
 * response is persisted to disk so offline starts still work.
 */

import { readFile, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import { filterProvidersByPolicy } from '../policies/index.js'
import { withDiscoveredGatewayModels } from './gatewayCatalog.js'

export const MODELS_DEV_URL = 'https://models.dev/api.json'

export interface ModelsDevLimit {
  context?: number
  input?: number
  output?: number
}

export interface ModelsDevCost {
  input?: number
  output?: number
  cache_read?: number
  cache_write?: number
}

export interface ModelsDevModel {
  id: string
  name?: string
  attachment?: boolean
  reasoning?: boolean
  tool_call?: boolean
  temperature?: boolean
  knowledge?: string
  release_date?: string
  last_updated?: string
  modalities?: { input?: string[]; output?: string[] }
  limit?: ModelsDevLimit
  cost?: ModelsDevCost
  [key: string]: unknown
}

export interface ModelsDevProvider {
  id: string
  name?: string
  api?: string
  doc?: string
  env?: string[]
  npm?: string
  models: Record<string, ModelsDevModel>
  [key: string]: unknown
}

/** provider id → provider (each with a `models` map keyed by model id). */
export type ModelsDevCatalog = Record<string, ModelsDevProvider>

let cache: ModelsDevCatalog | undefined
let inflight: Promise<ModelsDevCatalog> | undefined

function cacheFile(): string {
  return join(homedir(), '.fang', 'models.dev.json')
}

async function readDiskCache(): Promise<ModelsDevCatalog | undefined> {
  try {
    return JSON.parse(await readFile(cacheFile(), 'utf8')) as ModelsDevCatalog
  } catch {
    return undefined
  }
}

async function fetchCatalog(): Promise<ModelsDevCatalog> {
  const response = await fetch(MODELS_DEV_URL, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`models.dev returned ${response.status}`)
  }
  const catalog = (await response.json()) as ModelsDevCatalog
  void writeFile(cacheFile(), JSON.stringify(catalog), 'utf8').catch(() => {})
  return catalog
}

/**
 * Load the raw models.dev catalog (in-memory → network → disk cache). Throws
 * only when all sources are unavailable.
 */
async function loadModelsCatalog(): Promise<ModelsDevCatalog> {
  if (cache) return cache
  inflight ??= (async () => {
    try {
      cache = await fetchCatalog()
    } catch (error) {
      const disk = await readDiskCache()
      if (!disk) throw error
      cache = disk
    }
    return cache
  })().finally(() => {
    inflight = undefined
  })
  return inflight
}

/**
 * The models.dev catalog with providers denied by policy removed, so they
 * disappear from model selection and resolution even with valid credentials,
 * and with the active gateway's discovered models merged in.
 */
export async function getModelsCatalog(): Promise<ModelsDevCatalog> {
  const catalog = filterProvidersByPolicy(await loadModelsCatalog())
  return withDiscoveredGatewayModels(catalog)
}

/** Look up a model by provider and model id. */
export async function findModel(
  providerId: string,
  modelId: string,
): Promise<ModelsDevModel | undefined> {
  const catalog = await getModelsCatalog()
  return catalog[providerId]?.models[modelId]
}

/** The first model listed for a provider (used when no model is configured). */
export async function firstModel(
  providerId: string,
): Promise<string | undefined> {
  const catalog = await getModelsCatalog()
  return Object.keys(catalog[providerId]?.models ?? {})[0]
}

/** Provider ids present in the catalog. */
export async function listProviderIds(): Promise<string[]> {
  const catalog = await getModelsCatalog()
  return Object.keys(catalog)
}

/** Clear the in-memory cache (tests / after a refresh). */
export function clearModelsCatalogCache(): void {
  cache = undefined
}
