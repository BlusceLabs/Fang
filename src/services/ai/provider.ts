/**
 * Configurable model provider for Fang, backed by the Vercel AI SDK.
 *
 * Everything about a provider (its AI SDK package, API key env var, base URL)
 * comes from the models.dev catalog entry, so nothing is hardcoded here.
 * Configuration:
 *   FANG_PROVIDER  provider id from models.dev
 *   FANG_MODEL     model id from models.dev
 *   FANG_BASE_URL  optional API base URL override
 *   FANG_API_KEY   optional key override (else a key saved by `/connect`,
 *                  else the catalog's `env` var)
 */

import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'

import { getStoredProviderApiKey } from '../../utils/providerCredentials.js'
import { isProviderDenied } from '../policies/index.js'
import {
  firstModel,
  getModelsCatalog,
  type ModelsDevModel,
  type ModelsDevProvider,
} from './modelsDev.js'

/** AI SDK client families we can construct (from the catalog's `npm`). */
export type FangProviderFamily =
  | 'anthropic'
  | 'google'
  | 'openai'
  | 'openai-compatible'

/** Map a models.dev `npm` package to a client family we support. */
export function providerFamily(npm: string | undefined): FangProviderFamily {
  switch (npm) {
    case '@ai-sdk/anthropic':
      return 'anthropic'
    case '@ai-sdk/google':
      return 'google'
    case '@ai-sdk/openai':
      return 'openai'
    // Most providers (289 in the catalog) speak the OpenAI wire format.
    case '@ai-sdk/openai-compatible':
    default:
      return 'openai-compatible'
  }
}

/** FANG_PROVIDER if set. */
export function configuredProvider(): string | undefined {
  return process.env.FANG_PROVIDER?.toLowerCase() || undefined
}

/** FANG_MODEL if set. */
export function configuredModel(): string | undefined {
  return process.env.FANG_MODEL || undefined
}

/** Find a catalog provider entry by id. */
export async function getProviderEntry(
  id: string,
): Promise<ModelsDevProvider | undefined> {
  const catalog = await getModelsCatalog()
  return catalog[id]
}

/**
 * Find which catalog provider lists `modelId`. Falls back to the first
 * configured provider, else 'anthropic'.
 */
export async function providerForModel(
  modelId: string | undefined,
): Promise<string> {
  const explicit = configuredProvider()
  if (explicit) return explicit
  if (modelId) {
    const catalog = await getModelsCatalog()
    for (const provider of Object.values(catalog)) {
      if (provider.models[modelId]) return provider.id
    }
  }
  return 'anthropic'
}

/** Resolve the provider + model id from configuration and the catalog. */
export async function resolveModelConfig(): Promise<{
  provider: ModelsDevProvider
  providerId: string
  modelId: string
  model?: ModelsDevModel
}> {
  const catalog = await getModelsCatalog()
  const requestedModel = configuredModel()
  const providerId = await providerForModel(requestedModel)
  const provider = catalog[providerId]

  if (!provider) {
    if (isProviderDenied(providerId)) {
      throw new Error(
        `Provider "${providerId}" is blocked by configuration policy (provider.use).`,
      )
    }
    throw new Error(
      `Unknown provider "${providerId}". See https://models.dev for the catalog.`,
    )
  }

  const modelId =
    requestedModel ?? (await firstModel(providerId)) ?? Object.keys(provider.models)[0]

  if (!modelId) {
    throw new Error(
      `Provider "${providerId}" has no models. Set FANG_MODEL (see models.dev).`,
    )
  }
  return { provider, providerId, modelId, model: provider.models[modelId] }
}

/** Convenience: the resolved provider id (async). */
export async function getProviderName(): Promise<string> {
  return (await resolveModelConfig()).providerId
}

/** Convenience: the resolved model id (async). */
export async function getModelId(): Promise<string> {
  return (await resolveModelConfig()).modelId
}

/** Context window / output limit for the configured model, when known. */
export async function getModelLimits(): Promise<{
  context?: number
  output?: number
}> {
  const { model } = await resolveModelConfig()
  return { context: model?.limit?.context, output: model?.limit?.output }
}

/**
 * Resolve the configured AI SDK language model using the catalog entry's
 * `npm` (client family), `env` (API key variable) and `api` (base URL).
 */
export async function getLanguageModel(): Promise<LanguageModel> {
  const { provider, modelId } = await resolveModelConfig()
  const family = providerFamily(provider.npm)

  const apiKey =
    process.env.FANG_API_KEY ??
    getStoredProviderApiKey(provider.id) ??
    provider.env?.map(name => process.env[name]).find(Boolean)
  const baseURL = process.env.FANG_BASE_URL ?? provider.api

  const settings = {
    ...(apiKey ? { apiKey } : {}),
    ...(baseURL ? { baseURL } : {}),
  }

  switch (family) {
    case 'anthropic':
      return createAnthropic(settings)(modelId)
    case 'google':
      return createGoogleGenerativeAI(settings)(modelId)
    case 'openai':
      return createOpenAI(settings)(modelId)
    case 'openai-compatible':
      return createOpenAICompatible({
        name: provider.name ?? provider.id,
        baseURL: baseURL ?? '',
        ...(apiKey ? { apiKey } : {}),
      })(modelId)
  }
}
