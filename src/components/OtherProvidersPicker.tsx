import React, { useMemo, useState } from 'react'
import { Box, Text } from '../ink.js'
import type { ModelsDevModel, ModelsDevProvider } from '../services/ai/modelsDev.js'
import { Select } from './CustomSelect/select.js'

/**
 * Provider picker backed by the models.dev catalog.
 *
 * Option 3 in the login flow offers a curated list of providers (12 by
 * default). Choosing one lists that provider's models; choosing a model
 * reports the pair so the caller can persist FANG_PROVIDER / FANG_MODEL.
 *
 * Override the provider list with FANG_PROVIDERS="anthropic,openai,...".
 */

export interface ProviderSelection {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  /** API key env var declared by the provider, if any. */
  envVars: string[]
  baseUrl?: string
}

/**
 * The 12 providers offered by default. Every id must exist in the models.dev
 * catalog; unknown ids are skipped silently.
 */
export const DEFAULT_FEATURED_PROVIDERS: readonly string[] = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'deepseek',
  'mistral',
  'groq',
  'openrouter',
  'amazon-bedrock',
  'azure',
  'meta',
  'cohere',
]

/**
 * Providers in display order: the curated 12 first, then every remaining
 * catalog provider (alphabetical) so the user can scroll to any of them.
 */
export function orderedProviders(
  catalog: Record<string, ModelsDevProvider>,
): ModelsDevProvider[] {
  const configured = process.env.FANG_PROVIDERS?.split(',')
    .map(id => id.trim().toLowerCase())
    .filter(Boolean)
  const featuredIds =
    configured && configured.length > 0
      ? configured
      : DEFAULT_FEATURED_PROVIDERS

  const seen = new Set<string>()
  const featured: ModelsDevProvider[] = []
  for (const id of featuredIds) {
    if (seen.has(id)) continue
    seen.add(id)
    const provider = catalog[id]
    if (provider) featured.push(provider)
  }

  const rest = Object.values(catalog)
    .filter(p => !seen.has(p.id))
    .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))

  return [...featured, ...rest]
}

/** How many providers are shown at once before scrolling. */
const PROVIDER_VIEWPORT = 12
/** How many models are shown at once before scrolling. */
const MODEL_VIEWPORT = 10

type Props = {
  catalog: Record<string, ModelsDevProvider>
  onSelect(selection: ProviderSelection): void
  onCancel?(): void
}

export function OtherProvidersPicker({
  catalog,
  onSelect,
}: Props): React.ReactNode {
  const providers = useMemo(() => orderedProviders(catalog), [catalog])
  const [providerId, setProviderId] = useState<string | undefined>()

  const active = providerId ? catalog[providerId] : undefined

  if (!active) {
    return (
      <Box flexDirection="column" gap={1} marginTop={1}>
        <Text bold>Choose a provider</Text>
        <Select
          visibleOptionCount={PROVIDER_VIEWPORT}
          options={providers.map((p, i) => ({
            label: (
              <Text>
                {p.name ?? p.id} <Text dimColor>({p.id})</Text>
                {i === DEFAULT_FEATURED_PROVIDERS.length - 1 ? (
                  <Text dimColor> · more below ↓</Text>
                ) : null}
              </Text>
            ),
            value: p.id,
          }))}
          onChange={value => setProviderId(value)}
        />
      </Box>
    )
  }

  const models = Object.values(active.models).sort(
    (a: ModelsDevModel, b: ModelsDevModel) =>
      (a.name ?? a.id).localeCompare(b.name ?? b.id),
  )

  return (
    <Box flexDirection="column" gap={1} marginTop={1}>
      <Text bold>
        {active.name ?? active.id} <Text dimColor>· choose a model</Text>
      </Text>
      <Select
        visibleOptionCount={MODEL_VIEWPORT}
        options={[
          ...models.map(m => ({
            label: (
              <Text>
                {m.name ?? m.id}
                {m.limit?.context ? (
                  <Text dimColor>
                    {' '}
                    · {Math.round(m.limit.context / 1000)}k ctx
                  </Text>
                ) : null}
              </Text>
            ),
            value: m.id,
          })),
          { label: <Text dimColor>← back to providers</Text>, value: '__back' },
        ]}
        onChange={modelId => {
          if (modelId === '__back') {
            setProviderId(undefined)
            return
          }
          const model = active.models[modelId]
          onSelect({
            providerId: active.id,
            providerName: active.name ?? active.id,
            modelId,
            modelName: model?.name ?? modelId,
            envVars: active.env ?? [],
            baseUrl: active.api,
          })
        }}
      />
    </Box>
  )
}
